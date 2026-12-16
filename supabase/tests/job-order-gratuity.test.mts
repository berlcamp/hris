// Unit tests for the Job Order Service Gratuity Pay computation.
// Run: npm run test:dtr

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGratuityPayroll,
  computeGratuityAmounts,
  computeGratuityService,
  type GratuityEmployee,
} from "../../src/lib/job-order-gratuity.ts";

const svc = (start: string, end: string | null = null) => {
  const s = computeGratuityService(start, end, 2026);
  return [s.fullMonths, s.partialDays, s.totalDays];
};

test("a full year is 12 months of 22 days", () => {
  assert.deepEqual(svc("2020-02-01"), [12, 0, 264]);
  assert.deepEqual(svc("2026-01-01", "2026-12-31"), [12, 0, 264]);
});

test("the starting month counts actual weekdays from Date Started", () => {
  // Mar 16–31, 2026 has 12 weekdays; Apr–Dec is 9 complete months.
  assert.deepEqual(svc("2026-03-16"), [9, 12, 210]);
});

test("the separation month counts actual weekdays through Date Separated", () => {
  // Jun 1–10, 2026 has 8 weekdays; Jan–May is 5 complete months.
  assert.deepEqual(svc("2020-01-01", "2026-06-10"), [5, 8, 118]);
});

test("starting and separating in the same month counts only the days between", () => {
  assert.deepEqual(svc("2026-03-09", "2026-03-13"), [0, 5, 5]);
});

test("a month with no weekday missed is complete", () => {
  // Feb 1, 2026 is a Sunday.
  assert.deepEqual(svc("2026-02-02"), [11, 0, 242]);
});

test("a partial month never exceeds 22 days", () => {
  // July 2026 has 23 weekdays; Jul 2–31 has 22.
  assert.deepEqual(svc("2026-07-02"), [5, 22, 132]);
});

test("monthly rate, gratuity, 10% tax and net, to the centavo", () => {
  assert.deepEqual(computeGratuityAmounts(500, 88), {
    monthly_rate: 11000, gratuity: 8800, tax: 880, net: 7920,
  });
  assert.deepEqual(computeGratuityAmounts(333.33, 7), {
    monthly_rate: 7333.26, gratuity: 466.66, tax: 46.67, net: 419.99,
  });
});

test("gratuity is capped at 10,000 before tax", () => {
  assert.equal(computeGratuityAmounts(500, 100).gratuity, 10000);
  assert.deepEqual(computeGratuityAmounts(500, 264), {
    monthly_rate: 11000, gratuity: 10000, tax: 1000, net: 9000,
  });
});

const emp = (o: Partial<GratuityEmployee>): GratuityEmployee => ({
  id: "x",
  full_name: "A",
  status: "active",
  daily_rate: 500,
  date_started: "2020-01-01",
  date_separated: null,
  payroll_span: null,
  ...o,
});

test("records missing a date or rate are reported, not guessed at", () => {
  const p = buildGratuityPayroll([
    emp({ full_name: "Zed" }),
    emp({ full_name: "Ann", status: "inactive", date_separated: "2026-03-31" }),
    emp({ full_name: "No start", date_started: null }),
    emp({ full_name: "Inactive", status: "inactive" }),
    emp({ full_name: "No rate", daily_rate: null }),
  ]);
  assert.deepEqual(p.rows.map((r) => [r.full_name, r.employed_to, r.gratuity]), [
    ["Ann", "2026-03-31", 6600],
    ["Zed", "2026-12-31", 10000],
  ]);
  assert.deepEqual(p.totals, {
    monthly_rate: 22000, gratuity: 16600, tax: 1660, net: 14940,
  });
  assert.deepEqual(p.skipped.map((s) => s.full_name), ["Inactive", "No rate", "No start"]);
});

test("the year's payrolls stand in for a missing date, and are reported", () => {
  const span = { start: "2026-09-01", end: "2026-10-31" };
  const p = buildGratuityPayroll([
    emp({ full_name: "Left", status: "inactive", date_started: "2026-08-03", payroll_span: span }),
    emp({ full_name: "No start", date_started: null, payroll_span: span }),
    // Dates on the roster always win over payroll dates.
    emp({ full_name: "Known", status: "inactive", date_separated: "2026-01-31", payroll_span: span }),
    emp({ full_name: "Working", payroll_span: span }),
  ]);
  assert.deepEqual(
    p.rows.map((r) => [r.full_name, r.employed_from, r.employed_to, r.totalDays]),
    [
      ["Known", "2020-01-01", "2026-01-31", 22],
      ["Left", "2026-08-03", "2026-10-31", 66],
      ["No start", "2026-09-01", "2026-12-31", 88],
      ["Working", "2020-01-01", "2026-12-31", 264],
    ],
  );
  assert.deepEqual(p.estimated.map((e) => e.full_name), ["Left", "No start"]);
  assert.equal(p.skipped.length, 0);
});

test("people with no service in the year are neither paid nor reported", () => {
  const p = buildGratuityPayroll([
    emp({ date_separated: "2025-12-31" }),
    emp({ date_started: "2027-01-04" }),
  ]);
  assert.equal(p.rows.length + p.skipped.length, 0);
});
