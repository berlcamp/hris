/**
 * Gratuity Pay & Wage Premium for Job Order personnel.
 *
 * Both columns start from the same amount:
 *
 *   daily rate × 20% × (22 × complete months + working days in partial months)
 *
 * Working days are Mon–Fri. A month is complete when no working day was missed.
 * Someone who separated before the year ended also loses every holiday in
 * GRATUITY_HOLIDAYS that falls within their service, complete months included;
 * for people still employed, holidays are not deducted. The wage premium is capped at ₱10,000; the gratuity cap depends on
 * the length of service within the year (GRATUITY_CAPS). No tax is deducted, so
 * the net is the two together.
 *
 * Gratuity is only for people still employed at the end of the year. Someone who
 * separated earlier gets the wage premium alone.
 *
 * Inactive people are included for the part of the year they worked. When the
 * roster lacks a date, the year's payrolls stand in for it: the last period
 * with paid time for a missing Date Separated, the first for a missing Date
 * Started. Those rows are reported as `estimated` so HR can confirm them.
 */

import { countWeekdays } from "./job-order-payroll-helpers.ts";

export const GRATUITY_YEAR = 2026;
export const GRATUITY_RATE = 0.2;
export const WAGE_PREMIUM_MAX = 10_000;
/** Most gratuity by months of service in the year; first match wins. */
export const GRATUITY_CAPS = [
  { months: 6, max: 10_000 },
  { months: 5, max: 6_000 },
  { months: 4, max: 5_000 },
  { months: 3, max: 4_000 },
  { months: 2, max: 3_000 },
  { months: 0, max: 2_000 },
] as const;
/** Working days in a complete month, whatever the calendar says. */
export const GRATUITY_DAYS_PER_MONTH = 22;
export const GRATUITY_ROWS_PER_PAGE = 21;
/**
 * Job Orders HR pays on a payroll of their own, printed without the LandBank
 * column, whether or not they are still employed. Matched by roster id: their names carry initials and suffixes that
 * vary from list to list.
 */
export const GRATUITY_SEPARATE_PAYROLL_IDS: ReadonlySet<string> = new Set([
  "7c83690e-96fe-4af5-8433-a1e353b44a98", // Abergas, Ronie A
  "62b34475-5be4-4906-bc31-f05d9414c7eb", // Acompañado, Welchard O.
  "39898bfa-b248-4a4c-9af4-1b5281d496a7", // Espinosa, Gideon C Sr.
  "349b9e19-d1d3-470d-ad19-6cc7f88576e2", // Fernandez, Isidro H. Jr.
  "c9180726-d47e-485d-8e8c-99b51ca4d311", // Francisco, Dave P.
  "8cd06b16-9f1d-46e8-a82e-99de0d1fac1d", // Ouano, Runesh Kent A.
  "4a04d549-c09e-4f49-8748-58bbcc9bbd4a", // Puzon, Renerio O.
  "5b3793c6-9bbb-41ad-92bd-34d844ba4b3b", // Rabe, Ananias D., Jr.
  "be738ec1-6723-467d-84d4-eb7a9cf38ea8", // Labastida, Gomercito L. Jr.
  "380a6d29-953d-47ad-88cd-e7f1b8c34e0d", // Dalid, Xander S
  "007d0006-30bb-4065-82c6-7ab803f866d2", // Detalla, Donna Jane C.
  "d66409b7-4637-4d6d-94b1-f287a9aa91a5", // Gacasan, Shamier Ian
  "cb095883-5cab-4f88-b905-5070bbc523bb", // Garnica, Dan Andrian D.
  "42495821-a857-49f6-ba60-eb246528d97a", // Linsag, Robani Andro M.
  "bd2401e0-7858-431f-9cf8-f805dbade82b", // Mahumok, Juvet A.
  "f8038faa-947f-4bac-b2ef-d31f757d044f", // Reyes, Rechielyn B.
  "0b65f8d4-e115-4ba6-857f-d387c83d9ebb", // Tacandong, Joy S.
]);
/**
 * Job Orders HR pays on a LandBank payroll of their own: taken off the main
 * payroll and printed, still with the LandBank column, on a separate PDF.
 */
