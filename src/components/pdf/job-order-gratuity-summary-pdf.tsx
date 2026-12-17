import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";

import {
  GRATUITY_CAPS,
  GRATUITY_DAYS_PER_MONTH,
  GRATUITY_HOLIDAYS,
  WAGE_PREMIUM_MAX,
  gratuityComputationLines,
  type GratuityPayroll,
  type GratuityRow,
} from "@/lib/job-order-gratuity";

/**
 * How each amount on the Gratuity Pay & Wage Premium payroll was computed,
 * legal portrait. Laid out after the city's 2025 "Summary for Wage Premium
 * Computation": one line for complete months, a second for partial-month days, a
 * third for holidays deducted from someone who separated,
 * then the computed amount beside what may actually be claimed.
 *
 * One section per payroll, each starting on its own page with its own total:
 * the payroll with the LandBank column, then the one without.
 */

const BORDER = { borderColor: "#000", borderStyle: "solid" } as const;
const LINE_HEIGHT = 11;

const styles = StyleSheet.create({
  page: {
    paddingTop: 26,
    paddingBottom: 30,
    paddingHorizontal: 17,
    fontFamily: "Helvetica",
    fontSize: 7.5,
    color: "#000",
  },
  title: { fontFamily: "Helvetica-Bold", fontSize: 11, textAlign: "center" },
  subtitle: {
    fontFamily: "Helvetica-Bold",
    fontSize: 9.5,
    textAlign: "center",
    marginTop: 3,
    marginBottom: 12,
  },
  head: {
    ...BORDER,
    flexDirection: "row",
    alignItems: "flex-end",
    borderBottomWidth: 0.75,
    paddingBottom: 3,
    marginBottom: 2,
    fontFamily: "Helvetica-Bold",
  },
  row: { flexDirection: "row", alignItems: "center" },
  cell: { paddingHorizontal: 2 },
  line: { height: LINE_HEIGHT, justifyContent: "center" },
  bold: { fontFamily: "Helvetica-Bold" },
  inYear: { color: "#b91c1c" },
  total: {
    ...BORDER,
    flexDirection: "row",
    borderTopWidth: 0.75,
    marginTop: 2,
    paddingTop: 3,
    fontFamily: "Helvetica-Bold",
    // A seven-figure total must fit the column it sits under.
    fontSize: 7,
  },
  closing: { marginTop: 22, paddingHorizontal: 22 },
  capTable: { ...BORDER, width: 300, borderTopWidth: 0.75, borderLeftWidth: 0.75 },
  capCell: {
    ...BORDER,
    width: 150,
    borderRightWidth: 0.75,
    borderBottomWidth: 0.75,
    paddingVertical: 2,
    paddingHorizontal: 3,
  },
  note: { marginTop: 3 },
  empty: { marginTop: 6, textAlign: "center" },
  pageNumber: { position: "absolute", bottom: 14, right: 17, fontSize: 7 },
});

// Points; these fill the 578pt between margins.
const W = {
  no: 18,
  name: 118,
  date: 44,
  days: 24,
  months: 32,
  rate: 38,
  computation: 72,
  computed: 46,
  gratuity: 47,
  premium: 47,
  total: 48,
} as const;

type Align = "left" | "center" | "right";

const noHyphens = (word: string) => [word];

const money = (n: number) =>
  n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2026-03-05" → "3/5/2026". */
const date = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
};

function Cell({
  width,
  align = "left",
  highlight = false,
  children,
}: {
  width: number;
  align?: Align;
  highlight?: boolean;
  children?: string;
}) {
  return (
    <View style={[styles.cell, { width }]}>
      <Text
        style={[{ textAlign: align }, highlight ? styles.inYear : {}]}
        hyphenationCallback={noHyphens}
      >
        {children ?? ""}
      </Text>
    </View>
  );
}

/** One value per computation line, so the two lines stay level across cells. */
function Stack({
  width,
  align,
  values,
}: {
  width: number;
  align: Align;
  values: string[];
}) {
  return (
    <View style={[styles.cell, { width }]}>
      {values.map((v, i) => (
        <View key={i} style={styles.line}>
          <Text style={{ textAlign: align }}>{v}</Text>
        </View>
      ))}
    </View>
  );
}

function SummaryRow({ no, row, year }: { no: number; row: GratuityRow; year: number }) {
  const lines = gratuityComputationLines(row);
  return (
    <View style={styles.row} wrap={false}>
      <Cell width={W.no} align="right">{String(no)}</Cell>
      <Cell width={W.name}>{row.full_name}</Cell>
      {/* Dates inside the year are what make the service less than 12 months. */}
      <Cell width={W.date} align="right" highlight={row.employed_from > `${year}-01-01`}>
        {date(row.employed_from)}
      </Cell>
      <Cell width={W.date} align="right" highlight={!row.present}>
        {row.present ? "Present" : date(row.employed_to)}
      </Cell>
      <Stack width={W.days} align="right" values={lines.map((l) => (l.days ? String(l.days) : ""))} />
      <Stack width={W.months} align="right" values={lines.map((l) => (l.months ? String(l.months) : ""))} />
      <Stack width={W.rate} align="right" values={lines.map(() => money(row.daily_rate))} />
      <Stack width={W.computation} align="left" values={lines.map((l) => l.formula)} />
      <Stack width={W.computed} align="right" values={lines.map((l) => money(l.amount))} />
      <Cell width={W.gratuity} align="right">
        {row.gratuity > 0 ? money(row.gratuity) : ""}
      </Cell>
      <Cell width={W.premium} align="right">{money(row.wage_premium)}</Cell>
      <View style={styles.bold}>
        <Cell width={W.total} align="right">{money(row.net)}</Cell>
      </View>
    </View>
  );
}

