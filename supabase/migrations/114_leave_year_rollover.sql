-- Migration 114: filing leave for next year, and a carryover that follows the
-- final balance of the year it came from.
--
-- 1. hris.projected_leave_balances(employee, year)
--    A year's credits only exist once provision_year() runs on Jan 1 (Manila).
--    Until then a leave filed in December for January was checked against no
--    credits at all: VL/SL went in as 100% leave without pay, and SPL/FL/WL were
--    refused. This returns what the year *will* hold, in the shape of
--    leave_credit_balances:
--      * cumulative accruing types (VL, SL): the prior year's balance, which is
--        what provision_year() carries over (never below zero, as there);
--      * capped non-accruing types (SPL, FL, WL, …): max_credits, the seed;
--      * plus any ledger rows the year already has (e.g. an early adjustment);
--      * minus approved leaves of that year, counted exactly like the view
--        (FL also lowers VL, special monetization's SL days lower SL).
--    A (employee, type) that provision_year() has already handled (has a
--    carryover, seed or csv_import row for the year) uses its ledger as is.
--    The app calls it only for next year (src/lib/leave-year.ts).
--
-- 2. hris.sync_leave_carryover(year)
--    provision_year() copied the prior year's balance once, at 00:10 on Jan 1,
--    and never again. Anything that changed that balance later never reached
--    the new year — most of all December's tardiness/undertime VL deduction,
--    which the 00:20 cron (migration 108) posts *after* the carryover. Every
--    employee late in December started the year with too much VL.
--    This compares, for each cumulative accruing type, the carryover already
--    posted with the prior year's balance now, and posts the difference as one
--    more `carryover` row. Nothing is updated or deleted, so the ledger keeps
--    the history. Keys with a csv_import row for the year are skipped: an
--    imported figure is the year's whole total and already includes it.
--    Only acts on a year provision_year() has run for.
--
-- 3. pg_cron: daily at 00:30 Manila, after the 00:05 accrual, the 00:10
--    provision and the 00:20 closed-month deduction.

SET search_path TO hris, public, auth, extensions;

-- ── 1. Projected balances ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hris.projected_leave_balances(
  p_employee_id UUID,
  p_year INT
)
RETURNS TABLE (
  leave_type_id UUID,
  total_credits NUMERIC(8,3),
  used_credits  NUMERIC(8,3),
  balance       NUMERIC(8,3)
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = hris, public, auth, extensions
AS $$
  WITH emp AS (
    SELECT (e.status = 'active') AS is_active
      FROM hris.employees e
     WHERE e.id = p_employee_id
  ),
  types AS (
    SELECT
      lt.id,
      lt.code,
      lt.is_cumulative AND COALESCE(lt.annual_credits, 0) > 0 AS carries_over,
      COALESCE(lt.annual_credits, 0) = 0 AND COALESCE(lt.max_credits, 0) > 0 AS is_seeded,
      lt.max_credits,
      EXISTS (
        SELECT 1 FROM hris.leave_credit_accruals a
         WHERE a.employee_id   = p_employee_id
           AND a.leave_type_id = lt.id
           AND a.year          = p_year
           AND a.source IN ('carryover', 'seed', 'csv_import')
      ) AS provisioned,
      (SELECT COALESCE(SUM(a.amount), 0)
         FROM hris.leave_credit_accruals a
        WHERE a.employee_id   = p_employee_id
          AND a.leave_type_id = lt.id
          AND a.year          = p_year) AS ledger_total
    FROM hris.leave_types lt
  ),
  totals AS (
    SELECT
      t.id AS leave_type_id,
      t.code,
      t.ledger_total + CASE
        WHEN t.provisioned OR NOT COALESCE((SELECT is_active FROM emp), false) THEN 0
        WHEN t.carries_over THEN GREATEST(COALESCE((
          SELECT b.balance FROM hris.leave_credit_balances b
           WHERE b.employee_id   = p_employee_id
             AND b.leave_type_id = t.id
             AND b.year          = p_year - 1
        ), 0), 0)
        WHEN t.is_seeded THEN t.max_credits
        ELSE 0
      END AS total_credits
    FROM types t
  ),
  usage AS (
    SELECT
      t.leave_type_id,
      COALESCE((
        SELECT SUM(
          CASE
            WHEN la.leave_type_id = t.leave_type_id
              OR (t.code = 'VL' AND lat.code = 'FL')
            THEN la.days_with_pay
            ELSE 0
          END
          + CASE WHEN t.code = 'SL' THEN la.sl_days_with_pay ELSE 0 END
        )
        FROM hris.leave_applications la
        JOIN hris.leave_types lat ON lat.id = la.leave_type_id
        WHERE la.employee_id = p_employee_id
          AND la.status = 'approved'::hris.approval_status
          AND EXTRACT(YEAR FROM la.start_date)::INT = p_year
          AND (
            la.leave_type_id = t.leave_type_id
            OR (t.code = 'VL' AND lat.code = 'FL')
            OR (t.code = 'SL' AND la.sl_days_with_pay > 0)
          )
      ), 0) AS used_credits
    FROM totals t
  )
  SELECT
    t.leave_type_id,
    t.total_credits::NUMERIC(8,3),
    u.used_credits::NUMERIC(8,3),
    (t.total_credits - u.used_credits)::NUMERIC(8,3)
  FROM totals t
  JOIN usage u ON u.leave_type_id = t.leave_type_id
  WHERE t.total_credits <> 0 OR u.used_credits <> 0;
$$;

COMMENT ON FUNCTION hris.projected_leave_balances(UUID, INT) IS
  'Balances a year will hold before provision_year() creates them: prior-year balance for VL/SL, max_credits seeds for SPL/FL/…, plus ledger rows, minus approved leaves of the year. Used to file leave for next year in December (migration 114).';

REVOKE ALL ON FUNCTION hris.projected_leave_balances(UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION hris.projected_leave_balances(UUID, INT) TO service_role;

-- ── 2. Carryover sync ──────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hris.sync_leave_carryover(p_year INT)
RETURNS INT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = hris, public, auth, extensions
AS $$
DECLARE
  r      RECORD;
  v_rows INT := 0;
BEGIN
  IF p_year IS NULL THEN
    RAISE EXCEPTION 'year is required';
  END IF;

  -- Not provisioned yet: provision_year() posts the first carryover.
  IF NOT EXISTS (
    SELECT 1 FROM hris.leave_credit_accruals
     WHERE year = p_year AND source IN ('carryover', 'seed')
  ) THEN
    RETURN 0;
  END IF;

  FOR r IN
    WITH keys AS (
      SELECT
        e.id  AS employee_id,
        lt.id AS leave_type_id,
        GREATEST(COALESCE(prev.balance, 0), 0) AS target,
        (SELECT COALESCE(SUM(a.amount), 0)
           FROM hris.leave_credit_accruals a
          WHERE a.employee_id   = e.id
            AND a.leave_type_id = lt.id
            AND a.year          = p_year
            AND a.source        = 'carryover') AS carried,
        EXISTS (
          SELECT 1 FROM hris.leave_credit_accruals a
           WHERE a.employee_id   = e.id
             AND a.leave_type_id = lt.id
             AND a.year          = p_year
             AND a.source        = 'carryover'
        ) AS has_carryover
      FROM hris.employees e
      CROSS JOIN hris.leave_types lt
      LEFT JOIN hris.leave_credit_balances prev
        ON prev.employee_id   = e.id
       AND prev.leave_type_id = lt.id
       AND prev.year          = p_year - 1
      WHERE lt.is_cumulative = true
        AND lt.annual_credits IS NOT NULL
        AND lt.annual_credits > 0
    )
    SELECT k.employee_id, k.leave_type_id, (k.target - k.carried) AS delta
      FROM keys k
      JOIN hris.employees e ON e.id = k.employee_id
     WHERE ABS(k.target - k.carried) >= 0.0005
       -- Same population provision_year() carries for, plus anyone it already
       -- carried for who has since left (their carryover must still be right).
       AND (e.status = 'active' OR k.has_carryover)
       AND NOT EXISTS (
         SELECT 1 FROM hris.leave_credit_accruals c
          WHERE c.employee_id   = k.employee_id
            AND c.leave_type_id = k.leave_type_id
            AND c.year          = p_year
            AND c.source        = 'csv_import'
       )
  LOOP
    INSERT INTO hris.leave_credit_accruals
      (employee_id, leave_type_id, year, amount, source, notes)
    VALUES
      (r.employee_id, r.leave_type_id, p_year, r.delta, 'carryover',
       'Carryover re-synced with the final ' || (p_year - 1) || ' balance');

    -- leave_credit_balances reads total_credits, which must equal SUM(ledger).
    INSERT INTO hris.leave_credits (employee_id, leave_type_id, year, total_credits)
    VALUES (
      r.employee_id, r.leave_type_id, p_year,
      (SELECT COALESCE(SUM(amount), 0) FROM hris.leave_credit_accruals
        WHERE employee_id = r.employee_id
          AND leave_type_id = r.leave_type_id
          AND year = p_year)
    )
    ON CONFLICT (employee_id, leave_type_id, year)
    DO UPDATE SET total_credits = EXCLUDED.total_credits;

    v_rows := v_rows + 1;
  END LOOP;

  RETURN v_rows;
END
$$;

COMMENT ON FUNCTION hris.sync_leave_carryover(INT) IS
  'Posts a carryover delta wherever the carryover into p_year no longer equals the final p_year-1 balance (late deductions, late approvals, adjustments). Skips CSV-imported keys and unprovisioned years. Idempotent. Run daily by pg_cron (migration 114).';

REVOKE ALL ON FUNCTION hris.sync_leave_carryover(INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION hris.sync_leave_carryover(INT) TO service_role;

-- ── 3. Daily cron ──────────────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION hris.cron_run_carryover_sync()
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = hris, public, auth, extensions
AS $$
DECLARE
  v_year INT := EXTRACT(YEAR FROM (now() AT TIME ZONE 'Asia/Manila'))::INT;
  v_rows INT;
BEGIN
  v_rows := hris.sync_leave_carryover(v_year);
  RETURN format('carryover into %s re-synced: %s row(s)', v_year, v_rows);
END
$$;

COMMENT ON FUNCTION hris.cron_run_carryover_sync() IS
  'pg_cron entrypoint — re-syncs the carryover into the current Manila year.';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM cron.job WHERE jobname = 'leave-carryover-sync') THEN
    PERFORM cron.unschedule('leave-carryover-sync');
  END IF;
END $$;

-- 16:30 UTC = 00:30 Asia/Manila: after the 00:05 accrual, the 00:10 yearly
-- provision and the 00:20 closed-month VL deduction.
SELECT cron.schedule(
  'leave-carryover-sync',
  '30 16 * * *',
  $$ SELECT hris.cron_run_carryover_sync(); $$
);