export const GRATUITY_SECOND_LANDBANK_PAYROLL_IDS: ReadonlySet<string> = new Set([
  "3ed3b262-dc00-43d3-9e25-fcc95b98550d", // Quirante, Angela Meh O.
  "0821c584-63e4-4bab-96ae-ab53c9bb12b1", // Malinis, Mc Jul C.
  "08cbd3b1-8529-4296-a171-5fa6e1f7bb0d", // Lumapas, Mary Ann C.
]);
/** Job Orders left off every payroll and the computation summary. */
export const GRATUITY_EXCLUDED_IDS: ReadonlySet<string> = new Set([
  "fbfa61d3-966d-4902-9408-deb33d562279", // Villacorta, Joville Jethro S.
  "0039c280-bac7-4dba-a390-828b300ecbae", // Montalban, Laurence L.
  "7cc93796-49c7-40ab-a1fb-b67312104e3a", // Pasco, Gerry Mae L.
]);
/** Non-working days HR listed for GRATUITY_YEAR; all fall on weekdays. */
export const GRATUITY_HOLIDAYS = [
  "2026-01-01",
  "2026-02-17",
  "2026-02-25",
  "2026-03-20",
  "2026-04-01",
  "2026-04-02",
  "2026-04-03",
  "2026-04-09",
  "2026-05-01",
  "2026-05-27",
  "2026-06-12",
  "2026-07-16",
  "2026-08-21",
  "2026-08-31",
  "2026-11-02",
  "2026-11-30",
  "2026-12-08",
  "2026-12-24",
  "2026-12-25",
  "2026-12-30",
  "2026-12-31",
] as const;

export interface GratuityEmployee {
  id: string;
  full_name: string;
  status: "active" | "inactive";
  daily_rate: number | null;
  date_started: string | null;
  date_separated: string | null;
  /** Printed in the payroll's last column; null when paid in cash. */
  landbank_account_number: string | null;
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
  /** Holidays deducted; always 0 for someone still employed at year end. */
  holidays: number;
  totalDays: number;
  /** Whole months from the first to the last day served; sets the cap. */
  monthsOfService: number;
}

export interface GratuityAmounts {
  /** Gratuity + wage premium, the form's "Amount Accrued". */
  accrued: number;
  /** 0, printed blank, for someone who separated before the year ended. */
  gratuity: number;
  wage_premium: number;
  net: number;
}

export interface GratuityRow extends GratuityService, GratuityAmounts {
  id: string;
  full_name: string;
  daily_rate: number;
  /** Still employed on the last day of the year; printed as "Present". */
  present: boolean;
  employed_from: string;
  /** Date Separated, or the last day of the year for someone still employed. */
  employed_to: string;
  landbank_account_number: string | null;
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
    partialDays: 0,
    holidays: 0,
    totalDays: 0,
    monthsOfService: 0,
  };
  if (first > last) return service;

  for (let month = 1; month <= 12; month += 1) {
    const monthStart = `${year}-${pad(month)}-01`;
    const monthEnd = `${year}-${pad(month)}-${pad(new Date(year, month, 0).getDate())}`;
    const from = first > monthStart ? first : monthStart;
    const to = last < monthEnd ? last : monthEnd;
    if (from > to) continue;

    const served = countWeekdays(from, to);
    // Starting on Monday the 2nd misses no working day, so the month is
    // complete even though it was not served from the 1st.
    if (served === countWeekdays(monthStart, monthEnd)) service.fullMonths += 1;
    // Some months have 23 weekdays; a partial month never outpays a full one.
    else service.partialDays += Math.min(served, GRATUITY_DAYS_PER_MONTH);
  }
  if (last < yearEnd) {
    service.holidays = GRATUITY_HOLIDAYS.filter((h) => h >= first && h <= last).length;
  }
  service.totalDays =
    service.fullMonths * GRATUITY_DAYS_PER_MONTH +
    service.partialDays -
    service.holidays;
  service.monthsOfService = wholeMonths(first, last);
  return service;
}

const centavos = (n: number) => Math.round(n * 100) / 100;

/** Each amount is rounded, so the printed rows add up to the printed totals. */
export function computeGratuityAmounts(
  dailyRate: number,
  service: GratuityService,
  present: boolean,
): GratuityAmounts {
  const earned = centavos(dailyRate * GRATUITY_RATE * service.totalDays);
  const cap = GRATUITY_CAPS.find((c) => service.monthsOfService >= c.months)!;
  const gratuity = present ? Math.min(earned, cap.max) : 0;
  const wagePremium = Math.min(earned, WAGE_PREMIUM_MAX);
  const accrued = centavos(gratuity + wagePremium);
  return {
    accrued,
    gratuity,
    wage_premium: wagePremium,
    net: accrued,
  };
}

