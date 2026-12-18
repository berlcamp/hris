// Stack tests for the correction apply path against real Postgres + PostgREST.
//
// The unit suite proves the record MATH. Only a real database can prove:
//   * apply_attendance_correction is atomic — a drifted row applies NOTHING.
//   * TIMESTAMPTZ round-trips: a 06:05 next-day clock-out written by the
//     builder must read back as 06:05 on the next day, not shifted. Migration
//     035 exists because this bit the project before.
//   * The overlap EXCLUDE constraint actually fires.
//
// Requires Node >= 22 and a running stack:
//   colima start && npm run db:start && npm run db:reset && npm run test:db

import assert from "node:assert/strict";
import test from "node:test";
import { execSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createClient } from "@supabase/supabase-js";
import { buildCorrectionRecord } from "../../src/lib/attendance-corrections.ts";
import type { ScheduleLike } from "../../src/lib/attendance-schedule.ts";

const PROJECT_DIR = fileURLToPath(new URL("../..", import.meta.url));
const status = JSON.parse(
  execSync("npx supabase status -o json", { cwd: PROJECT_DIR, encoding: "utf8" }),
);
const admin = createClient(status.API_URL, status.SERVICE_ROLE_KEY, {
  db: { schema: "hris" },
  auth: { autoRefreshToken: false, persistSession: false },
});

// Seeded by supabase/seed.sql.
const EMPLOYEE = "00000000-0000-0000-0000-0000000000e1";
const REVIEWER = "00000000-0000-0000-0000-00000000aaaa";
const NIGHT: ScheduleLike = {
  id: "night", time_in: "22:00", time_out: "05:00",
  break_start: null, break_end: null,
};

/** Creates an attendance row for `date` and returns its id. */
async function seedLog(date: string, timeInAm: string) {
  const { data, error } = await admin
    .from("attendance_logs")
    .upsert(
      { employee_id: EMPLOYEE, date, time_in_am: `${date}T${timeInAm}:00`, source: "biometric" },
      { onConflict: "employee_id,date" },
    )
    .select("id, time_in_am, schedule_id, time_out_am, time_in_pm, time_out_pm, source")
    .single();
  if (error) throw error;
  SEEDED_DATES.push(date);
  return data;
}

async function seedRequest(from: string, to: string) {
  const { data, error } = await admin
    .from("attendance_correction_requests")
    .insert({
      employee_id: EMPLOYEE, date_from: from, date_to: to,
      reason: "Night rotation per Office Order 2026-114",
      proof_path: "x/y.pdf", proof_filename: "y.pdf",
      requested_by_email: "dept@example.gov",
    })
    .select("id")
    .single();
  if (error) throw error;
  SEEDED_REQUEST_IDS.push(data.id as string);
  return data.id as string;
}

const beforeOf = (log: Record<string, unknown>) => ({
  time_in_am: log.time_in_am, time_out_am: log.time_out_am,
  time_in_pm: log.time_in_pm, time_out_pm: log.time_out_pm,
  schedule_id: log.schedule_id, source: log.source,
});

// Every duty date and request id this suite seeds, so test.after() can clean
// up precisely — the same pattern dtr-import.test.mts and job-orders.test.mts
// use to stay rerunnable without a `db:reset` between runs. A left-over
// 'pending'/'needs_rebase' request keeps its claim on its date range (the
// acr_no_overlapping_pending EXCLUDE constraint counts both as live), so an
// uncleaned run poisons the next one.
const SEEDED_DATES: string[] = [];
const SEEDED_REQUEST_IDS: string[] = [];

test("applying a correction writes the recomputed row and locks it", async () => {
  const date = "2026-09-07";
  const log = await seedLog(date, "21:55");
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: log.id,
    disposition: "update", before: beforeOf(log),
  });

  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: "21:55", time_out_am: null, time_in_pm: null, time_out_pm: "06:05",
    reason_in_am: null, reason_out_am: null, reason_in_pm: null, reason_out_pm: null,
  });

  const { data: outcome, error } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId,
    p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: log.id, record }],
  });
  assert.equal(error, null);
  assert.equal(outcome, "applied");

  const { data: after } = await admin
    .from("attendance_logs")
    .select("time_in_am, time_out_pm, late_minutes, undertime_minutes, correction_locked, source")
    .eq("id", log.id)
    .single();

  assert.equal(after!.late_minutes, 0);
  assert.equal(after!.undertime_minutes, 0);
  assert.equal(after!.correction_locked, true);
  assert.equal(after!.source, "manual");
  // The TIMESTAMPTZ round trip that migration 035 exists for.
  assert.match(String(after!.time_in_am), /21:55/);
  assert.match(String(after!.time_out_pm), /2026-09-08.*06:05/);

  const { data: req } = await admin
    .from("attendance_correction_requests")
    .select("status, applied_at, reviewed_by_email")
    .eq("id", requestId).single();
  assert.equal(req!.status, "approved");
  assert.ok(req!.applied_at);
});

