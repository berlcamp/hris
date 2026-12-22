-- Migration 121: OFF as its own choice in the employee schedule calendar.
--
-- A per-date override was a schedule or a rest day. OFF is a rest day in every
-- rule (no hours owed, never an absence, no VL deduction), so is_rest_day stays
-- true and hris.resolve_day_schedule needs no change. is_off only decides what
-- the DTR prints when nobody punched: OFF, instead of REST DAY or the weekday.

SET search_path TO hris, public, auth, extensions;

ALTER TABLE hris.schedule_overrides
  ADD COLUMN IF NOT EXISTS is_off BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE hris.schedule_overrides
  DROP CONSTRAINT IF EXISTS schedule_overrides_off_chk;
ALTER TABLE hris.schedule_overrides
  ADD CONSTRAINT schedule_overrides_off_chk CHECK (NOT is_off OR is_rest_day);

NOTIFY pgrst, 'reload schema';
