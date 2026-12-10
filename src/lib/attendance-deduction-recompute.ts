// Re-charges tardy/undertime to VL after attendance rows changed for specific
// duty dates. Same RPC the daily cron and HR's "Post" button use: it posts only
// the difference from what is already in the ledger, so re-running is a no-op,
// and a month that has not closed yet is charged nothing (migration 113).
//
// The cron only revisits the PREVIOUS month, so anything that edits an older
// month has to call this or its VL deduction stays stale forever.
import type { SupabaseAdmin } from "@/lib/leave-credits-helpers";

/** Distinct calendar months covered by a set of YYYY-MM-DD dates, in order. */
export function monthsOfDates(
  dates: readonly string[],
): { year: number; month: number }[] {
  return [...new Set(dates.map((d) => d.slice(0, 7)))].sort().map((ym) => {
    const [year, month] = ym.split("-").map(Number);
    return { year, month };
  });
}

/**
 * Never throws: the attendance write has already committed, so a failure here
 * must not be reported as if the correction itself had failed. It is logged.
 */
export async function recomputeVlDeductionForDates(
  supabase: SupabaseAdmin,
  employeeId: string,
  dates: readonly string[],
): Promise<void> {
  for (const { year, month } of monthsOfDates(dates)) {
    try {
      const { error } = await supabase
        .schema("hris")
        .rpc("apply_attendance_vl_deduction", {
          p_year: year,
          p_month: month,
          p_employee_id: employeeId,
        });
      if (error) throw error;
    } catch (e) {
      console.error(
        `[attendance-deductions] recompute ${employeeId} ${year}-${month}:`,
        e,
      );
    }
  }
}
