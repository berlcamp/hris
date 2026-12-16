import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";

import {
  GRATUITY_ROWS_PER_PAGE,
  GRATUITY_TAX_RATE,
  sumGratuity,
  type GratuityAmounts,
  type GratuityPayroll,
  type GratuityRow,
} from "@/lib/job-order-gratuity";
import type {
  JobOrderSignatories,
  JobOrderSignatory,
} from "@/lib/job-order-signatories";

/**
 * Service Gratuity Pay payroll for Job Order personnel, legal landscape.
 *
 * Laid out after the Contract of Service payroll (generateCosPayrollPrint):
 * same title block, acknowledgement, accountant and three certifications. The
 * names come from Job Orders → Signatories.
 */

const LINE = 0.75;
const BORDER = { borderColor: "#000", borderStyle: "solid" } as const;

const styles = StyleSheet.create({
  page: {
    paddingTop: 20,
    paddingBottom: 28,
    paddingHorizontal: 22,
    fontFamily: "Helvetica",
    fontSize: 8.5,
    color: "#000",
  },
  title: { fontFamily: "Helvetica-Bold", fontSize: 12, textAlign: "center", lineHeight: 1.25 },
  ack: {
    flexDirection: "row",
    justifyContent: "space-between",
    marginTop: 4,
    marginBottom: 5,
  },
  ackText: { width: 290, fontSize: 7 },
  accountantName: { fontFamily: "Helvetica-Bold", fontSize: 8.5, textAlign: "right" },
  accountantPosition: { fontFamily: "Helvetica-Oblique", fontSize: 7.5, textAlign: "right" },
  table: { ...BORDER, borderTopWidth: LINE, borderLeftWidth: LINE },
  // Fixed, not minimum, heights: 15 rows, both totals and the signatories fit
  // the sheet, so a wrapped name can never push the signatories onto a page of
  // their own. A row holds two lines.
  headRow: { flexDirection: "row", height: 34, backgroundColor: "#e5e7eb" },
  row: { flexDirection: "row", height: 22 },
  totalRow: {
    flexDirection: "row",
    height: 19,
    fontFamily: "Helvetica-Bold",
    backgroundColor: "#f3f4f6",
  },
  cell: {
    ...BORDER,
    borderRightWidth: LINE,
    borderBottomWidth: LINE,
    paddingHorizontal: 4,
    paddingVertical: 1,
    justifyContent: "center",
  },
  subHead: { flexDirection: "row", height: 17 },
  headText: { fontFamily: "Helvetica-Bold", fontSize: 8, textAlign: "center" },
  // fontSize is repeated here on purpose: lineHeight resolves against this
  // style's own size (default 18), and maxLines then drops text that overflows.
  bodyText: { fontSize: 8.5, lineHeight: 1.05, maxLines: 2, textOverflow: "ellipsis" },
  signatories: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 70,
    marginTop: 10,
  },
  signatory: { width: 190, alignItems: "center" },
  certification: { fontSize: 7, textAlign: "center", height: 46 },
  signatoryName: {
    ...BORDER,
    fontFamily: "Helvetica-Bold",
    borderBottomWidth: LINE,
    width: 170,
    paddingBottom: 2,
    textAlign: "center",
  },
  signatoryPosition: { fontSize: 7.5, marginTop: 2 },
  pageNumber: { position: "absolute", bottom: 12, right: 22, fontSize: 7.5 },
});

type Align = "left" | "center" | "right";

/** Wrap between words only; the default hyphenates names. */
const noHyphens = (word: string) => [word];

const money = (n: number) =>
  n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2026-03-05" → "03/05/2026". */
const date = (iso: string) =>
  `${iso.slice(5, 7)}/${iso.slice(8, 10)}/${iso.slice(0, 4)}`;

// Points; with the table's left border these fill the 964pt between margins.
const W = {
  no: 30,
  name: 215,
  designation: 85,
  date: 68,
  monthly_rate: 84,
  gratuity: 92,
  tax: 84,
  net: 94,
  signature: 113,
} as const;
const LABEL_WIDTH = W.no + W.name + W.designation + W.date * 2;

function HeadCell({ width, children }: { width: number; children: string }) {
  return (
    <View style={[styles.cell, { width }]}>
      <Text style={styles.headText} hyphenationCallback={noHyphens}>
        {children}
      </Text>
    </View>
  );
}

function Cell({
  width,
  align = "center",
  children,
}: {
  width: number;
  align?: Align;
  children?: string;
}) {
  return (
    <View style={[styles.cell, { width }]}>
      <Text
        style={[styles.bodyText, { textAlign: align }]}
        hyphenationCallback={noHyphens}
      >
        {children ?? ""}
      </Text>
    </View>
  );
}