export interface GratuityComputationLine {
  months: number;
  days: number;
  formula: string;
  amount: number;
}

/** The computation as the summary prints it; the lines add up to the total. */
export function gratuityComputationLines(
  row: Pick<GratuityRow, "daily_rate" | "fullMonths" | "partialDays" | "holidays">,
): GratuityComputationLine[] {
  const { daily_rate: rate, fullMonths, partialDays, holidays } = row;
  const base = `${rate}*${GRATUITY_RATE * 100}%`;
  const amount = (days: number) => centavos(rate * GRATUITY_RATE * days);
  const lines: GratuityComputationLine[] = [];
  if (fullMonths > 0) {
    lines.push({
      months: fullMonths,
      days: 0,
      formula: `${base}*${GRATUITY_DAYS_PER_MONTH}*${fullMonths}mo.`,
      amount: amount(fullMonths * GRATUITY_DAYS_PER_MONTH),
    });
  }
  if (partialDays > 0) {
    lines.push({
      months: 0,
      days: partialDays,
      formula: `${base}*${partialDays}${partialDays === 1 ? "day" : "days"}`,
      amount: amount(partialDays),
    });
  }
  if (holidays > 0) {
    lines.push({
      months: 0,
      days: -holidays,
      formula: `less ${holidays} ${holidays === 1 ? "holiday" : "holidays"}`,
      amount: -amount(holidays),
    });
  }
  return lines;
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

    const present = !separated || separated >= `${year}-12-31`;
    const notes: string[] = [];
    if (!e.date_started) notes.push(`From ${started}`);
    if (needsEnd) notes.push(`To ${separated}`);
    if (notes.length > 0) {
      estimated.push({ id: e.id, full_name: e.full_name, reason: notes.join(", ") });
    }

    rows.push({
      id: e.id,
      full_name: e.full_name,
      daily_rate: e.daily_rate,
      employed_from: started,
      present,
      employed_to: present ? `${year}-12-31` : separated!,
      landbank_account_number: e.landbank_account_number,
      ...service,
      ...computeGratuityAmounts(e.daily_rate, service, present),
    });
  }

  const byName = (a: { full_name: string }, b: { full_name: string }) =>
    a.full_name.localeCompare(b.full_name);
  rows.sort(byName);
  skipped.sort(byName);
  estimated.sort(byName);

  return { year, rows, skipped, estimated, totals: sumGratuity(rows) };
}

/**
 * Splits a payroll in three. `second` takes the people in `secondIds` and is
 * printed with the LandBank column; the separate payroll, printed without it,
 * takes the people in `ids` and everyone else who separated before the year
 * ended (not "Present"); the main payroll takes the rest. Each part has its own
 * totals and its own records to review.
 */
export function splitGratuityPayroll(
  payroll: GratuityPayroll,
  ids: ReadonlySet<string> = GRATUITY_SEPARATE_PAYROLL_IDS,
  secondIds: ReadonlySet<string> = GRATUITY_SECOND_LANDBANK_PAYROLL_IDS,
): { main: GratuityPayroll; separate: GratuityPayroll; second: GratuityPayroll } {
  type Part = "main" | "separate" | "second";
  const present = new Map(payroll.rows.map((r) => [r.id, r.present]));
  // A skipped record has no row, so only the lists can place it.
  const partOf = (id: string): Part =>
    secondIds.has(id)
      ? "second"
      : ids.has(id) || present.get(id) === false
        ? "separate"
        : "main";
  const part = (keep: Part): GratuityPayroll => {
    const rows = payroll.rows.filter((r) => partOf(r.id) === keep);
    return {
      year: payroll.year,
      rows,
      skipped: payroll.skipped.filter((n) => partOf(n.id) === keep),
      estimated: payroll.estimated.filter((n) => partOf(n.id) === keep),
      totals: sumGratuity(rows),
    };
  };
  return { main: part("main"), separate: part("separate"), second: part("second") };
}

/** Adds in centavos so a long roster cannot drift off the printed rows. */
export function sumGratuity(rows: GratuityAmounts[]): GratuityAmounts {
  const sum = (key: keyof GratuityAmounts) =>
    rows.reduce((s, r) => s + Math.round(r[key] * 100), 0) / 100;
  return {
    accrued: sum("accrued"),
    gratuity: sum("gratuity"),
    wage_premium: sum("wage_premium"),
    net: sum("net"),
  };
}