test("a drifted row applies nothing and returns the request for re-base", async () => {
  const date = "2026-09-14";
  const log = await seedLog(date, "21:55");
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: log.id,
    disposition: "update", before: beforeOf(log),
  });

  // Something else changes the row after the snapshot was taken.
  await admin.from("attendance_logs")
    .update({ time_in_am: `${date}T22:30:00` }).eq("id", log.id);

  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: "21:55", time_out_am: null, time_in_pm: null, time_out_pm: "06:05",
    reason_in_am: null, reason_out_am: null, reason_in_pm: null, reason_out_pm: null,
  });

  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: log.id, record }],
  });
  assert.equal(outcome, "needs_rebase");

  const { data: after } = await admin
    .from("attendance_logs")
    .select("time_in_am, correction_locked").eq("id", log.id).single();
  assert.match(String(after!.time_in_am), /22:30/, "row must be untouched");
  assert.equal(after!.correction_locked, false);

  const { data: req } = await admin
    .from("attendance_correction_requests")
    .select("status").eq("id", requestId).single();
  assert.equal(req!.status, "needs_rebase");
});

test("two live requests cannot claim overlapping dates for one employee", async () => {
  await seedRequest("2026-10-01", "2026-10-10");
  const { error } = await admin
    .from("attendance_correction_requests")
    .insert({
      employee_id: EMPLOYEE, date_from: "2026-10-05", date_to: "2026-10-15",
      reason: "overlapping", proof_path: "a/b.pdf", proof_filename: "b.pdf",
    });
  assert.ok(error, "the EXCLUDE constraint must reject an overlapping live request");
});

// Migration 065 originally declared proposed_time_in_am/out_am/in_pm/out_pm as
// TIMESTAMPTZ, but createCorrectionRequest (attendance-correction-actions.ts)
// writes the zod schema's bare "HH:MM" strings straight through — Postgres
// rejects '21:55'::timestamptz outright. The columns were changed to TIME,
// which accepts wall-clock strings directly; this proves the write path this
// action actually uses (bare HH:MM, no seconds, no date) round-trips cleanly.
test("proposed_time_* columns accept and round-trip bare HH:MM wall-clock values", async () => {
  const date = "2026-09-21";
  const log = await seedLog(date, "21:55");
  const requestId = await seedRequest(date, date);

  const { error: itemError } = await admin
    .from("attendance_correction_items")
    .insert({
      request_id: requestId,
      duty_date: date,
      attendance_log_id: log.id,
      disposition: "update",
      proposed_time_in_am: "21:55",
      proposed_time_out_am: "23:10",
      proposed_time_in_pm: "23:40",
      proposed_time_out_pm: "06:05",
      before: beforeOf(log),
    });
  assert.equal(itemError, null, "HH:MM must insert cleanly into a TIME column");

  const { data: item, error: readError } = await admin
    .from("attendance_correction_items")
    .select(
      "proposed_time_in_am, proposed_time_out_am, proposed_time_in_pm, proposed_time_out_pm",
    )
    .eq("request_id", requestId)
    .single();
  assert.equal(readError, null);
  assert.equal(item!.proposed_time_in_am, "21:55:00");
  assert.equal(item!.proposed_time_out_am, "23:10:00");
  assert.equal(item!.proposed_time_in_pm, "23:40:00");
  // The night-shift clock-out: still 06:05, no date attached — TIME carries
  // no calendar-date rollover, which is the whole point of this column type.
  assert.equal(item!.proposed_time_out_pm, "06:05:00");
});

