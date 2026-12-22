// Applying a correction must re-charge the VL deduction of the months it
// touched. The daily cron only revisits the previous month, so without this a
// correction to an older month left the original deduction in place for good
// (June 2026 still showed -10.5 VL after its correction was approved).
//
// Runs the real applyCorrectionItems — the path approval, direct-apply and DTR
// Creator all share — with a resolver hook for the "@/" alias and "server-only".
//
// Requires Node >= 22.15 and a running stack:
//   colima start && npm run db:start && npm run db:reset && npm run test:db

import assert from "node:assert/strict";
import test from "node:test";
import { execSync } from "node:child_process";
import { existsSync } from "node:fs";
import * as nodeModule from "node:module";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

// The installed @types/node predates registerHooks (Node 22.15).
type NextResolve = (specifier: string, context: unknown) => unknown;
const { registerHooks } = nodeModule as unknown as {
  registerHooks(hooks: {
    resolve(specifier: string, context: unknown, next: NextResolve): unknown;
  }): void;
};
registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "server-only") {
      return { url: "data:text/javascript,export {}", shortCircuit: true };
    }
    if (specifier.startsWith("@/")) {
      const url = new URL(`../../src/${specifier.slice(2)}.ts`, import.meta.url);
      if (existsSync(url)) return next(url.href, context);
    }
    return next(specifier, context);
  },
});
const { applyCorrectionItems } = await import("../../src/lib/attendance-correction-apply.ts");
const { monthsOfDates } = await import("../../src/lib/attendance-deduction-recompute.ts");
const { liveCharges } = await import("../../src/lib/attendance-live-charges.ts");

const PROJECT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const status = JSON.parse(
  execSync("npx supabase status -o json", { cwd: PROJECT_DIR, encoding: "utf8" }),
);
const admin = createClient(status.API_URL, status.SERVICE_ROLE_KEY, {
  db: { schema: "hris" },
  auth: { autoRefreshToken: false, persistSession: false },
});

const EMP = "00000000-0000-0000-0000-0000000000e2";
const REVIEWER = { id: "00000000-0000-0000-0000-00000000aaaa", email: "hr@example.gov" };
// Long closed, and a year no other suite touches. Two Wednesdays.
const YEAR = 2013;
const DAYS = ["2013-06-12", "2013-07-10"];
let VL = "";

async function cleanup() {
  await admin.from("attendance_correction_requests").delete()
    .eq("employee_id", EMP).gte("date_from", `${YEAR}-01-01`).lte("date_to", `${YEAR}-12-31`);
  await admin.from("attendance_logs").delete()
    .eq("employee_id", EMP).gte("date", `${YEAR}-01-01`).lte("date", `${YEAR}-12-31`);
  for (const t of ["leave_credit_accruals", "leave_credits"]) {
    await admin.from(t).delete().eq("employee_id", EMP).eq("year", YEAR);
  }
}

async function deductions() {
  const { data, error } = await admin.from("leave_credit_accruals").select("month, amount")
    .eq("employee_id", EMP).eq("leave_type_id", VL).eq("year", YEAR)
    .eq("source", "attendance_deduction");
  assert.equal(error, null);
  const sum = (m: number) =>
    data!.filter((r) => r.month === m).reduce((s, r) => s + Number(r.amount), 0);
  return { june: sum(6), july: sum(7), rows: data!.length };
}

test.before(async () => {
  VL = (await admin.from("leave_types").select("id").eq("code", "VL").single()).data!.id;
  await cleanup();
});
test.after(cleanup);

test("monthsOfDates returns each month once, in order", () => {
  assert.deepEqual(monthsOfDates(["2026-01-02", "2025-12-31", "2026-01-30"]), [
    { year: 2025, month: 12 },
    { year: 2026, month: 1 },
  ]);
});

test("an applied correction returns the VL charged for every month it touches", async () => {
  // Present in the morning only, so each day is charged half a day.
  const { data: logs, error: logErr } = await admin.from("attendance_logs").insert(
    DAYS.map((date) => ({
      employee_id: EMP, date, source: "biometric",
      time_in_am: `${date}T08:00:00`, time_out_am: `${date}T12:00:00`,
    })),
  ).select("*").order("date");
  assert.equal(logErr, null);
  for (const month of [6, 7]) {
    const { error } = await admin.rpc("apply_attendance_vl_deduction", {
      p_year: YEAR, p_month: month, p_employee_id: EMP,
    });
    assert.equal(error, null);
  }
  const charged = await deductions();
  assert.ok(charged.june < 0 && charged.july < 0, "precondition: both months are charged");

  const { data: req, error: reqErr } = await admin.from("attendance_correction_requests").insert({
    employee_id: EMP, date_from: DAYS[0], date_to: DAYS[1], reason: "device was down",
    direct_apply: true, requested_by_email: "hr@example.gov",
  }).select("id").single();
  assert.equal(reqErr, null);
  const { error: itemErr } = await admin.from("attendance_correction_items").insert(
    logs!.map((l) => ({
      request_id: req!.id, duty_date: l.date, attendance_log_id: l.id, disposition: "update",
      proposed_time_in_am: "08:00", proposed_time_out_am: "12:00",
      proposed_time_in_pm: "13:00", proposed_time_out_pm: "17:00",
      before: {
        time_in_am: l.time_in_am, time_out_am: l.time_out_am, time_in_pm: l.time_in_pm,
        time_out_pm: l.time_out_pm, schedule_id: l.schedule_id, source: l.source,
      },
    })),
  );
  assert.equal(itemErr, null);

  const outcome = await applyCorrectionItems(
    admin as never, req!.id, EMP, REVIEWER, "device was down",
  );
  assert.equal(outcome, "applied");

  const after = await deductions();
  assert.equal(after.june, 0);
  assert.equal(after.july, 0);
  assert.equal(after.rows, 4, "history is kept: one charge and one reversal per month");

  const { data: lc } = await admin.from("leave_credits").select("total_credits")
    .eq("employee_id", EMP).eq("leave_type_id", VL).eq("year", YEAR).single();
  assert.equal(Number(lc!.total_credits), 0, "the displayed balance follows the ledger");
});

// The correction form's "Currently" column read the minutes stored when the
// punches were imported, so a no-break shift set in the calendar afterwards
// still showed UT 240m while the DTR charged nothing.
test("a saved day is charged against the calendar's schedule, not the stored minutes", async () => {
  const date = "2013-06-19"; // a Wednesday
  const { data: sched, error } = await admin.from("schedules").insert({
    name: "Live charge test 7-3", time_in: "07:00", time_out: "15:00",
    break_start: null, break_end: null,
  }).select("id").single();
  assert.equal(error, null, error?.message);
  const row = {
    employee_id: EMP, date, schedule_id: null,
    time_in_am: `${date}T06:57:00+00:00`, time_out_am: null,
    time_in_pm: null, time_out_pm: `${date}T15:03:00+00:00`,
    is_absent: false,
  };
  try {
    const [before] = await liveCharges(admin as never, [row]);
    assert.ok(before.undertime_minutes > 0, "against the regular shift with a lunch break");
    const { error: ovErr } = await admin.from("schedule_overrides").insert({
      employee_id: EMP, date, schedule_id: sched!.id, is_rest_day: false,
    });
    assert.equal(ovErr, null, ovErr?.message);
    const [after] = await liveCharges(admin as never, [row]);
    assert.equal(after.late_minutes, 0);
    assert.equal(after.undertime_minutes, 0);
  } finally {
    await admin.from("schedule_overrides").delete().eq("employee_id", EMP).eq("date", date);
    await admin.from("schedules").delete().eq("id", sched!.id);
  }
});
