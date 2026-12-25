// Stack test for migration 114: projected balances for filing next year's
// leave, and the carryover re-sync after the year is provisioned.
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
// Years nothing else in the suite touches.
const PREV = 2034;
const YEAR = 2035;

const typeId: Record<string, string> = {};
const maxCredits: Record<string, number> = {};

async function cleanup() {
  for (const y of [PREV, YEAR]) {
    // provision_year() seeds every active employee, so clear whole years.
    await admin.from("leave_credit_accruals").delete().eq("year", y);
    await admin.from("leave_credits").delete().eq("year", y);
    await admin.from("leave_applications").delete().eq("employee_id", EMP)
      .gte("start_date", `${y}-01-01`).lte("start_date", `${y}-12-31`);
  }
}

/** Post a ledger row and keep leave_credits.total_credits = SUM(ledger). */
async function ledger(code: string, year: number, amount: number, source: string) {
  const { error } = await admin.from("leave_credit_accruals").insert({
    employee_id: EMP, leave_type_id: typeId[code], year, amount, source, notes: "test",
  });
  assert.equal(error, null);
  const { data } = await admin.from("leave_credit_accruals").select("amount")
    .eq("employee_id", EMP).eq("leave_type_id", typeId[code]).eq("year", year);
  const total = (data ?? []).reduce((a, r) => a + Number(r.amount), 0);
  const { error: upErr } = await admin.from("leave_credits").upsert(
    { employee_id: EMP, leave_type_id: typeId[code], year, total_credits: total },
    { onConflict: "employee_id,leave_type_id,year" },
  );
  assert.equal(upErr, null);
}

async function fileLeave(code: string, date: string, days: number, status = "approved") {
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

async function projected(): Promise<Record<string, { total: number; used: number; balance: number }>> {
  const { data, error } = await admin.rpc("projected_leave_balances", {
    p_employee_id: EMP, p_year: YEAR,
  });
  assert.equal(error, null);
  const codeOf = Object.fromEntries(Object.entries(typeId).map(([c, id]) => [id, c]));
  const out: Record<string, { total: number; used: number; balance: number }> = {};
  for (const r of data ?? []) {
    out[codeOf[r.leave_type_id]] = {
      total: Number(r.total_credits), used: Number(r.used_credits), balance: Number(r.balance),
    };
  }
  return out;
}

async function actual(code: string) {
  const { data, error } = await admin.from("leave_credit_balances")
    .select("total_credits, balance")
    .eq("employee_id", EMP).eq("leave_type_id", typeId[code]).eq("year", YEAR)
    .single();
  assert.equal(error, null);
  return { total: Number(data!.total_credits), balance: Number(data!.balance) };
}

async function sync(): Promise<number> {
  const { data, error } = await admin.rpc("sync_leave_carryover", { p_year: YEAR });
  assert.equal(error, null);
  return Number(data);
}

test.before(async () => {
  const { data, error } = await admin.from("leave_types").select("id, code, max_credits");
  assert.equal(error, null);
  for (const t of data ?? []) {
    typeId[t.code] = t.id;
    maxCredits[t.code] = Number(t.max_credits ?? 0);
  }
  await cleanup();
  // PREV: 12 VL earned, 2 taken → 10 left. SL: 8 earned.
  await ledger("VL", PREV, 12, "adjustment");
  await ledger("SL", PREV, 8, "adjustment");
  await fileLeave("VL", `${PREV}-06-01`, 2);
});

test.after(cleanup);

test("before provisioning, next year's balances are projected", async () => {
  const p = await projected();
  assert.deepEqual(p.VL, { total: 10, used: 0, balance: 10 });
  assert.deepEqual(p.SL, { total: 8, used: 0, balance: 8 });
  assert.equal(p.SPL.total, maxCredits.SPL);
  assert.equal(p.FL.total, maxCredits.FL);
});

test("approved leaves of next year lower the projection, FL lowering VL too", async () => {
  await fileLeave("FL", `${YEAR}-01-05`, 2);
  await fileLeave("VL", `${YEAR}-01-06`, 1);
  await fileLeave("VL", `${YEAR}-01-07`, 4, "pending");

  const p = await projected();
  assert.deepEqual(p.VL, { total: 10, used: 3, balance: 7 });
  // 2 FL + 1 approved VL (migration 122); the pending VL does not count.
  assert.deepEqual(p.FL, { total: maxCredits.FL, used: 3, balance: maxCredits.FL - 3 });
});

test("sync does nothing before the year is provisioned", async () => {
  assert.equal(await sync(), 0);
});

test("after provisioning, the real balance matches the projection", async () => {
  const { error } = await admin.rpc("provision_year", { p_year: YEAR });
  assert.equal(error, null);
  const p = await projected();
  assert.deepEqual(await actual("VL"), { total: 10, balance: p.VL.balance });
  assert.deepEqual(await actual("FL"), { total: maxCredits.FL, balance: p.FL.balance });
  assert.equal(await sync(), 0, "nothing to re-sync right after provisioning");
});

test("a late deduction to the prior year flows into the carryover", async () => {
  // December tardiness posted after the Jan 1 carryover.
  await ledger("VL", PREV, -1.5, "adjustment");
  assert.equal(await sync(), 1);
  assert.equal((await actual("VL")).total, 8.5);
  assert.equal(await sync(), 0, "idempotent");

  // A late-approved leave of the prior year as well.
  await fileLeave("VL", `${PREV}-12-29`, 1);
  assert.equal(await sync(), 1);
  assert.equal((await actual("VL")).total, 7.5);
});

test("a prior-year balance below zero carries as zero", async () => {
  await ledger("SL", PREV, -9, "adjustment");
  await sync();
  assert.equal((await actual("SL")).total, 0);
});

test("a key with a CSV import for the year is left alone", async () => {
  await ledger("VL", YEAR, 20, "csv_import");
  const before = (await actual("VL")).total;
  await ledger("VL", PREV, -1, "adjustment");
  assert.equal(await sync(), 0);
  assert.equal((await actual("VL")).total, before);
});