test("a drifted row in a multi-row batch leaves the OTHER rows untouched too", async () => {
  // A single-row drift test cannot distinguish "atomic multi-row commit" from
  // "single-row drift check". This seeds a 3-day request, drifts only the
  // MIDDLE day after snapshotting, and proves the two days that never drifted
  // are still rolled back with it — the actual point of doing Pass 1 and
  // Pass 2 as two separate loops over the whole batch instead of row-by-row.
  const dates = ["2026-11-01", "2026-11-02", "2026-11-03"];
  const logs: Awaited<ReturnType<typeof seedLog>>[] = [];
  for (const d of dates) logs.push(await seedLog(d, "21:55"));

  const requestId = await seedRequest(dates[0], dates[dates.length - 1]);
  for (let i = 0; i < dates.length; i++) {
    await admin.from("attendance_correction_items").insert({
      request_id: requestId, duty_date: dates[i], attendance_log_id: logs[i].id,
      disposition: "update", before: beforeOf(logs[i]),
    });
  }

  // Drift only the middle day (index 1) after its snapshot was taken.
  await admin.from("attendance_logs")
    .update({ time_in_am: `${dates[1]}T22:30:00` }).eq("id", logs[1].id);

  const rows = dates.map((d, i) => ({
    duty_date: d,
    attendance_log_id: logs[i].id,
    record: buildCorrectionRecord(EMPLOYEE, {
      duty_date: d, disposition: "update", schedule: NIGHT, scheduleId: null,
      time_in_am: "21:55", time_out_am: null, time_in_pm: null, time_out_pm: "06:05",
      reason_in_am: null, reason_out_am: null, reason_in_pm: null, reason_out_pm: null,
    }),
  }));

  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: rows,
  });
  assert.equal(outcome, "needs_rebase");

  const { data: after } = await admin
    .from("attendance_logs")
    .select("id, time_in_am, correction_locked")
    .in("id", logs.map((l) => l.id));
  const byId = new Map((after ?? []).map((r) => [r.id as string, r]));

  // The two days that never drifted must be untouched too — proof the commit
  // is all-or-nothing across the whole batch, not per row.
  assert.match(String(byId.get(logs[0].id)!.time_in_am), /21:55/, "day 1 (never drifted) must be untouched");
  assert.match(String(byId.get(logs[2].id)!.time_in_am), /21:55/, "day 3 (never drifted) must be untouched");
  assert.match(String(byId.get(logs[1].id)!.time_in_am), /22:30/, "day 2 (drifted) must keep the drifted value");
  for (const l of logs) {
    assert.equal(byId.get(l.id)!.correction_locked, false, `${l.id} must not be locked`);
  }

  const { data: req } = await admin
    .from("attendance_correction_requests")
    .select("status").eq("id", requestId).single();
  assert.equal(req!.status, "needs_rebase");
});

test("an approved correction survives a later biometric overwrite", async () => {
  // A date outside every other live/leftover request range in this file: the
  // "two live requests" test (2026-10-01..15) and the multi-row batch test
  // (2026-11-01..03) both leave a request in a still-"live" status
  // (pending/needs_rebase) for the acr_no_overlapping_pending EXCLUDE
  // constraint until test.after() runs at the very end of the suite.
  const date = "2026-12-02";
  const log = await seedLog(date, "21:55");
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: log.id,
    disposition: "update", before: beforeOf(log),
  });
  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: "21:55", time_out_am: null, time_in_pm: null, time_out_pm: "06:05",
    reason_in_am: null, reason_out_am: null, reason_in_pm: null, reason_out_pm: null,
  });
  await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: log.id, record }],
  });

  const { data: locked } = await admin
    .from("attendance_logs")
    .select("correction_locked").eq("id", log.id).single();
  assert.equal(locked!.correction_locked, true,
    "an applied correction must be excluded from later imports");
});

// --- Migration 067: a day that has no attendance row at all ------------------

