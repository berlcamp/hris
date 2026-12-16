/**
 * Gratuity Pay & Wage Premium for Job Order personnel.
 *
 * Both columns start from the same amount, 20% of pay for the year's service:
 *
 *   complete month:  monthly rate × 20%
 *   partial month:   monthly rate ÷ calendar days in the month × days served × 20%
 *
 * A month is complete only when served from its first to its last day, and days
 * served are calendar days. The wage premium is capped at ₱13,000; the gratuity
 * cap depends on the length of service within the year (GRATUITY_CAPS). Tax is
 * 5% of the two together.
 *
 * The roster stores a daily rate, so monthly rate = daily rate × 22.
 *
 * Inactive people are included for the part of the year they worked. When the
 * roster lacks a date, the year's payrolls stand in for it: the last period
 * with paid time for a missing Date Separated, the first for a missing Date
 * Started. Those rows are reported as `estimated` so HR can confirm them.
 */

export const GRATUITY_YEAR = 2026;
export const GRATUITY_RATE = 0.2;
export const WAGE_PREMIUM_MAX = 13_000;
/** Most gratuity by months of service in the year; first match wins. */
export const GRATUITY_CAPS = [
  { months: 4, max: 7_000 },
  { months: 3, max: 6_000 },
  { months: 2, max: 5_000 },
  { months: 0, max: 4_000 },
] as const;
export const GRATUITY_TAX_RATE = 0.05;
/** Converts the roster's daily rate into the monthly rate the form prints. */
export const GRATUITY_DAYS_PER_MONTH = 22;
export const GRATUITY_ROWS_PER_PAGE = 21;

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
  /** Months served from the first day to the last. */
  fullMonths: number;
  partialMonths: { days: number; daysInMonth: number }[];
  /** Whole months from the first to the last day served; sets the cap. */
  monthsOfService: number;
}

export interface GratuityAmounts {
  monthly_rate: number;
  /** Gratuity + wage premium, the form's "Amount Accrued". */
  accrued: number;
  gratuity: number;
  wage_premium: number;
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

/**
 * Whole months from `from` through `to`, both served: Oct 1–Dec 31 is 3, and
 * Oct 2–Dec 31 is 2.
 */
function wholeMonths(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  const months = (ty - fy) * 12 + (tm - fm);
  const lastDay = new Date(ty, tm, 0).getDate();
  if (td === lastDay) return months + (fd === 1 ? 1 : 0);
  return td + 1 >= fd ? months : months - 1;
}

/** Service rendered within `year`. ISO dates compare chronologically as text. */
export function computeGratuityService(
  dateStarted: string,
  dateSeparated: string | null,
  year: number = GRATUITY_YEAR,
): GratuityService {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  const first = dateStarted > yearStart ? dateStarted : yearStart;
  const last = dateSeparated && dateSeparated < yearEnd ? dateSeparated : yearEnd;
  const service: GratuityService = {
    fullMonths: 0,
    partialMonths: [],
    monthsOfService: 0,
  };
  if (first > last) return service;

  for (let month = 1; month <= 12; month += 1) {
    const daysInMonth = new Date(year, month, 0).getDate();
    const monthStart = `${year}-${pad(month)}-01`;
    const monthEnd = `${year}-${pad(month)}-${pad(daysInMonth)}`;
    const from = first > monthStart ? first : monthStart;
    const to = last < monthEnd ? last : monthEnd;
    if (from > to) continue;

    const days = Number(to.slice(8, 10)) - Number(from.slice(8, 10)) + 1;
    if (days === daysInMonth) service.fullMonths += 1;
    else service.partialMonths.push({ days, daysInMonth });
  }
  service.monthsOfService = wholeMonths(first, last);
  return service;
}

const centavos = (n: number) => Math.round(n * 100) / 100;

/** Each amount is rounded, so the printed rows add up to the printed totals. */
export function computeGratuityAmounts(
  monthlyRate: number,
  service: GratuityService,
): GratuityAmounts {
  const months = service.partialMonths.reduce(
    (sum, m) => sum + m.days / m.daysInMonth,
    service.fullMonths,
  );
  const earned = centavos(monthlyRate * GRATUITY_RATE * months);
  const cap = GRATUITY_CAPS.find((c) => service.monthsOfService >= c.months)!;
  const gratuity = Math.min(earned, cap.max);
  const wagePremium = Math.min(earned, WAGE_PREMIUM_MAX);
  const accrued = centavos(gratuity + wagePremium);
  const tax = centavos(accrued * GRATUITY_TAX_RATE);
  return {
    monthly_rate: monthlyRate,
    accrued,
    gratuity,
    wage_premium: wagePremium,
    tax,
    net: centavos(accrued - tax),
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
    if (service.fullMonths === 0 && service.partialMonths.length === 0) continue;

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
      ...computeGratuityAmounts(
        centavos(e.daily_rate * GRATUITY_DAYS_PER_MONTH),
        service,
      ),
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
    accrued: sum("accrued"),
    gratuity: sum("gratuity"),
    wage_premium: sum("wage_premium"),
    tax: sum("tax"),
    net: sum("net"),
  };
}
