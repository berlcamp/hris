-- Migration 115: editable body sentence on Job Order Special Orders.
--
-- The "In the exigency of public service ..." paragraph was hard-coded in the
-- printable, but the office words it differently per order. NULL prints the
-- standard sentence, so every existing order keeps printing as it did.
--
-- The text may contain <i>...</i> around italic words and {effective} where
-- the order's period_covered prints; see
-- src/lib/job-order-special-order-body.ts. All other markup prints literally.

SET search_path TO hris, public, auth, extensions;

ALTER TABLE hris.job_order_special_orders
  ADD COLUMN IF NOT EXISTS body_text TEXT;
