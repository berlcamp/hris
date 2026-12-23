// Unit tests for the Job Order Gratuity Pay & Wage Premium computation.
// Run: npm run test:dtr

import assert from "node:assert/strict";
import test from "node:test";
import {
  buildGratuityPayroll,
  computeGratuityAmounts,
  computeGratuityService,
  gratuityComputationLines,
  splitGratuityPayroll,
  type GratuityEmployee,
} from "../../src/lib/job-order-gratuity.ts";

const svc = (start: string, end: string | null = null) => {
  const s = computeGratuityService(start, end, 2026);
  return [s.fullMonths, s.partialDays, s.totalDays, s.monthsOfService];
};

test("complete months are 22 days; partial months count actual weekdays", () => {
  assert.deepEqual(svc("2020-02-01"), [12, 0, 264, 12]);
  // Mar 16–31, 2026 has 12 weekdays; Jun 1–10 has 8.
  assert.deepEqual(svc("2026-03-16"), [9, 12, 210, 9]);
  // Ten holidays fall between Jan 1 and Jun 10.
  assert.deepEqual(svc("2020-01-01", "2026-06-10"), [5, 8, 108, 5]);
  assert.deepEqual(svc("2026-03-09", "2026-03-13"), [0, 5, 5, 0]);
  // Feb 1, 2026 is a Sunday, so no working day was missed.
  assert.deepEqual(svc("2026-02-02").slice(0, 3), [11, 0, 242]);
  // July 2026 has 23 weekdays; a partial month never exceeds 22.
  assert.deepEqual(svc("2026-07-02").slice(0, 3), [5, 22, 132]);
});

test("months of service run from date to date", () => {
  assert.equal(svc("2026-03-16", "2026-05-15")[3], 2);
  assert.equal(svc("2026-03-16", "2026-05-14")[3], 1);
  assert.equal(svc("2026-01-01", "2026-04-30")[3], 4);
  assert.equal(svc("2026-01-01", "2026-04-29")[3], 3);
  assert.equal(svc("2026-01-31", "2026-02-28")[3], 1);
});

test("pay is daily rate x 20% x working days, up to each cap", () => {
  const pay = (rate: number, start: string) => {
    const a = computeGratuityAmounts(rate, computeGratuityService(start, null, 2026), true);
    return [a.gratuity, a.wage_premium, a.accrued, a.net];
  };
  // 10 days × 500 × 20%: below both caps, so the two columns are equal.
  assert.deepEqual(pay(500, "2026-12-18"), [1000, 1000, 2000, 2000]);
  // Oct 27–30 is 4 weekdays, plus two complete months: 48 days. Gratuity is
  // held to the 2-month cap.
  assert.deepEqual(pay(500, "2026-10-27"), [3000, 4800, 7800, 7800]);
  // Caps by length of service, from under 2 months to 6 or more.
  const cap = (start: string) => pay(5000, start)[0];
  assert.deepEqual(
    ["12-01", "11-02", "11-01", "10-01", "09-01", "08-01", "07-02", "07-01", "01-01"]
      .map((d) => cap(`2026-${d}`)),
    [2000, 2000, 3000, 4000, 5000, 6000, 6000, 10000, 10000],
  );
});

const emp = (o: Partial<GratuityEmployee>): GratuityEmployee => ({
  id: "x",
  full_name: "A",
  status: "active",
  daily_rate: 500,
  date_started: "2020-01-01",
  date_separated: null,
  landbank_account_number: null,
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
  assert.deepEqual(p.rows.map((r) => [r.full_name, r.employed_to, r.daily_rate, r.gratuity]), [
    ["Ann", "2026-03-31", 500, 0],
    ["Zed", "2026-12-31", 500, 10000],
  ]);
  assert.deepEqual(p.totals, {
    accrued: 26200, gratuity: 10000, wage_premium: 16200, net: 26200,
  });
  assert.deepEqual(p.skipped.map((s) => s.full_name), ["Inactive", "No rate", "No start"]);
});