const MONTHS = [
  "Jan", "Feb", "Mar", "Apr", "May", "Jun",
  "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
];

/** "Jan 1; Feb 17, 25; Mar 20; …" */
function holidayList(): string {
  const byMonth = new Map<string, number[]>();
  for (const iso of GRATUITY_HOLIDAYS) {
    const month = MONTHS[Number(iso.slice(5, 7)) - 1];
    byMonth.set(month, [...(byMonth.get(month) ?? []), Number(iso.slice(8, 10))]);
  }
  return [...byMonth].map(([m, days]) => `${m} ${days.join(", ")}`).join("; ");
}

function capLabel(index: number): string {
  const { months } = GRATUITY_CAPS[index];
  if (index === 0) return `${months} months or more`;
  const above = GRATUITY_CAPS[index - 1].months;
  return months === 0
    ? `less than ${above} months`
    : `${months} months but less than ${above} months`;
}

export interface GratuitySummarySection {
  /** Printed under the title, e.g. "PAYROLL WITH LANDBANK ATM ACCOUNT". */
  label: string;
  payroll: GratuityPayroll;
}

export function JobOrderGratuitySummaryPdf({
  year,
  sections,
}: {
  year: number;
  sections: GratuitySummarySection[];
}) {
  return (
    <Document title={`${year} Gratuity Pay & Wage Premium Computation - Job Order`}>
      {sections.map((section, index) => (
        <SummarySection
          key={section.label}
          year={year}
          section={section}
          last={index === sections.length - 1}
        />
      ))}
    </Document>
  );
}

function SummarySection({
  year,
  section: { label, payroll },
  last,
}: {
  year: number;
  section: GratuitySummarySection;
  /** The cap table and notes print once, after the last section. */
  last: boolean;
}) {
  const { rows, totals } = payroll;
  return (
    <Page size="LEGAL" style={styles.page}>
      <Text style={styles.title}>
        {`SUMMARY FOR JOB ORDER GRATUITY PAY & WAGE PREMIUM ${year} COMPUTATION`}
      </Text>
      <Text style={styles.subtitle}>{label}</Text>

      <View style={styles.head} fixed>
        <Cell width={W.no} />
        <Cell width={W.name} align="center">Name</Cell>
        <Cell width={W.date * 2} align="center">Start of Employment</Cell>
        <Cell width={W.days} align="right"># of days</Cell>
        <Cell width={W.months} align="right"># of months</Cell>
        <Cell width={W.rate} align="right">Rate per day</Cell>
        <Cell width={W.computation} align="center">Computation</Cell>
        <Cell width={W.computed} align="right">Computed Amount</Cell>
        <Cell width={W.gratuity} align="right">Gratuity Pay</Cell>
        <Cell width={W.premium} align="right">Wage Premium</Cell>
        <Cell width={W.total} align="right">Allowable Claim</Cell>
      </View>

      {rows.map((r, i) => (
        <SummaryRow key={r.id} no={i + 1} row={r} year={year} />
      ))}
      {rows.length === 0 && <Text style={styles.empty}>No Job Orders on this payroll.</Text>}

      <View style={styles.total} wrap={false}>
        <Cell width={578 - W.gratuity - W.premium - W.total}>TOTAL</Cell>
        <Cell width={W.gratuity} align="right">{money(totals.gratuity)}</Cell>
        <Cell width={W.premium} align="right">{money(totals.wage_premium)}</Cell>
        <Cell width={W.total} align="right">{money(totals.net)}</Cell>
      </View>

      {last && (
        <View style={styles.closing} wrap={false}>
          <View style={styles.capTable}>
            <View style={[styles.row, styles.bold]}>
              <Text style={[styles.capCell, { textAlign: "center" }]}>Length of Service</Text>
              <Text style={[styles.capCell, { textAlign: "center" }]}>Amount of Gratuity Pay</Text>
            </View>
            {GRATUITY_CAPS.map((c, i) => (
              <View key={c.months} style={styles.row}>
                <Text style={styles.capCell}>{capLabel(i)}</Text>
                <Text style={[styles.capCell, { textAlign: "center" }]}>
                  {`Not exceeding ${money(c.max)}`}
                </Text>
              </View>
            ))}
          </View>
          <View style={{ marginTop: 6 }}>
            <Text style={styles.note}>{`Wage Premium: not exceeding ${money(WAGE_PREMIUM_MAX)}.`}</Text>
            <Text style={styles.note}>
              {`A full month is ${GRATUITY_DAYS_PER_MONTH} working days. A month not fully served counts the actual working days (Monday to Friday).`}
            </Text>
            <Text style={styles.note}>
              {`Only service within ${year} is counted. Gratuity Pay is for Job Orders still employed at the end of ${year}.`}
            </Text>
            <Text style={styles.note}>
              {`For Job Orders who separated during ${year}, these holidays are deducted from the days worked: ${holidayList()}.`}
            </Text>
          </View>
        </View>
      )}

      <Text
        style={styles.pageNumber}
        fixed
        render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
      />
    </Page>
  );
}
