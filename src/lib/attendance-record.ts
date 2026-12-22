// Builds a hris.attendance_logs row from HH:MM punch fields and a schedule.
//
// Extracted from attendance-actions.ts so non-server code can use it: a
// "use server" module may only export async functions, which put this out of
// reach of both the correction apply path and unit tests. Behaviour is
// unchanged — attendance-actions.ts now re-exports from here.

import {
  ABSENT_REASON,
  UNDERTIME_CAP_MINUTES,
  dayLateUndertime,
  excusesSlot,
  slotReasonOpts,
  timeOnNextDayForNightShift,
  type ScheduleLike,
} from "./attendance-schedule.ts";

export interface AttendanceTimeFields {
  time_in_am: string | null;
  time_out_am: string | null;
  time_in_pm: string | null;
  time_out_pm: string | null;
  schedule_id?: string | null;
  remarks?: string | null;
  no_time_reason?: string | null;
  reason_in_am?: string | null;
  reason_out_am?: string | null;
  reason_in_pm?: string | null;
  reason_out_pm?: string | null;
}

// The day-level reason a punchless day states about itself.
//
// The correction form has no day-level reason field — a whole-day LEAVE is
// entered as `leave` on each of the four slots — so without this the row went
// to the database with `no_time_reason = null` and only four slot reasons. The
// DTR's full-holiday branch (dtr-builder.ts) keys off `no_time_reason` to know
// somebody made a statement about THIS employee's day, so a day corrected to
// LEAVE that happened to fall on a declared holiday printed HOLIDAY and threw
// the slot reasons away. Same for TRAVEL, OB, FIELD WORK and the rest; `off`
// escaped it only because clear_as_off sets no_time_reason explicitly.
//
// Only a day with NO punches states itself through a reason. Once the employee
// has punched, the times are the substance of the row and a slot reason
// explains one missing punch, not the whole day.
//
// First non-null wins, which is exactly the rule the correction form's own
// preview shows the requester. The two used to be independent re-derivations of
// the same idea; this is the one copy.
//
// ABSENT never becomes the day's reason, and a day with any ABSENT slot has none:
// a day-level reason excuses both sessions, which would erase the very absence
// the slot states.
export function dayReasonFor(fields: AttendanceTimeFields): string | null {
  if (
    fields.time_in_am ||
    fields.time_out_am ||
    fields.time_in_pm ||
    fields.time_out_pm
  ) {
    return null;
  }
  const slots = [
    fields.reason_in_am,
    fields.reason_out_am,
    fields.reason_in_pm,
    fields.reason_out_pm,
  ];
  if (slots.includes(ABSENT_REASON)) return null;
  return slots.find((r) => r != null) ?? null;
}

function toTimestamp(date: string, time: string | null): string | null {
  if (!time) return null;
  return `${date}T${time}:00`;
}

