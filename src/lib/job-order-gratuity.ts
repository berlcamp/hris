/**
 * Service Gratuity Pay for Job Order personnel.
 *
 *   gratuity = daily rate × 20% × (22 × complete months + partial-month days)
 *
 * "Days worked × months of service" is 22 days for each complete month in the
 * year. The month a worker starts in and the month they separate in count the
 * actual Mon–Fri days served instead. Holidays are not deducted, matching
 * countWeekdays everywhere else in this module.
 *
 * The form prints a monthly rate (daily rate × 22), so for complete months the
 * gratuity reads as monthly rate × 20% × months. The
 * gratuity is capped at ₱10,000, and the 10% tax is taken from the capped
 * amount.
 *
 * Inactive people are included for the part of the year they worked. When the
 * roster lacks a date, the year's payrolls stand in for it: the last period
 * with paid time for a missing Date Separated, the first for a missing Date
 * Started. Those rows are reported as `estimated` so HR can confirm them.
 */

import { countWeekdays } from "./job-order-payroll-helpers.ts";

export const GRATUITY_YEAR = 2026;
export const GRATUITY_RATE = 0.2;
/** The most one person may claim, before tax. */
export const GRATUITY_MAX = 10_000;
export const GRATUITY_TAX_RATE = 0.1;
export const GRATUITY_DAYS_PER_MONTH = 22;
export const GRATUITY_ROWS_PER_PAGE = 15;

export interface GratuityEmployee {
  id: string;
  full_name: string;
  status: "active" | "inactive";
  daily_rate: number | null;
  date_started: string | null;
  date_separated: string | null;
  /** First and last payroll periods in the year with paid time, if any. */
  payroll_span: PayrollSpan | null;
}

export interface PayrollSpan {
  start: string;
  end: string;
}

export interface GratuityService {
  /** Complete months, each worth GRATUITY_DAYS_PER_MONTH. */
  fullMonths: number;
  /** Mon–Fri days served in the start and separation months. */
  partialDays: number;
  totalDays: number;
}

export interface GratuityAmounts {
  monthly_rate: number;
  gratuity: number;
  tax: number;
  net: number;
}

export interface GratuityRow extends GratuityService, GratuityAmounts {
  id: string;
  full_name: string;
  employed_from: string;
  /** Date Separated, or the last day of the year for someone still employed. */
  employed_to: string;
}

export interface GratuityNote {
  id: string;
  full_name: string;
  reason: string;
}

export interface GratuityPayroll {
  year: number;
  rows: GratuityRow[];
  /** People whose record is missing something the computation needs. */
  skipped: GratuityNote[];
  /** People who ARE paid, on a date taken from payroll records. */
  estimated: GratuityNote[];
  totals: GratuityAmounts;
}

const pad = (n: number) => String(n).padStart(2, "0");

/** Service rendered within `year`. ISO dates compare chronologically as text. */
export function computeGratuityService(
  dateStarted: string,
  dateSeparated: string | null,
  year: number = GRATUITY_YEAR,
): GratuityService {
  let fullMonths = 0;
  let partialDays = 0;

  for (let month = 1; month <= 12; month += 1) {
    const monthStart = `${year}-${pad(month)}-01`;
    const monthEnd = `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}`;
    const from = dateStarted > monthStart ? dateStarted : monthStart;
    const to = dateSeparated && dateSeparated < monthEnd ? dateSeparated : monthEnd;
    if (from > to) continue;

    const served = countWeekdays(from, to);
    // Starting on Monday the 2nd misses no working day, so the month is
    // complete even though it was not served from the 1st.
    if (served === countWeekdays(monthStart, monthEnd)) fullMonths += 1;
    // Some months have 23 weekdays; a partial month never outpays a full one.
    else partialDays += Math.min(served, GRATUITY_DAYS_PER_MONTH);
  }

  return {
    fullMonths,
    partialDays,
    totalDays: fullMonths * GRATUITY_DAYS_PER_MONTH + partialDays,
  };
}

const centavos = (n: number) => Math.round(n * 100) / 100;

/** Each amount is rounded, so the printed rows add up to the printed totals. */
export function computeGratuityAmounts(
  dailyRate: number,
  totalDays: number,
): GratuityAmounts {
  const gratuity = Math.min(
    centavos(dailyRate * GRATUITY_RATE * totalDays),
    GRATUITY_MAX,
  );
  const tax = centavos(gratuity * GRATUITY_TAX_RATE);
  return {
    monthly_rate: centavos(dailyRate * GRATUITY_DAYS_PER_MONTH),
    gratuity,
    tax,
    net: centavos(gratuity - tax),
  };
}

export function buildGratuityPayroll(
  employees: GratuityEmployee[],
  year: number = GRATUITY_YEAR,
): GratuityPayroll {
  const rows: GratuityRow[] = [];
  const skipped: GratuityNote[] = [];
  const estimated: GratuityNote[] = [];

  for (const e of employees) {
    // Left before the year or starts after it: not owed, so not a data gap.
    if (e.date_separated && e.date_separated < `${year}-01-01`) continue;
    if (e.date_started && e.date_started > `${year}-12-31`) continue;

    const started = e.date_started ?? e.payroll_span?.start ?? null;
    // Without an end date, an inactive worker would be paid for the whole year.
    const needsEnd = e.status === "inactive" && !e.date_separated;
    const separated = needsEnd ? (e.payroll_span?.end ?? null) : e.date_separated;

    const missing: string[] = [];
    if (!started) missing.push("no Date Started");
    if (needsEnd && !separated) {
      missing.push(`inactive, no Date Separated or ${year} payroll`);
    }
    if (!e.daily_rate) missing.push("no Daily Rate");
    if (!started || !e.daily_rate || missing.length > 0) {
      skipped.push({ id: e.id, full_name: e.full_name, reason: missing.join(", ") });
      continue;
    }

    const service = computeGratuityService(started, separated, year);
    if (service.totalDays === 0) continue;

    const notes: string[] = [];
    if (!e.date_started) notes.push(`From ${started}`);
    if (needsEnd) notes.push(`To ${separated}`);
    if (notes.length > 0) {
      estimated.push({ id: e.id, full_name: e.full_name, reason: notes.join(", ") });
    }

    rows.push({
      id: e.id,
      full_name: e.full_name,
      employed_from: started,
      employed_to:
        separated && separated < `${year}-12-31`
          ? separated
          : `${year}-12-31`,
      ...service,
      ...computeGratuityAmounts(e.daily_rate, service.totalDays),
    });
  }

  const byName = (a: { full_name: string }, b: { full_name: string }) =>
    a.full_name.localeCompare(b.full_name);
  rows.sort(byName);
  skipped.sort(byName);
  estimated.sort(byName);

  return { year, rows, skipped, estimated, totals: sumGratuity(rows) };
}

/** Adds in centavos so a long roster cannot drift off the printed rows. */
export function sumGratuity(rows: GratuityAmounts[]): GratuityAmounts {
  const sum = (key: keyof GratuityAmounts) =>
    rows.reduce((s, r) => s + Math.round(r[key] * 100), 0) / 100;
  return {
    monthly_rate: sum("monthly_rate"),
    gratuity: sum("gratuity"),
    tax: sum("tax"),
    net: sum("net"),
  };
}
