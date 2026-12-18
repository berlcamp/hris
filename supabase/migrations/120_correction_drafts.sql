-- Attendance corrections: Save as draft, then Submit for review.
--
-- Every filer now saves drafts and submits them to the review queue, including
-- the roles that used to apply on save (HR Admin, DTR Manager, OCM Admin). The
-- form writes no attendance at all any more; only approveCorrectionRequest does.
--
-- 1. 'draft' joins the status list. A draft is visible only to whoever saved
--    it (listCorrectionRequests / getCorrectionRequest filter on requested_by),
--    and it does NOT hold the one-live-request-per-date-range lock:
--    acr_no_overlapping_pending is partial on status IN ('pending',
--    'needs_rebase'), so a forgotten draft never blocks anyone. The lock is
--    taken at submit, when the row turns 'pending'.
--
-- 2. proof_waived. The supporting document stays optional for the roles that
--    used to apply directly — they are the party that would have judged it —
--    but their filings are no longer direct_apply, which is what
--    acr_proof_unless_direct keyed on. The server sets proof_waived from the
--    filer's role; the client never decides it.
--
-- 3. acr_proof_unless_direct is rebuilt so a draft may be saved before its
--    documents are attached. Submit is where proof becomes mandatory.
--
-- direct_apply keeps its meaning — "applied on save, no approval step" — and
-- remains true for DTR Creator batches and for every historical direct filing.

SET search_path TO hris, public, auth, extensions;

ALTER TABLE hris.attendance_correction_requests
  DROP CONSTRAINT IF EXISTS attendance_correction_requests_status_check;
ALTER TABLE hris.attendance_correction_requests
  ADD CONSTRAINT attendance_correction_requests_status_check
  CHECK (status IN ('draft','pending','needs_rebase','approved','rejected','cancelled'));

ALTER TABLE hris.attendance_correction_requests
  ADD COLUMN IF NOT EXISTS proof_waived BOOLEAN NOT NULL DEFAULT false;

COMMENT ON COLUMN hris.attendance_correction_requests.proof_waived IS
  'True when the filer''s role (HR Admin, DTR Manager, OCM Admin, Super Admin) '
  'may submit without a supporting document. Set by the server from the role. '
  'See acr_proof_unless_direct.';

ALTER TABLE hris.attendance_correction_requests
  DROP CONSTRAINT IF EXISTS acr_proof_unless_direct;
ALTER TABLE hris.attendance_correction_requests
  ADD CONSTRAINT acr_proof_unless_direct
  CHECK (status = 'draft' OR direct_apply OR proof_waived OR proof_path IS NOT NULL);

-- The filer's own drafts, listed on every visit to /attendance-corrections.
CREATE INDEX IF NOT EXISTS idx_acr_drafts_by_filer
  ON hris.attendance_correction_requests(requested_by)
  WHERE status = 'draft';
