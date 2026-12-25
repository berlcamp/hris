// Stack test for migration 107: approved Forced Leave lowers the VL balance
// (CSC), and Wellness Leave exists with a 5-day 2026 seed. Also migration 122:
// approved ordinary VL counts toward the forced-leave days.
//
// Requires Node >= 22 and a running stack:
//   colima start && npm run db:start && npm run db:reset && npm run test:db

import assert from "node:assert/strict";
import test from "node:test";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";

const PROJECT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const status = JSON.parse(
  execSync("npx supabase status -o json", { cwd: PROJECT_DIR, encoding: "utf8" }),
);
const admin = createClient(status.API_URL, status.SERVICE_ROLE_KEY, {
  db: { schema: "hris" },
  auth: { autoRefreshToken: false, persistSession: false },
});

// Seeded by supabase/seed.sql, active plantilla.
const EMP = "00000000-0000-0000-0000-0000000000e2";
// A year nothing else in the suite touches.
const YEAR = 2032;

const typeId: Record<string, string> = {};

async function cleanup() {
  // provision_year() seeds every active employee, so clear the whole year.
  await admin.from("leave_credit_accruals").delete().eq("year", YEAR);
  await admin.from("leave_applications").delete().eq("employee_id", EMP)
    .gte("start_date", `${YEAR}-01-01`).lte("start_date", `${YEAR}-12-31`);
  await admin.from("leave_credits").delete().eq("year", YEAR);
}

async function balance(code: string) {
  const { data, error } = await admin.from("leave_credit_balances")
    .select("total_credits, used_credits, balance")
    .eq("employee_id", EMP).eq("leave_type_id", typeId[code]).eq("year", YEAR)
    .single();
  assert.equal(error, null);
  return {
    total: Number(data!.total_credits),
    used: Number(data!.used_credits),
    balance: Number(data!.balance),
  };
}

async function balanceIn(code: string, year: number): Promise<number> {
  const { data, error } = await admin.from("leave_credit_balances").select("balance")
    .eq("employee_id", EMP).eq("leave_type_id", typeId[code]).eq("year", year).single();
  assert.equal(error, null);
  return Number(data!.balance);
}

async function fileLeave(code: string, date: string, days: number, status: string) {
  const { error } = await admin.from("leave_applications").insert({
    employee_id: EMP,
    leave_type_id: typeId[code],
    start_date: date,
    end_date: date,
    days_applied: days,
    days_with_pay: days,
    leave_dates: [date],
    status,
  });
  assert.equal(error, null);
}

test.before(async () => {
  const { data, error } = await admin.from("leave_types").select("id, code");
  assert.equal(error, null);
  for (const t of data ?? []) typeId[t.code] = t.id;
  await cleanup();
  const { error: lcErr } = await admin.from("leave_credits").insert([
    { employee_id: EMP, leave_type_id: typeId.VL, year: YEAR, total_credits: 20 },
    { employee_id: EMP, leave_type_id: typeId.FL, year: YEAR, total_credits: 5 },
    { employee_id: EMP, leave_type_id: typeId.SL, year: YEAR, total_credits: 10 },
  ]);
  assert.equal(lcErr, null);
});

test.after(cleanup);

test("approved Forced Leave lowers both the FL row and the VL balance", async () => {
  await fileLeave("FL", `${YEAR}-03-02`, 3, "approved");

  assert.deepEqual(await balance("FL"), { total: 5, used: 3, balance: 2 });
  assert.deepEqual(await balance("VL"), { total: 20, used: 3, balance: 17 });
  assert.deepEqual(await balance("SL"), { total: 10, used: 0, balance: 10 });
});

test("VL counts its own leaves plus FL, FL counts VL; pending and cancelled count nowhere", async () => {
  await fileLeave("VL", `${YEAR}-04-06`, 2, "approved");
  await fileLeave("FL", `${YEAR}-05-04`, 1, "pending");
  await fileLeave("FL", `${YEAR}-06-01`, 1, "cancelled");

  assert.deepEqual(await balance("VL"), { total: 20, used: 5, balance: 15 });
  // 3 FL + 2 VL: the 5 forced-leave days are complete.
  assert.deepEqual(await balance("FL"), { total: 5, used: 5, balance: 0 });
});

test("VL beyond the forced-leave days never pushes FL below zero", async () => {
  await fileLeave("VL", `${YEAR}-04-07`, 4, "approved");
  assert.deepEqual(await balance("VL"), { total: 20, used: 9, balance: 11 });
  assert.deepEqual(await balance("FL"), { total: 5, used: 5, balance: 0 });
});

