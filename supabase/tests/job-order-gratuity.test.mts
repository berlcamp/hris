// Unit tests for the Job Order Gratuity Pay & Wage Premium computation.
// Run: npm run test:dtr

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGratuityPayroll,
  computeGratuityAmounts,
  computeGratuityService,
  type GratuityEmployee,
} from "../../src/lib/job-order-gratuity.ts";

const svc = (start: string, end: string | null = null, year = 2026) => {
  const s = computeGratuityService(start, end, year);
  return [s.fullMonths, s.partialMonths.map((m) => `${m.days}/${m.daysInMonth}`), s.monthsOfService];
};

test("months count as complete only from the first day to the last", () => {
  assert.deepEqual(svc("2020-02-01"), [12, [], 12]);
  assert.deepEqual(svc("2026-03-16"), [9, ["16/31"], 9]);
  assert.deepEqual(svc("2020-01-01", "2026-06-10"), [5, ["10/30"], 5]);
  assert.deepEqual(svc("2026-03-09", "2026-03-13"), [0, ["5/31"], 0]);
  // Feb 1, 2026 is a Sunday, but days served are calendar days.
  assert.deepEqual(svc("2026-02-02"), [10, ["27/28"], 10]);
});

test("months of service run from date to date", () => {
  assert.equal(svc("2026-03-16", "2026-05-15")[2], 2);
  assert.equal(svc("2026-03-16", "2026-05-14")[2], 1);
  assert.equal(svc("2026-01-01", "2026-04-30")[2], 4);
  assert.equal(svc("2026-01-01", "2026-04-29")[2], 3);
  assert.equal(svc("2026-01-31", "2026-02-28")[2], 1);
});

test("matches the 2025 payroll this form is modelled on", () => {
  const pay = (rate: number, start: string) => {
    const a = computeGratuityAmounts(rate, computeGratuityService(start, null, 2025));
    return [a.accrued, a.gratuity, a.wage_premium, a.tax, a.net];
  };
  assert.deepEqual(pay(20000, "2025-10-27"), [13645.16, 5000, 8645.16, 682.26, 12962.9]);
  assert.deepEqual(pay(25000, "2025-10-01"), [19000, 6000, 13000, 950, 18050]);
  assert.deepEqual(pay(25000, "2025-12-01"), [9000, 4000, 5000, 450, 8550]);
  assert.deepEqual(pay(24000, "2025-08-14"), [20000, 7000, 13000, 1000, 19000]);
  assert.deepEqual(pay(60000, "2023-05-01"), [20000, 7000, 13000, 1000, 19000]);
});

test("below the caps, gratuity and wage premium are the same amount", () => {
  const a = computeGratuityAmounts(11000, computeGratuityService("2026-12-01", null, 2026));
  assert.deepEqual(a, {
    monthly_rate: 11000, accrued: 4400, gratuity: 2200, wage_premium: 2200, tax: 220, net: 4180,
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
    ["Ann", "2026-03-31", 6000],
    ["Zed", "2026-12-31", 7000],
  ]);
  assert.deepEqual(p.totals, {
    monthly_rate: 22000, accrued: 32600, gratuity: 13000, wage_premium: 19600, tax: 1630, net: 30970,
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
    p.rows.map((r) => [r.full_name, r.employed_from, r.employed_to, r.monthsOfService]),
    [
      ["Known", "2020-01-01", "2026-01-31", 1],
      ["Left", "2026-08-03", "2026-10-31", 2],
      ["No start", "2026-09-01", "2026-12-31", 4],
      ["Working", "2020-01-01", "2026-12-31", 12],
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
