// Which year's credits a leave draws on, and when that year's balance is still
// a projection.
//
// Leave credits are kept per calendar year (`hris.leave_credit_balances`), and
// an application is charged to the year of its start date. A year's credits
// only exist once `hris.provision_year()` runs on Jan 1 (Manila), so a leave
// filed in December for January is checked against a *projected* balance:
// what will carry over plus the annual seeds (migration 114,
// `hris.projected_leave_balances`).
//
// Pure — imported by the leave form, the server actions and the unit tests.

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** Year of a `YYYY-MM-DD` date. Read from the text, never through `Date`. */
export function leaveYearOf(date: string): number {
  return Number(date.slice(0, 4));
}

/** Distinct years the dates fall in, ascending. */
export function leaveYears(dates: readonly string[]): number[] {
  return [...new Set(dates.map(leaveYearOf))].sort((a, b) => a - b);
}

/**
 * The year a leave over `dates` is charged to: the year of its first date, or
 * the current Manila year (`today`, `YYYY-MM-DD`) while no date is picked.
 */
export function creditYearFor(dates: readonly string[], today: string): number {
  const years = leaveYears(dates);
  return years.length > 0 ? years[0] : leaveYearOf(today);
}

/**
 * Is `year`'s balance a projection? True for next year until Jan 1 (Manila),
 * when provision_year() creates the real credits.
 */
export function isProjectedYear(year: number, today: string): boolean {
  return year > leaveYearOf(today);
}

/** Only next year can be projected; anything further out has no credits yet. */
export function canProjectYear(year: number, today: string): boolean {
  return year === leaveYearOf(today) + 1;
}

/** "Dec 29" or "Dec 29 – Jan 2" style label for sorted `YYYY-MM-DD` dates. */
function rangeLabel(sorted: readonly string[]): string {
  const label = (d: string) => `${MONTHS[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first === last ? label(first) : `${label(first)} – ${label(last)}`;
}

/** The dates of one year, sorted. */
export function datesInYear(dates: readonly string[], year: number): string[] {
  return dates.filter((d) => leaveYearOf(d) === year).sort();
}

/**
 * Leave types filed as one continuous application even when the dates run into
 * the next year, charged whole to the start date's year. Special Leave Benefits
 * for Women is granted per case (e.g. a Dec 2026 – Jan 2027 recovery), not per
 * year, so the case's credits cover all of it.
 */
export const CROSS_YEAR_LEAVE_CODES: ReadonlySet<string> = new Set(["SLBW"]);

/**
 * Error for a leave whose dates run into another year, or null. Credits are
 * counted per year, so such a leave must be filed as one application per year,
 * except for CROSS_YEAR_LEAVE_CODES.
 */
export function crossYearLeaveError(
  dates: readonly string[],
  code?: string | null,
): string | null {
  if (code && CROSS_YEAR_LEAVE_CODES.has(code)) return null;
  const years = leaveYears(dates);
  if (years.length < 2) return null;
  const parts = years.map((y) => {
    const inYear = datesInYear(dates, y);
    return `${inYear.length} day(s) in ${y} (${rangeLabel(inYear)})`;
  });
  const first = years[0];
  const rest = years.slice(1).join(" and ");
  return (
    `This leave covers ${parts.join(" and ")}. Leave credits are counted per year, ` +
    `so one application cannot cross into ${rest}. File the ${first} dates here, ` +
    `then create a separate leave application for the ${rest} dates.`
  );
}