test("VL counts partly toward FL, pending VL and monetization do not", async () => {
  const y = YEAR + 4;
  const clear = async () => {
    await admin.from("leave_applications").delete().eq("employee_id", EMP)
      .gte("start_date", `${y}-01-01`).lte("start_date", `${y}-12-31`);
    await admin.from("leave_credits").delete().eq("employee_id", EMP).eq("year", y);
  };
  await clear();
  try {
    const { error } = await admin.from("leave_credits").insert([
      { employee_id: EMP, leave_type_id: typeId.VL, year: y, total_credits: 40 },
      { employee_id: EMP, leave_type_id: typeId.FL, year: y, total_credits: 5 },
    ]);
    assert.equal(error, null);
    const { error: monErr } = await admin.from("leave_applications").insert({
      employee_id: EMP, leave_type_id: typeId.VL, start_date: `${y}-02-01`, end_date: `${y}-02-01`,
      days_applied: 10, days_with_pay: 10, leave_dates: [], status: "approved",
      monetization_type: "regular",
    });
    assert.equal(monErr, null);
    await fileLeave("VL", `${y}-03-01`, 2, "pending");
    assert.equal(await balanceIn("FL", y), 5);
    assert.equal(await balanceIn("VL", y), 30);

    await fileLeave("VL", `${y}-03-02`, 1.5, "approved");
    assert.equal(await balanceIn("FL", y), 3.5);
    assert.equal(await balanceIn("VL", y), 28.5);
  } finally {
    await clear();
  }
});

test("Wellness Leave exists: 5 days a year, not cumulative, not convertible", async () => {
  const { data, error } = await admin.from("leave_types")
    .select("name, max_credits, annual_credits, is_cumulative, is_convertible")
    .eq("code", "WL").single();
  assert.equal(error, null);
  assert.equal(data!.name, "Wellness Leave");
  assert.equal(Number(data!.max_credits), 5);
  assert.equal(data!.annual_credits, null);
  assert.equal(data!.is_cumulative, false);
  assert.equal(data!.is_convertible, false);
});

test("provision_year seeds 5 days of Wellness Leave for the year", async () => {
  const { error } = await admin.rpc("provision_year", { p_year: YEAR });
  assert.equal(error, null);
  assert.equal((await balance("WL")).total, 5);
});

test("Special Leave Benefits for Women is per case: never seeded, usable once HR grants days", async () => {
  const { data: type, error } = await admin.from("leave_types")
    .select("name, max_credits, annual_credits, is_cumulative, is_convertible, applicable_to")
    .eq("code", "SLBW").single();
  assert.equal(error, null);
  assert.deepEqual(type, {
    name: "Special Leave Benefits for Women",
    max_credits: null,
    annual_credits: null,
    is_cumulative: false,
    is_convertible: false,
    applicable_to: "female",
  });

  // Provision here too, so this holds when the test runs on its own.
  const { error: provErr } = await admin.rpc("provision_year", { p_year: YEAR });
  assert.equal(provErr, null);
  const { data: seeded, error: seedErr } = await admin.from("leave_credit_accruals")
    .select("id").eq("leave_type_id", typeId.SLBW).eq("year", YEAR);
  assert.equal(seedErr, null);
  assert.equal(seeded!.length, 0);

  // What adjustLeaveCredit writes: an adjustment row, then the summed total.
  const { error: ledgerErr } = await admin.from("leave_credit_accruals").insert({
    employee_id: EMP, leave_type_id: typeId.SLBW, year: YEAR,
    amount: 30, source: "adjustment", notes: "per-case grant",
  });
  assert.equal(ledgerErr, null);
  const { error: totalErr } = await admin.from("leave_credits").upsert(
    { employee_id: EMP, leave_type_id: typeId.SLBW, year: YEAR, total_credits: 30 },
    { onConflict: "employee_id,leave_type_id,year" },
  );
  assert.equal(totalErr, null);

  const vlBefore = await balance("VL");
  await fileLeave("SLBW", `${YEAR}-08-02`, 10, "approved");
  assert.deepEqual(await balance("SLBW"), { total: 30, used: 10, balance: 20 });
  assert.deepEqual(await balance("VL"), vlBefore);
});

test("an SLBW leave running into the next year is charged whole to its start year", async () => {
  // Runs after the per-case test above, which leaves 20 days of SLBW.
  const before = await balance("SLBW");
  const dates = [`${YEAR}-12-28`, `${YEAR}-12-29`, `${YEAR + 1}-01-03`, `${YEAR + 1}-01-04`];
  const { error } = await admin.from("leave_applications").insert({
    employee_id: EMP,
    leave_type_id: typeId.SLBW,
    start_date: dates[0],
    end_date: dates[dates.length - 1],
    days_applied: dates.length,
    days_with_pay: dates.length,
    leave_dates: dates,
    status: "approved",
  });
  assert.equal(error, null);
  assert.deepEqual(await balance("SLBW"), {
    total: before.total,
    used: before.used + 4,
    balance: before.balance - 4,
  });

  // Nothing lands on the next year's SLBW.
  const { data: next, error: nextErr } = await admin.rpc("projected_leave_balances", {
    p_employee_id: EMP,
    p_year: YEAR + 1,
  });
  assert.equal(nextErr, null);
  const slbw = (next as { leave_type_id: string; used_credits: number }[])
    .find((r) => r.leave_type_id === typeId.SLBW);
  assert.equal(Number(slbw?.used_credits ?? 0), 0);
});