test("gratuity is only for people still employed at year end", () => {
  const p = buildGratuityPayroll([
    emp({ full_name: "Last day", date_separated: "2026-12-31" }),
    emp({ full_name: "Left", date_separated: "2026-12-30" }),
    emp({ full_name: "Present" }),
  ]);
  assert.deepEqual(
    p.rows.map((r) => [r.full_name, r.present, r.gratuity, r.wage_premium, r.net]),
    [
      ["Last day", true, 10000, 10000, 20000],
      ["Left", false, 0, 10000, 10000],
      ["Present", true, 10000, 10000, 20000],
    ],
  );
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

test("the summary shows complete months and odd days on their own lines", () => {
  const [row] = buildGratuityPayroll([emp({ daily_rate: 480, date_started: "2026-09-03" })]).rows;
  const lines = gratuityComputationLines(row);
  assert.deepEqual(lines, [
    { months: 3, days: 0, formula: "480*20%*22*3mo.", amount: 6336 },
    { months: 0, days: 20, formula: "480*20%*20days", amount: 1920 },
  ]);
  // Under the cap, the lines add up to the wage premium paid.
  assert.equal(lines[0].amount + lines[1].amount, row.wage_premium);
});

test("holidays are deducted only from people who separated", () => {
  const p = buildGratuityPayroll([
    emp({ full_name: "Left", daily_rate: 480, date_started: "2025-11-24", date_separated: "2026-01-30" }),
    emp({ full_name: "Present", daily_rate: 480, date_started: "2026-12-01" }),
  ]);
  assert.deepEqual(p.rows.map((r) => [r.full_name, r.holidays, r.totalDays, r.wage_premium]), [
    ["Left", 1, 21, 2016],
    ["Present", 0, 22, 2112],
  ]);
  assert.deepEqual(gratuityComputationLines(p.rows[0]), [
    { months: 1, days: 0, formula: "480*20%*22*1mo.", amount: 2112 },
    { months: 0, days: -1, formula: "less 1 holiday", amount: -96 },
  ]);
});

test("holidays outside the days served are not deducted", () => {
  // Separating on Aug 20 leaves out Aug 21 and 31.
  assert.equal(computeGratuityService("2026-08-03", "2026-08-20", 2026).holidays, 0);
  assert.equal(computeGratuityService("2026-08-03", "2026-08-21", 2026).holidays, 1);
});

test("the separate payroll takes only the listed people, each part with its own totals", () => {
  const payroll = buildGratuityPayroll([
    emp({ id: "a", full_name: "A", landbank_account_number: "0817-0000-01" }),
    emp({ id: "b", full_name: "B", daily_rate: 300 }),
    emp({ id: "c", full_name: "C", date_started: null }),
  ]);
  const { main, separate } = splitGratuityPayroll(payroll, new Set(["b", "c"]));
  assert.deepEqual(main.rows.map((r) => [r.id, r.landbank_account_number]), [["a", "0817-0000-01"]]);
  assert.deepEqual(separate.rows.map((r) => r.id), ["b"]);
  assert.deepEqual(separate.skipped.map((n) => n.id), ["c"]);
  assert.equal(main.skipped.length, 0);
  assert.equal(main.totals.net + separate.totals.net, payroll.totals.net);
});

test("people who separated during the year go to the separate payroll", () => {
  const payroll = buildGratuityPayroll([
    emp({ id: "a", full_name: "A" }),
    emp({ id: "b", full_name: "B", status: "inactive", date_separated: "2026-06-30" }),
  ]);
  const { main, separate } = splitGratuityPayroll(payroll, new Set());
  assert.deepEqual(main.rows.map((r) => r.id), ["a"]);
  assert.deepEqual(separate.rows.map((r) => [r.id, r.present]), [["b", false]]);
});

test("the second LandBank payroll takes its listed people off the other two", () => {
  const payroll = buildGratuityPayroll([
    emp({ id: "a", full_name: "A", landbank_account_number: "0817-0000-01" }),
    emp({ id: "b", full_name: "B", landbank_account_number: "0817-0000-02" }),
    emp({ id: "c", full_name: "C" }),
  ]);
  const { main, separate, second } = splitGratuityPayroll(
    payroll,
    new Set(["c"]),
    new Set(["b"]),
  );
  assert.deepEqual(main.rows.map((r) => r.id), ["a"]);
  assert.deepEqual(second.rows.map((r) => [r.id, r.landbank_account_number]), [["b", "0817-0000-02"]]);
  assert.deepEqual(separate.rows.map((r) => r.id), ["c"]);
  assert.equal(main.totals.net + separate.totals.net + second.totals.net, payroll.totals.net);
});
