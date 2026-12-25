-- Migration 122: approved Vacation Leave counts toward the 5 forced-leave days.
--
-- CSC: an employee who takes 5 or more days of vacation leave in the year has
-- complied with mandatory/forced leave, whatever the application was filed as.
-- Until now only applications filed as FL lowered the FL balance, so it did not
-- show the forced leave an employee still has to take.
--
-- FL used = approved FL days + approved VL days, stopping at the FL credits, so
-- VL never pushes FL below zero. Rules kept or implied:
--   * VL is charged exactly as before (its own leaves + FL, migration 107);
--     no VL or SL balance changes, so the yearly carryover does not either.
--   * Monetization is filed on the VL type (migration 109) but is not leave
--     taken, so it does not count toward FL.
--   * Only paid days (days_with_pay) of approved leaves count.
--
-- Balances are derived, so this applies to existing leaves at once and no data
-- is rewritten. Both the view and hris.projected_leave_balances() change.

SET search_path TO hris, public, auth, extensions;

-- ── 1. Balance view ────────────────────────────────────────────────────────
CREATE OR REPLACE VIEW hris.leave_credit_balances AS
SELECT
  lc.id,
  lc.employee_id,
  lc.leave_type_id,
  lc.year,
  lc.total_credits,
  u.used_credits::numeric(8,3) AS used_credits,
  (lc.total_credits - u.used_credits)::numeric(8,3) AS balance
FROM hris.leave_credits lc
JOIN hris.leave_types lct ON lct.id = lc.leave_type_id
LEFT JOIN LATERAL (
  SELECT
    COALESCE(SUM(
      CASE
        WHEN la.leave_type_id = lc.leave_type_id
          -- CSC: Mandatory/Forced Leave is taken out of Vacation Leave.
          OR (lct.code = 'VL' AND lat.code = 'FL')
        THEN la.days_with_pay
        ELSE 0
      END
      -- Special monetization charges SL once VL is exhausted (migration 109).
      + CASE WHEN lct.code = 'SL' THEN la.sl_days_with_pay ELSE 0 END
    ), 0) AS charged,
    -- Ordinary VL that also counts as forced leave taken.
    COALESCE(SUM(la.days_with_pay) FILTER (
      WHERE lct.code = 'FL' AND lat.code = 'VL' AND la.monetization_type IS NULL
    ), 0) AS vl_toward_fl
  FROM hris.leave_applications la
  JOIN hris.leave_types lat ON lat.id = la.leave_type_id
  WHERE la.employee_id = lc.employee_id
    AND la.status = 'approved'::hris.approval_status
    AND EXTRACT(YEAR FROM la.start_date)::INT = lc.year
    AND (
      la.leave_type_id = lc.leave_type_id
      OR (lct.code = 'VL' AND lat.code = 'FL')
      OR (lct.code = 'FL' AND lat.code = 'VL')
      OR (lct.code = 'SL' AND la.sl_days_with_pay > 0)
    )
) a ON true
CROSS JOIN LATERAL (
  SELECT a.charged
       + LEAST(a.vl_toward_fl, GREATEST(lc.total_credits - a.charged, 0)) AS used_credits
) u;

COMMENT ON VIEW hris.leave_credit_balances IS
  'Derived balance per (employee, leave_type, year): total credits minus approved leave_applications.days_with_pay (excludes LWOP days). VL also counts approved Forced Leave (migration 107); FL also counts approved ordinary VL, down to zero (migration 122); SL also counts sl_days_with_pay of approved special monetizations (migration 109). 3-decimal precision.';

ALTER VIEW hris.leave_credit_balances SET (security_barrier = true);
GRANT SELECT ON hris.leave_credit_balances TO authenticated, anon, service_role;

-- ── 2. Projected balances ──────────────────────────────────────────────────
-- Same body as migration 114 plus the `final` step.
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
  ),
  -- Ordinary approved VL also uses up the forced-leave days, never below zero.
  final AS (
    SELECT
      t.leave_type_id,
      t.total_credits,
      u.used_credits + CASE WHEN t.code = 'FL' THEN
        LEAST(
          COALESCE((
            SELECT SUM(la.days_with_pay)
              FROM hris.leave_applications la
              JOIN hris.leave_types lat ON lat.id = la.leave_type_id
             WHERE la.employee_id = p_employee_id
               AND la.status = 'approved'::hris.approval_status
               AND EXTRACT(YEAR FROM la.start_date)::INT = p_year
               AND lat.code = 'VL'
               AND la.monetization_type IS NULL
          ), 0),
          GREATEST(t.total_credits - u.used_credits, 0)
        )
      ELSE 0 END AS used_credits
    FROM totals t
    JOIN usage u ON u.leave_type_id = t.leave_type_id
  )
  SELECT
    f.leave_type_id,
    f.total_credits::NUMERIC(8,3),
    f.used_credits::NUMERIC(8,3),
    (f.total_credits - f.used_credits)::NUMERIC(8,3)
  FROM final f
  WHERE f.total_credits <> 0 OR f.used_credits <> 0;
$$;

REVOKE ALL ON FUNCTION hris.projected_leave_balances(UUID, INT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION hris.projected_leave_balances(UUID, INT) TO service_role;
