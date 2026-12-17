-- Migration 118: add the Special Leave Benefits for Women code to
-- hris.leave_type_code.
--
-- On its own because Postgres refuses to use an enum value in the same
-- transaction that added it. Migration 119 creates the leave type.

SET search_path TO hris, public, auth, extensions;

ALTER TYPE hris.leave_type_code ADD VALUE IF NOT EXISTS 'SLBW';