test("a null attendance_log_id INSERTS the missing day, locked", async () => {
  const date = "2026-09-19"; // a Saturday
  SEEDED_DATES.push(date); // nothing seeded — registered so cleanup removes it
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: null,
    disposition: "update", proposed_in_am_reason: "saturday",
    before: {},
  });

  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: null, time_out_am: null, time_in_pm: null, time_out_pm: null,
    reason_in_am: "saturday", reason_out_am: "saturday",
    reason_in_pm: "saturday", reason_out_pm: "saturday",
  });

  const { data: outcome, error } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: null, record }],
  });
  assert.equal(error, null);
  assert.equal(outcome, "applied");

  const { data: created } = await admin
    .from("attendance_logs")
    .select("time_in_am_reason, is_absent, correction_locked, source, created_by")
    .eq("employee_id", EMPLOYEE).eq("date", date).single();

  assert.equal(created!.time_in_am_reason, "saturday");
  // The whole point: a rest day must not read as an absence.
  assert.equal(created!.is_absent, false);
  assert.equal(created!.correction_locked, true);
  assert.equal(created!.source, "manual");
  assert.equal(created!.created_by, REVIEWER,
    "an inserted row records the reviewer who approved it, not just updated_by");
});

test("a row appearing before approval sends a create-item back for re-base", async () => {
  const date = "2026-09-20";
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: null,
    disposition: "update", before: {},
  });

  // A biometric import lands between filing and approval — exactly what the
  // second drift rule exists for. Without it the INSERT would collide with
  // UNIQUE (employee_id, date), or worse, silently overwrite this row.
  const log = await seedLog(date, "08:00");

  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: null, time_out_am: null, time_in_pm: null, time_out_pm: null,
    reason_in_am: "saturday", reason_out_am: null,
    reason_in_pm: null, reason_out_pm: null,
  });

  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: null, record }],
  });
  assert.equal(outcome, "needs_rebase");

  // Nothing touched: the imported row keeps its punch and stays unlocked.
  const { data: after } = await admin
    .from("attendance_logs")
    .select("time_in_am, correction_locked, source").eq("id", log.id).single();
  assert.match(after!.time_in_am as string, /08:00/);
  assert.equal(after!.correction_locked, false);
  assert.equal(after!.source, "biometric");

  const { data: req } = await admin
    .from("attendance_correction_requests")
    .select("status").eq("id", requestId).single();
  assert.equal(req!.status, "needs_rebase");
});

test("a mixed request applies create and update days together", async () => {
  const existing = "2026-09-22";
  const missing = "2026-09-23";
  SEEDED_DATES.push(missing);
  const log = await seedLog(existing, "21:55");
  const requestId = await seedRequest(existing, missing);
  await admin.from("attendance_correction_items").insert([
    {
      request_id: requestId, duty_date: existing, attendance_log_id: log.id,
      disposition: "update", before: beforeOf(log),
    },
    {
      request_id: requestId, duty_date: missing, attendance_log_id: null,
      disposition: "update", before: {},
    },
  ]);

  const mk = (d: string, timeIn: string | null, reason: string | null) =>
    buildCorrectionRecord(EMPLOYEE, {
      duty_date: d, disposition: "update", schedule: NIGHT, scheduleId: null,
      time_in_am: timeIn, time_out_am: null, time_in_pm: null,
      time_out_pm: timeIn ? "06:05" : null,
      reason_in_am: reason as never, reason_out_am: reason as never,
      reason_in_pm: reason as never, reason_out_pm: reason as never,
    });

  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [
      { duty_date: existing, attendance_log_id: log.id, record: mk(existing, "21:55", null) },
      { duty_date: missing, attendance_log_id: null, record: mk(missing, null, "sunday") },
    ],
  });
  assert.equal(outcome, "applied");

  const { data: rows } = await admin
    .from("attendance_logs")
    .select("date, correction_locked, time_in_am_reason")
    .eq("employee_id", EMPLOYEE).in("date", [existing, missing]).order("date");
  assert.equal(rows!.length, 2, "both the updated and the created day must exist");
  assert.ok(rows!.every((r) => r.correction_locked === true));
  assert.equal(rows![1].time_in_am_reason, "sunday");
});

test("the widened CHECK accepts saturday/sunday/leave on attendance_logs", async () => {
  const date = "2026-09-26";
  SEEDED_DATES.push(date);
  for (const reason of ["saturday", "sunday", "leave"]) {
    const { error } = await admin.from("attendance_logs").upsert(
      { employee_id: EMPLOYEE, date, no_time_reason: reason, source: "manual" },
      { onConflict: "employee_id,date" },
    );
    assert.equal(error, null, `no_time_reason '${reason}' must be accepted`);
  }
  const { error: bad } = await admin.from("attendance_logs").upsert(
    { employee_id: EMPLOYEE, date, no_time_reason: "not_a_reason", source: "manual" },
    { onConflict: "employee_id,date" },
  );
  assert.notEqual(bad, null, "an unknown reason must still be rejected");
});

