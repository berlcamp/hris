-- Migration 117: rank the "jo_editor" role and give it read-only RLS.
--
-- 1. hris.user_role_rank gains jo_editor, just above jo_viewer. Mirrored by
--    ROLE_PRECEDENCE in src/lib/auth-helpers.ts — change both together.
--
-- 2. Every Job Orders table gets a SELECT-only policy for jo_editor. Its one
--    write, updating a JO employee, goes through updateJobOrderEmployee, which
--    uses the admin client and writes the audit trail. An UPDATE policy here
--    would let a session bypass both, and soft-delete rows via deleted_at.
SET search_path TO hris, public, auth, extensions;

CREATE OR REPLACE FUNCTION hris.user_role_rank(r hris.user_role)
RETURNS integer
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT CASE r
    WHEN 'super_admin' THEN 1
    WHEN 'hr_admin' THEN 2
    WHEN 'ocm_admin' THEN 3
    WHEN 'dtr_manager' THEN 4
    WHEN 'hr_record_manager' THEN 5
    WHEN 'department_admin_and_department_head' THEN 6
    WHEN 'department_head' THEN 7
    WHEN 'department_admin' THEN 8
    WHEN 'jo_manager' THEN 9
    WHEN 'cos_manager' THEN 10
    WHEN 'jo_editor' THEN 11
    WHEN 'jo_viewer' THEN 12
    WHEN 'event_attendance_officer' THEN 13
    WHEN 'employee' THEN 14
    ELSE 99
  END;
$$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'job_order_areas',
    'job_order_employees',
    'job_order_payrolls',
    'job_order_payroll_members',
    'job_order_memos',
    'job_order_memo_members',
    'job_order_special_orders',
    'job_order_special_order_members',
    'job_order_signatories'
  ] LOOP
    EXECUTE format('DROP POLICY IF EXISTS %I ON hris.%I', 'editor_select_' || t, t);
    EXECUTE format(
      'CREATE POLICY %I ON hris.%I FOR SELECT USING (hris.get_user_role() = %L::hris.user_role)',
      'editor_select_' || t, t, 'jo_editor'
    );
  END LOOP;
END;
$$;
