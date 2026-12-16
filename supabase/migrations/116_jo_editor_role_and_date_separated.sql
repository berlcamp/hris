-- Migration 116: add the "jo_editor" role and job_order_employees.date_separated.
--
-- JO Editor opens and prints every Job Orders page like jo_viewer, and may also
-- edit the details of an existing JO employee. It cannot add or delete JO
-- employees, and cannot create or change payrolls, memoranda, special orders,
-- area assignments or signatories. App-side: canEditJobOrderEmployees() in
-- src/lib/auth-helpers.ts.
--
-- A newly added enum value cannot be referenced in the transaction that adds
-- it, so the rank and RLS changes live in migration 117.
SET search_path TO hris, public, auth, extensions;

ALTER TYPE hris.user_role
  ADD VALUE IF NOT EXISTS 'jo_editor';

ALTER TABLE hris.job_order_employees
  ADD COLUMN IF NOT EXISTS date_separated date;

COMMENT ON COLUMN hris.job_order_employees.date_separated IS
  'Optional date the Job Order employee left. Informational: it does not change status.';