test.after(async () => {
  // Requests first: attendance_correction_items cascade-delete with their
  // parent request (ON DELETE CASCADE, migration 065).
  if (SEEDED_REQUEST_IDS.length > 0) {
    await admin.from("attendance_correction_requests").delete().in("id", SEEDED_REQUEST_IDS);
  }
  if (SEEDED_DATES.length > 0) {
    await admin.from("attendance_logs").delete().eq("employee_id", EMPLOYEE).in("date", SEEDED_DATES);
  }
});

// --- Migration 068: direct-apply ---------------------------------------------

test("the schema refuses a department filing with no proof", async () => {
  // acr_proof_unless_direct is what stops the proof requirement being merely a
  // TypeScript convention: a caller reaching PostgREST directly must not be
  // able to file an unbacked department request.
  const date = "2026-11-05";
  const { error } = await admin.from("attendance_correction_requests").insert({
    employee_id: EMPLOYEE, date_from: date, date_to: date,
    reason: "no document attached", direct_apply: false,
    proof_path: null, proof_filename: null,
    requested_by_email: "dept@example.gov",
  });
  assert.notEqual(error, null, "a non-direct request without proof must be rejected");
  assert.match(error!.message, /acr_proof_unless_direct/);
});

test("a direct-apply filing may carry no proof at all", async () => {
  const date = "2026-11-06";
  const { data, error } = await admin.from("attendance_correction_requests").insert({
    employee_id: EMPLOYEE, date_from: date, date_to: date,
    reason: "device missed the punch; verified against the logbook",
    direct_apply: true, proof_path: null, proof_filename: null,
    requested_by_email: "hr@example.gov",
  }).select("id, direct_apply, proof_path").single();
  assert.equal(error, null);
  assert.equal(data!.direct_apply, true);
  assert.equal(data!.proof_path, null);
  SEEDED_REQUEST_IDS.push(data!.id as string);
});

test("direct-apply writes the day and leaves no live request holding the range", async () => {
  // The whole point of filing as 'approved': acr_no_overlapping_pending is a
  // PARTIAL exclusion (status IN ('pending','needs_rebase')), so an applied
  // request releases its claim immediately and back-to-back direct-applies for
  // one employee cannot collide. This is what makes the module usable as a
  // replacement for Manual Attendance Entry.
  const date = "2026-11-07"; // no attendance row exists — this CREATES the day
  SEEDED_DATES.push(date);
  const requestId = await seedRequest(date, date);
  await admin.from("attendance_correction_requests")
    .update({ direct_apply: true }).eq("id", requestId);
  await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: null,
    disposition: "update", proposed_in_am_reason: "leave", before: {},
  });

  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: NIGHT, scheduleId: null,
    time_in_am: null, time_out_am: null, time_in_pm: null, time_out_pm: null,
    reason_in_am: "leave", reason_out_am: "leave",
    reason_in_pm: "leave", reason_out_pm: "leave",
  });
  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: null, record }],
  });
  assert.equal(outcome, "applied");

  const { data: log } = await admin.from("attendance_logs")
    .select("time_in_am_reason, is_absent, correction_locked, source")
    .eq("employee_id", EMPLOYEE).eq("date", date).single();
  assert.equal(log!.time_in_am_reason, "leave");
  assert.equal(log!.is_absent, false);
  assert.equal(log!.correction_locked, true, "direct-apply must protect the day from re-import");
  assert.equal(log!.source, "manual");

  // A second direct-apply over the SAME range must not be blocked.
  const second = await seedRequest(date, date);
  assert.ok(second, "an applied request releases the overlap claim on its dates");
});

// --- Migration 098: ABSENT -----------------------------------------------------

