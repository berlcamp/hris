// What saved attendance rows are charged NOW.
//
// late_minutes / undertime_minutes on attendance_logs are written once, when the
// punches are sorted. A schedule set in the calendar afterwards, or a holiday
// declared afterwards, does not rewrite them, so a screen that shows the stored
// numbers contradicts the DTR, which scores every day when it is built. Any
// screen showing a saved day's charge goes through here instead.
//
// A plain module: it authorizes nothing, and every caller checks the user first.

import type { createAdminClient } from "@/lib/supabase/admin";
import { computeAttendanceFlags } from "@/lib/attendance-record";
import { extractTime, loadOverrideSchedules, timestampOnNextDay } from "@/lib/dtr-builder";
import { getHolidayMap } from "@/lib/holiday-helpers";
import { loadScheduleContext } from "@/lib/schedule-context";
import { holidayExcusedSessions } from "@/lib/validations/holiday-schema";

export interface SavedDay {
  employee_id: string;
  date: string;
  schedule_id: string | null;
  /** As stored (TIMESTAMPTZ strings), not HH:MM: the date part says whether a
   *  night shift's punch fell on the next morning. */
  time_in_am: string | null;
  time_out_am: string | null;
  time_in_pm: string | null;
  time_out_pm: string | null;
  time_in_am_reason?: string | null;
  time_out_am_reason?: string | null;
  time_in_pm_reason?: string | null;
  time_out_pm_reason?: string | null;
  no_time_reason?: string | null;
  is_absent?: boolean | null;
}

export interface LiveCharge {
  is_late: boolean;
  late_minutes: number;
  is_undertime: boolean;
  undertime_minutes: number;
  is_absent: boolean;
}

/** One charge per row, in order. */
export async function liveCharges(
  supabase: ReturnType<typeof createAdminClient>,
  rows: readonly SavedDay[],
): Promise<LiveCharge[]> {
  if (rows.length === 0) return [];
  const dates = rows.map((r) => r.date).sort();
  const from = dates[0];
  const to = dates[dates.length - 1];
  const [resolveDay, pins, holidays] = await Promise.all([
    loadScheduleContext(supabase, rows.map((r) => r.employee_id), from, to),
    loadOverrideSchedules(supabase, [...rows]),
    getHolidayMap(supabase, from, to),
  ]);

  return rows.map((r) => {
    const pin = r.schedule_id ? (pins.get(r.schedule_id) ?? null) : null;
    const { sched, restDay } = resolveDay(r.employee_id, r.date, pin);
    const holiday = holidays.get(r.date)?.type ?? null;
    const excused = holidayExcusedSessions(holiday);
    const flags = computeAttendanceFlags(
      {
        time_in_am: extractTime(r.time_in_am),
        time_out_am: extractTime(r.time_out_am),
        time_in_pm: extractTime(r.time_in_pm),
        time_out_pm: extractTime(r.time_out_pm),
        time_in_am_next_day: timestampOnNextDay(r.time_in_am, r.date),
        time_in_pm_next_day: timestampOnNextDay(r.time_in_pm, r.date),
        time_out_pm_next_day: timestampOnNextDay(r.time_out_pm, r.date),
        reason_in_am: r.time_in_am_reason,
        reason_out_am: r.time_out_am_reason,
        reason_in_pm: r.time_in_pm_reason,
        reason_out_pm: r.time_out_pm_reason,
        no_time_reason: r.no_time_reason,
      },
      r.date,
      sched,
      { restDay, excuseAm: excused.am, excusePm: excused.pm },
    );
    const hasPunch = !!(r.time_in_am || r.time_out_am || r.time_in_pm || r.time_out_pm);
    return {
      ...flags,
      // The stored flag already accounts for reasons; a rest day or full holiday
      // nobody worked is not an absence, as on the DTR.
      is_absent: !!r.is_absent && !restDay && !(holiday === "full" && !hasPunch),
    };
  });
}