function TableHead() {
  return (
    <View style={styles.headRow}>
      <HeadCell width={W.no}>No.</HeadCell>
      <HeadCell width={W.name}>Name</HeadCell>
      <HeadCell width={W.designation}>Designation</HeadCell>
      <View style={{ width: W.date * 2 }}>
        <View style={styles.subHead}>
          <HeadCell width={W.date * 2}>Start of Employment</HeadCell>
        </View>
        <View style={styles.subHead}>
          <HeadCell width={W.date}>From</HeadCell>
          <HeadCell width={W.date}>To</HeadCell>
        </View>
      </View>
      <HeadCell width={W.monthly_rate}>Monthly Rate</HeadCell>
      <HeadCell width={W.gratuity}>Gratuity Pay</HeadCell>
      <HeadCell width={W.tax}>{`Tax (${GRATUITY_TAX_RATE * 100}%)`}</HeadCell>
      <HeadCell width={W.net}>Net Amount Due</HeadCell>
      <HeadCell width={W.no}>No.</HeadCell>
      <HeadCell width={W.signature}>Signature of Payee</HeadCell>
    </View>
  );
}

function TotalRow({ label, totals }: { label: string; totals: GratuityAmounts }) {
  return (
    <View style={styles.totalRow}>
      <Cell width={LABEL_WIDTH} align="right">{label}</Cell>
      <Cell width={W.monthly_rate} align="right">{money(totals.monthly_rate)}</Cell>
      <Cell width={W.gratuity} align="right">{money(totals.gratuity)}</Cell>
      <Cell width={W.tax} align="right">{money(totals.tax)}</Cell>
      <Cell width={W.net} align="right">{money(totals.net)}</Cell>
      <Cell width={W.no + W.signature} />
    </View>
  );
}

function Signatory({
  certification,
  person,
}: {
  certification: string;
  person: JobOrderSignatory;
}) {
  return (
    <View style={styles.signatory}>
      <Text style={styles.certification} hyphenationCallback={noHyphens}>
        {certification}
      </Text>
      <Text style={styles.signatoryName}>{person.name}</Text>
      <Text style={styles.signatoryPosition}>{person.position}</Text>
    </View>
  );
}

export function JobOrderGratuityPdf({
  payroll,
  signatories,
}: {
  payroll: GratuityPayroll;
  signatories: JobOrderSignatories;
}) {
  const pages: GratuityRow[][] = [];
  for (let i = 0; i < payroll.rows.length; i += GRATUITY_ROWS_PER_PAGE) {
    pages.push(payroll.rows.slice(i, i + GRATUITY_ROWS_PER_PAGE));
  }
  const accountant = signatories.payroll_accountant;

  return (
    <Document title={`${payroll.year} Service Gratuity Pay Payroll - Job Order`}>
      {pages.map((rows, pageIndex) => (
        <Page key={pageIndex} size="LEGAL" orientation="landscape" style={styles.page}>
          <Text style={styles.title}>JOB ORDER PAYROLL</Text>
          <Text style={styles.title}>OFFICE OF THE CITY MAYOR</Text>
          <Text style={styles.title}>GRATUITY PAY {payroll.year}</Text>

          <View style={styles.ack}>
            <Text style={styles.ackText} hyphenationCallback={noHyphens}>
              We Acknowledge receipt of the sum shown opposite our names as full
              compensation for services rendered for the period stated:
            </Text>
            <View style={{ alignItems: "flex-end" }}>
              <Text style={styles.accountantName}>{accountant.name}</Text>
              <Text style={styles.accountantPosition}>{accountant.position}</Text>
            </View>
          </View>

          <View style={styles.table}>
            <TableHead />
            {rows.map((r, i) => {
              const no = String(pageIndex * GRATUITY_ROWS_PER_PAGE + i + 1);
              return (
                <View key={r.id} style={styles.row}>
                  <Cell width={W.no}>{no}</Cell>
                  <Cell width={W.name} align="left">{r.full_name}</Cell>
                  {/* The registry has no designation; the Daily Wages form
                      prints the same constant. */}
                  <Cell width={W.designation}>JOB ORDER</Cell>
                  <Cell width={W.date}>{date(r.employed_from)}</Cell>
                  <Cell width={W.date}>
                    {r.employed_to === `${payroll.year}-12-31`
                      ? "Present"
                      : date(r.employed_to)}
                  </Cell>
                  <Cell width={W.monthly_rate} align="right">{money(r.monthly_rate)}</Cell>
                  <Cell width={W.gratuity} align="right">{money(r.gratuity)}</Cell>
                  <Cell width={W.tax} align="right">{money(r.tax)}</Cell>
                  <Cell width={W.net} align="right">{money(r.net)}</Cell>
                  <Cell width={W.no}>{no}</Cell>
                  <Cell width={W.signature} />
                </View>
              );
            })}
            <TotalRow label="Sub Total" totals={sumGratuity(rows)} />
            {pageIndex === pages.length - 1 && (
              <TotalRow label="Grand Total" totals={payroll.totals} />
            )}
          </View>

          <View style={styles.signatories} wrap={false}>
            <Signatory
              certification="CERTIFIED: Service have been duly rendered as stated:"
              person={signatories.city_mayor}
            />
            <Signatory
              certification="CERTIFIED: Funds available in the amount of P"
              person={signatories.payroll_treasurer}
            />
            <Signatory
              certification="CERTIFIED: Each employee whose name appears above has been paid the amount indicated opposite his/her name."
              person={signatories.city_administrator}
            />
          </View>
          <Text
            style={styles.pageNumber}
            fixed
            render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`}
          />
        </Page>
      ))}
    </Document>
  );
}