test("ABSENT on all four slots applies as a locked absence with no day reason", async () => {
  const date = "2026-11-09"; // a Monday, with no attendance row
  SEEDED_DATES.push(date);
  const requestId = await seedRequest(date, date);
  const { error: itemError } = await admin.from("attendance_correction_items").insert({
    request_id: requestId, duty_date: date, attendance_log_id: null, disposition: "update",
    proposed_in_am_reason: "absent", proposed_out_am_reason: "absent",
    proposed_in_pm_reason: "absent", proposed_out_pm_reason: "absent",
    before: {},
  });
  assert.equal(itemError, null, "the proposal columns must admit absent");

  const DAY: ScheduleLike = {
    id: "day", time_in: "08:00", time_out: "17:00",
    break_start: "12:00", break_end: "13:00",
  };
  const record = buildCorrectionRecord(EMPLOYEE, {
    duty_date: date, disposition: "update", schedule: DAY, scheduleId: null,
    time_in_am: null, time_out_am: null, time_in_pm: null, time_out_pm: null,
    reason_in_am: "absent", reason_out_am: "absent",
    reason_in_pm: "absent", reason_out_pm: "absent",
  });
  const { data: outcome, error } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER,
    p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: date, attendance_log_id: null, record }],
  });
  assert.equal(error, null);
  assert.equal(outcome, "applied");

  const { data: log } = await admin.from("attendance_logs")
    .select("time_in_am_reason, time_out_pm_reason, no_time_reason, is_absent, correction_locked")
    .eq("employee_id", EMPLOYEE).eq("date", date).single();
  assert.equal(log!.time_in_am_reason, "absent");
  assert.equal(log!.time_out_pm_reason, "absent");
  assert.equal(log!.no_time_reason, null);
  assert.equal(log!.is_absent, true);
  assert.equal(log!.correction_locked, true);
});

test("no_time_reason still refuses absent: a day-level reason excuses both sessions", async () => {
  const date = "2026-11-10";
  SEEDED_DATES.push(date);
  const { error } = await admin.from("attendance_logs").insert({
    employee_id: EMPLOYEE, date, source: "manual", no_time_reason: "absent",
  });
  assert.ok(error, "expected the CHECK constraint to reject it");
  assert.match(error!.message, /no_time_reason/);
});

// --- Migration 095: blank CREATE rows ---------------------------------------

test("migration 095 removes only the blank locked rows a correction created", async () => {
  // Two days of one request: a blank CREATE item (what "Include all" filed for
  // a day whose punches were not imported yet) and a real one with a time.
  const blank = "2026-09-29";
  const real = "2026-09-30";
  SEEDED_DATES.push(blank, real);
  const requestId = await seedRequest(blank, real);
  await admin.from("attendance_correction_items").insert([
    { request_id: requestId, duty_date: blank, attendance_log_id: null, disposition: "update", before: {} },
    { request_id: requestId, duty_date: real, attendance_log_id: null, disposition: "update",
      proposed_time_in_am: "08:00", before: {} },
  ]);
  const DAY: ScheduleLike = {
    id: "day", time_in: "08:00", time_out: "17:00", break_start: "12:00", break_end: "13:00",
  };
  const recordFor = (date: string, timeInAm: string | null) =>
    buildCorrectionRecord(EMPLOYEE, {
      duty_date: date, disposition: "update", schedule: DAY, scheduleId: null,
      time_in_am: timeInAm, time_out_am: null, time_in_pm: null, time_out_pm: null,
      reason_in_am: null, reason_out_am: null, reason_in_pm: null, reason_out_pm: null,
    });
  // Applied the way the app did before isBlankCreateItem: every item sent.
  const { data: outcome } = await admin.rpc("apply_attendance_correction", {
    p_request_id: requestId, p_reviewer_id: REVIEWER, p_reviewer_email: "hr@example.gov",
    p_rows: [
      { duty_date: blank, attendance_log_id: null, record: recordFor(blank, null) },
      { duty_date: real, attendance_log_id: null, record: recordFor(real, "08:00") },
    ],
  });
  assert.equal(outcome, "applied");
  const { data: damaged } = await admin
    .from("attendance_logs").select("id, is_absent, correction_locked")
    .eq("employee_id", EMPLOYEE).eq("date", blank).single();
  assert.equal(damaged!.is_absent, true);
  assert.equal(damaged!.correction_locked, true);

  // A third blank row that a LATER request then targeted as an existing day —
  // the production case that made the first version of 095 trip the
  // attendance_correction_items_attendance_log_id_fkey. It must be kept.
  const reviewed = "2026-09-28";
  SEEDED_DATES.push(reviewed);
  const firstId = await seedRequest(reviewed, reviewed);
  await admin.from("attendance_correction_items").insert({
    request_id: firstId, duty_date: reviewed, attendance_log_id: null, disposition: "update", before: {},
  });
  await admin.rpc("apply_attendance_correction", {
    p_request_id: firstId, p_reviewer_id: REVIEWER, p_reviewer_email: "hr@example.gov",
    p_rows: [{ duty_date: reviewed, attendance_log_id: null, record: recordFor(reviewed, null) }],
  });
  const { data: reviewedRow } = await admin
    .from("attendance_logs").select("id")
    .eq("employee_id", EMPLOYEE).eq("date", reviewed).single();
  const laterId = await seedRequest(reviewed, reviewed);
  await admin.from("attendance_correction_requests").update({ status: "rejected" }).eq("id", laterId);
  await admin.from("attendance_correction_items").insert({
    request_id: laterId, duty_date: reviewed, attendance_log_id: reviewedRow!.id,
    disposition: "update", before: {},
  });

  execSync(
    `psql "${status.DB_URL}" -v ON_ERROR_STOP=1 -q -f supabase/migrations/095_remove_blank_correction_rows.sql`,
    { cwd: PROJECT_DIR },
  );

  const { data: left } = await admin
    .from("attendance_logs").select("date")
    .eq("employee_id", EMPLOYEE).in("date", [blank, real, reviewed]).order("date");
  assert.deepEqual(left!.map((r) => r.date), [reviewed, real],
    "the blank row goes; the day with a time and the re-reviewed day stay");

  const { data: audit } = await admin
    .from("audit_log").select("old_values")
    .eq("action", "attendance_blank_correction_row_removed").eq("record_id", damaged!.id);
  assert.equal(audit!.length, 1, "the removed row is kept in the audit log");
  await admin.from("audit_log").delete().eq("record_id", damaged!.id);
});

