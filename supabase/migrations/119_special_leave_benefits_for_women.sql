-- Migration 119: Special Leave Benefits for Women (RA 9710, CSC MC 25 s.2010).
--
-- Up to two months with full pay after surgery for a gynecological disorder.
-- Non-cumulative and non-convertible.
--
-- Credits are granted PER CASE, not yearly: max_credits and annual_credits are
-- both NULL on purpose, so provision_year() and projected_leave_balances()
-- never seed it. HR adds the approved days through Leave Credits → Adjust
-- Credits; until then the balance is 0 and the leave cannot be filed
-- (src/lib/leave-charging.ts). Setting max_credits here would hand the days to
-- every active employee each January.

SET search_path TO hris, public, auth, extensions;

INSERT INTO hris.leave_types
  (code, name, max_credits, annual_credits, is_cumulative, is_convertible, applicable_to)
SELECT 'SLBW', 'Special Leave Benefits for Women', NULL, NULL, false, false, 'female'
WHERE NOT EXISTS (SELECT 1 FROM hris.leave_types WHERE code = 'SLBW');