function addDaysIso(dateStr: string, delta: number): string {
  const d = new Date(dateStr + "T00:00:00");
  d.setDate(d.getDate() + delta);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export interface DayScoringOpts {
  /** Whether the employee's schedule makes this a rest day (resolveDaySchedule).
   *  Omitted: Saturday/Sunday. */
  restDay?: boolean;
  /** A holiday that covers the session (holidayExcusedSessions). */
  excuseAm?: boolean;
  excusePm?: boolean;
}

export function computeAttendanceFlags(
  entry: {
    time_in_am: string | null;
    time_out_am: string | null;
    time_in_pm: string | null;
    time_out_pm: string | null;
    time_in_am_next_day?: boolean;
    time_in_pm_next_day?: boolean;
    time_out_pm_next_day?: boolean;
    // A slot's reason excuses the punch it sits on (and settles its session's
    // blank cells). Absent on the import path, where the device reports
    // punches and nothing else.
    reason_in_am?: string | null;
    reason_out_am?: string | null;
    reason_in_pm?: string | null;
    reason_out_pm?: string | null;
    /** A day-level reason (OFF / holiday / a weekend) excuses both sessions. */
    no_time_reason?: string | null;
  },
  dutyDate: string,
  sched: ScheduleLike,
  opts: DayScoringOpts = {},
) {
  const hasAnyLog =
    entry.time_in_am || entry.time_out_am || entry.time_in_pm || entry.time_out_pm;
  const dayExcused = !!entry.no_time_reason;
  const { lateMinutes, undertimeMinutes } = dayLateUndertime(
    dutyDate,
    sched,
    entry,
    {
      ...slotReasonOpts({
        in_am: entry.reason_in_am,
        out_am: entry.reason_out_am,
        in_pm: entry.reason_in_pm,
        out_pm: entry.reason_out_pm,
      }),
      excuseAm: dayExcused || !!opts.excuseAm,
      excusePm: dayExcused || !!opts.excusePm,
      restDay: opts.restDay,
    },
  );

  return {
    is_late: lateMinutes > 0,
    late_minutes: lateMinutes,
    is_undertime: undertimeMinutes > 0,
    // Capped as the DTR caps it, so the attendance list reads what the DTR prints.
    undertime_minutes: Math.min(undertimeMinutes, UNDERTIME_CAP_MINUTES),
    is_absent: !hasAnyLog,
  };
}

export function buildAttendanceRecord(
  employeeId: string,
  date: string,
  fields: AttendanceTimeFields,
  sched: ScheduleLike,
  opts: DayScoringOpts = {},
) {
  // A night-shift HH:MM rolls to the next calendar day only when it falls in
  // the early-morning portion of the shift (per the off-shift midpoint). This
  // keeps an on-time evening clock-in (22:00 for a 22:00–05:00 shift) on the
  // duty date instead of mis-dating it a day ahead.
  const dateFor = (t: string | null): string => {
    if (!t) return date;
    return timeOnNextDayForNightShift(t, sched) ? addDaysIso(date, 1) : date;
  };
  const nextDay = (t: string | null): boolean =>
    !!t && timeOnNextDayForNightShift(t, sched);

  // An explicitly passed day-level reason wins — clear_as_off says OFF about
  // the whole day and means it. Otherwise a punchless day derives one from its
  // slot reasons, so the statement reaches the DTR as a statement.
  const noTimeReason = fields.no_time_reason ?? dayReasonFor(fields);

  const flags = computeAttendanceFlags(
    {
      ...fields,
      no_time_reason: noTimeReason,
      time_in_am_next_day: nextDay(fields.time_in_am),
      time_in_pm_next_day: nextDay(fields.time_in_pm),
      time_out_pm_next_day: nextDay(fields.time_out_pm),
    },
    date,
    sched,
    opts,
  );

  // A reason is kept even when the slot also has a punched time (e.g. a HOLIDAY
  // the employee still logged in on). The DTR prints the reason for that slot
  // instead of the time, and the time stays on record.
  const reasonInAm = fields.reason_in_am ?? null;
  const reasonOutAm = fields.reason_out_am ?? null;
  const reasonInPm = fields.reason_in_pm ?? null;
  const reasonOutPm = fields.reason_out_pm ?? null;
  // ABSENT does not count: a day with no punches and nothing but ABSENT slots is
  // exactly what is_absent means.
  const hasAnyReason =
    !!noTimeReason ||
    excusesSlot(reasonInAm) ||
    excusesSlot(reasonOutAm) ||
    excusesSlot(reasonInPm) ||
    excusesSlot(reasonOutPm);

  return {
    employee_id: employeeId,
    date,
    schedule_id: fields.schedule_id ?? null,
    time_in_am: toTimestamp(dateFor(fields.time_in_am), fields.time_in_am),
    time_out_am: toTimestamp(dateFor(fields.time_out_am), fields.time_out_am),
    time_in_pm: toTimestamp(dateFor(fields.time_in_pm), fields.time_in_pm),
    time_out_pm: toTimestamp(dateFor(fields.time_out_pm), fields.time_out_pm),
    remarks: fields.remarks || null,
    no_time_reason: noTimeReason,
    time_in_am_reason: reasonInAm,
    time_out_am_reason: reasonOutAm,
    time_in_pm_reason: reasonInPm,
    time_out_pm_reason: reasonOutPm,
    source: "manual",
    // An official-duty reason excuses the missing punch: the day is on duty
    // (not absent), and the charge tied to the excused slot is dropped. The
    // dropping happens per SESSION inside computeAttendanceFlags — a reason on
    // the afternoon must not also erase an unaccounted morning, which is what
    // a blanket "reason_out_pm zeroes all undertime" override did.
    ...flags,
    ...(hasAnyReason ? { is_absent: false } : {}),
  };
}