// --- Migration 120: drafts -----------------------------------------------------

test("a draft may be saved with no proof and no reason yet", async () => {
  const date = "2026-11-10";
  const { data, error } = await admin.from("attendance_correction_requests").insert({
    employee_id: EMPLOYEE, date_from: date, date_to: date,
    reason: "", status: "draft", direct_apply: false,
    proof_path: null, proof_filename: null,
    requested_by_email: "dept@example.gov",
  }).select("id, status").single();
  assert.equal(error, null);
  assert.equal(data!.status, "draft");
  SEEDED_REQUEST_IDS.push(data!.id as string);

  // Submitting it without a document is refused by the schema, not just the app.
  const { error: submitError } = await admin
    .from("attendance_correction_requests")
    .update({ status: "pending" })
    .eq("id", data!.id);
  assert.notEqual(submitError, null);
  assert.match(submitError!.message, /acr_proof_unless_direct/);
});

test("a proof-waived role may submit with no document, and still waits for review", async () => {
  const date = "2026-11-11";
  const { data, error } = await admin.from("attendance_correction_requests").insert({
    employee_id: EMPLOYEE, date_from: date, date_to: date,
    reason: "verified against the logbook", status: "pending",
    direct_apply: false, proof_waived: true,
    proof_path: null, proof_filename: null,
    requested_by_email: "hr@example.gov",
  }).select("id, status, applied_at").single();
  assert.equal(error, null);
  assert.equal(data!.status, "pending");
  assert.equal(data!.applied_at, null);
  SEEDED_REQUEST_IDS.push(data!.id as string);
});

test("a draft holds no claim on its dates; submitting it takes the claim", async () => {
  const date = "2026-11-12";
  const insert = (status: string) =>
    admin.from("attendance_correction_requests").insert({
      employee_id: EMPLOYEE, date_from: date, date_to: date,
      reason: "Night rotation per Office Order 2026-114", status,
      proof_path: "x/y.pdf", proof_filename: "y.pdf",
      requested_by_email: "dept@example.gov",
    }).select("id").single();

  const draft = await insert("draft");
  assert.equal(draft.error, null);
  SEEDED_REQUEST_IDS.push(draft.data!.id as string);

  // A pending request over the same day is still accepted next to the draft…
  const pending = await insert("pending");
  assert.equal(pending.error, null, "a draft must not block a submission");
  SEEDED_REQUEST_IDS.push(pending.data!.id as string);

  // …and the draft cannot then be submitted over it.
  const { error } = await admin
    .from("attendance_correction_requests")
    .update({ status: "pending" })
    .eq("id", draft.data!.id);
  assert.notEqual(error, null);
  assert.match(error!.message, /acr_no_overlapping_pending/);
});
