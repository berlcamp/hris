// Unit tests for the "jo_editor" role (migrations 116/117): views the Job
// Orders module, edits JO employee details, and writes nothing else.
//
// Run: npm run test:dtr

import assert from "node:assert/strict";
import test from "node:test";
import {
  canAccessDtr,
  canEditJobOrderEmployees,
  canManageJobOrderPayroll,
  canManageJobOrders,
  canViewJobOrders,
  primaryRole,
} from "../../src/lib/auth-helpers.ts";
import { canDeletePayroll } from "../../src/lib/job-order-payroll-guards.ts";
import { jobOrderEmployeeSchema } from "../../src/lib/validations/job-order-schema.ts";

test("jo_editor may open the module and edit JO employees", () => {
  assert.equal(canViewJobOrders(["jo_editor"]), true);
  assert.equal(canEditJobOrderEmployees(["jo_editor"]), true);
});

test("jo_editor may not write memos, special orders, areas or signatories", () => {
  assert.equal(canManageJobOrders(["jo_editor"]), false);
});

test("jo_editor may not write payroll, whatever the switch says", () => {
  assert.equal(
    canManageJobOrderPayroll({ roles: ["jo_editor"], canManageModulePayroll: true }),
    false,
  );
  assert.equal(canDeletePayroll(["jo_editor"]), false);
});

test("managers keep employee editing; jo_viewer and others do not gain it", () => {
  for (const role of ["super_admin", "hr_admin", "jo_manager"] as const) {
    assert.equal(canEditJobOrderEmployees([role]), true, role);
  }
  for (const role of ["jo_viewer", "cos_manager", "department_head", "employee"] as const) {
    assert.equal(canEditJobOrderEmployees([role]), false, role);
  }
  assert.equal(canEditJobOrderEmployees(undefined), false);
});

test("jo_editor has no Monthly DTR and ranks between cos_manager and jo_viewer", () => {
  assert.equal(canAccessDtr(["jo_editor"]), false);
  assert.equal(primaryRole(["jo_editor", "cos_manager"]), "cos_manager");
  assert.equal(primaryRole(["jo_viewer", "jo_editor"]), "jo_editor");
});

const base = {
  full_name: "Dela Cruz, Juan",
  area_id: "7b0c1f0e-5a52-4c1c-9d43-0d8f5f3b2a11",
  has_atm: false,
  status: "active",
};

test("date_separated is optional and may not precede date_started", () => {
  const ok = (extra: object) =>
    jobOrderEmployeeSchema.safeParse({ ...base, ...extra }).success;
  assert.equal(ok({}), true);
  assert.equal(ok({ date_started: "2026-01-05", date_separated: "" }), true);
  assert.equal(ok({ date_separated: "2026-06-30" }), true);
  assert.equal(ok({ date_started: "2026-01-05", date_separated: "2026-01-05" }), true);
  assert.equal(ok({ date_started: "2026-01-05", date_separated: "2026-01-04" }), false);
});
