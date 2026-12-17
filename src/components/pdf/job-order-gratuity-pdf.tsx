import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";

import {
  GRATUITY_ROWS_PER_PAGE,
  sumGratuity,
  type GratuityAmounts,
  type GratuityPayroll,
  type GratuityRow,
} from "@/lib/job-order-gratuity";
import type { JobOrderSignatories } from "@/lib/job-order-signatories";

/**
 * Gratuity Pay & Wage Premium payroll for Job Order personnel, legal landscape.
 *
 * Laid out after the city's 2025 Contract of Service "Gratuity Pay & Wage
 * Premium" payroll. The names come from Job Orders → Signatories. `withAtm`
 * adds the LandBank ATM savings account number as the last column.
 */

const LINE = 0.75;
const BORDER = { borderColor: "#000", borderStyle: "solid" } as const;

const styles = StyleSheet.create({
  page: {
    paddingTop: 20,
    paddingBottom: 24,
    paddingHorizontal: 22,
    fontFamily: "Helvetica",
    fontSize: 8.5,
    color: "#000",
  },
  title: {
    fontFamily: "Helvetica-Bold",
    fontSize: 11.5,
    textAlign: "center",
    textDecoration: "underline",
    lineHeight: 1.25,
  },
  ack: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "flex-end",
    marginBottom: 5,
  },
  ackText: { fontFamily: "Helvetica-Bold", fontSize: 7.5 },
  accountant: { width: 220, alignItems: "center", marginBottom: 8 },
  accountantName: {
    fontFamily: "Helvetica-Bold",
    fontSize: 9,
    textDecoration: "underline",
  },
  table: { ...BORDER, borderTopWidth: LINE, borderLeftWidth: LINE },
  // Fixed, not minimum, heights: 21 rows, both totals and the signatories fit
  // the sheet, so the signatories can never land on a page of their own.
  headRow: { flexDirection: "row", height: 28 },
  row: { flexDirection: "row", height: 14.5 },
  totalRow: { flexDirection: "row", height: 14.5, fontFamily: "Helvetica-Bold" },
  cell: {
    ...BORDER,
    borderRightWidth: LINE,
    borderBottomWidth: LINE,
    paddingHorizontal: 3,
    justifyContent: "center",
  },
  headText: { fontFamily: "Helvetica-Bold", fontSize: 8, textAlign: "center" },
  // Three lines of 7pt fit the 28pt head row; 8pt would need four.
  atmHeadText: { fontFamily: "Helvetica-Bold", fontSize: 7, textAlign: "center" },
  // fontSize is repeated here on purpose: lineHeight resolves against this
  // style's own size (default 18), and maxLines then drops text that overflows.
  bodyText: { fontSize: 8.5, lineHeight: 1.05, maxLines: 1, textOverflow: "ellipsis" },
  pesoCell: { flexDirection: "row", justifyContent: "space-between" },
  signatories: {
    flexDirection: "row",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    marginTop: 6,
  },
  signatoryColumn: { width: 250 },
  signature: {
    ...BORDER,
    borderBottomWidth: LINE,
    fontFamily: "Helvetica-Bold",
    textAlign: "center",
    paddingBottom: 2,
  },
  signatoryPosition: {
    fontFamily: "Helvetica-Oblique",
    fontSize: 8,
    textAlign: "center",
    marginTop: 1,
  },
  fundsLine: { flexDirection: "row", marginTop: 7 },
  fundsBlank: { ...BORDER, borderBottomWidth: LINE, flexGrow: 1 },
  pageNumber: { position: "absolute", bottom: 10, right: 22, fontSize: 7.5 },
});

type Align = "left" | "center" | "right";

/** Wrap between words only; the default hyphenates names. */
const noHyphens = (word: string) => [word];

const money = (n: number) =>
  n.toLocaleString("en-PH", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/** "2026-03-05" → "3/5/2026". */
const date = (iso: string) => {
  const [y, m, d] = iso.split("-").map(Number);
  return `${m}/${d}/${y}`;
};

type Widths = Record<
  | "no"
  | "name"
  | "designation"
  | "date"
  | "daily_rate"
  | "accrued"
  | "gratuity"
  | "wage_premium"
  | "blank"
  | "net"
  | "cash"
  | "signature"
  | "atm",
  number
>;

// Points; with the table's left border these fill the 964pt between margins.
const WITHOUT_ATM: Widths = {
  no: 24,
  name: 150,
  designation: 72,
  date: 50,
  daily_rate: 70,
  accrued: 76,
  gratuity: 76,
  wage_premium: 76,
  blank: 26,
  net: 76,
  cash: 56,
  signature: 137,
  atm: 0,
};

/** The ATM column's 88pt comes out of the text and blank columns. */
const WITH_ATM: Widths = {
  ...WITHOUT_ATM,
  name: 140,
  designation: 60,
  daily_rate: 60,
  blank: 20,
  cash: 50,
  signature: 93,
  atm: 88,
};

function HeadCell({ width, children }: { width: number; children?: string }) {
  return (
    <View style={[styles.cell, { width }]}>
      <Text style={styles.headText} hyphenationCallback={noHyphens}>
        {children ?? ""}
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

/** An amount, with the form's "P" at the left edge of first and total rows. */
function Money({ width, value, peso }: { width: number; value: number; peso: boolean }) {
  return (
    <View style={[styles.cell, { width }]}>
      <View style={styles.pesoCell}>
        <Text style={styles.bodyText}>{peso ? "P" : ""}</Text>
        <Text style={styles.bodyText}>{money(value)}</Text>
      </View>
    </View>
  );
}

function TableHead({ W, withAtm }: { W: Widths; withAtm: boolean }) {
  return (
    <View style={styles.headRow}>
      <HeadCell width={W.no}>No.</HeadCell>
      <HeadCell width={W.name}>NAME</HeadCell>
      <HeadCell width={W.designation}>Designation</HeadCell>
      <HeadCell width={W.date * 2}>Start of Employment</HeadCell>
      <HeadCell width={W.daily_rate}>Daily Rate</HeadCell>
      <HeadCell width={W.accrued}>Amount Accrued</HeadCell>
      <HeadCell width={W.gratuity}>Gratuity Pay</HeadCell>
      <HeadCell width={W.wage_premium}>Wage Premium</HeadCell>
      <HeadCell width={W.blank} />
      <HeadCell width={W.net}>Net Amount Due</HeadCell>
      <HeadCell width={W.cash}>Amount Paid in Cash</HeadCell>
      <HeadCell width={W.no}>No.</HeadCell>
      <HeadCell width={W.signature}>Signature of PAYEE</HeadCell>
      {withAtm && (
        <View style={[styles.cell, { width: W.atm }]}>
          <Text style={styles.atmHeadText} hyphenationCallback={noHyphens}>
            LANDBANK ATM SAVINGS ACCT. NUMBER
          </Text>
        </View>
      )}
    </View>
  );
}

/** The amount columns, shared by employee and total rows. */
function AmountCells({
  W,
  amounts,
  peso,
}: {
  W: Widths;
  amounts: GratuityAmounts;
  peso: boolean;
}) {
  return (
    <>
      <Money width={W.accrued} value={amounts.accrued} peso={peso} />
      {/* Blank, not 0.00, for someone who separated during the year. */}
      {amounts.gratuity > 0 ? (
        <Money width={W.gratuity} value={amounts.gratuity} peso={peso} />
      ) : (
        <Cell width={W.gratuity} />
      )}
      <Money width={W.wage_premium} value={amounts.wage_premium} peso={peso} />
      <Cell width={W.blank} />
      <Money width={W.net} value={amounts.net} peso={peso} />
      <Cell width={W.cash} />
    </>
  );
}

function TotalRow({
  W,
  withAtm,
  label,
  totals,
}: {
  W: Widths;
  withAtm: boolean;
  label: string;
  totals: GratuityAmounts;
}) {
  return (
    <View style={styles.totalRow}>
      <Cell width={W.no} />
      <Cell width={W.name} align="left">{label}</Cell>
      <Cell width={W.designation} />
      <Cell width={W.date} />
      <Cell width={W.date} />
      <Cell width={W.daily_rate} />
      <AmountCells W={W} amounts={totals} peso />
      <Cell width={W.no} />
      <Cell width={W.signature} />
      {withAtm && <Cell width={W.atm} />}
    </View>
  );
}

function Signature({
  name,
  position,
  space,
}: {
  name: string;
  position: string;
  /** Room above the line for the signature itself. */
  space: number;
}) {
  return (
    <View style={{ marginTop: space }}>
      <Text style={styles.signature}>{name}</Text>
      <Text style={styles.signatoryPosition}>{position}</Text>
    </View>
  );
}

export function JobOrderGratuityPdf({
  payroll,
  signatories,
  withAtm,
}: {
  payroll: GratuityPayroll;
  signatories: JobOrderSignatories;
  withAtm: boolean;
}) {
  const W = withAtm ? WITH_ATM : WITHOUT_ATM;
  const pages: GratuityRow[][] = [];
  for (let i = 0; i < payroll.rows.length; i += GRATUITY_ROWS_PER_PAGE) {
    pages.push(payroll.rows.slice(i, i + GRATUITY_ROWS_PER_PAGE));
  }
  const {
    city_mayor: mayor,
    payroll_accountant: accountant,
    payroll_treasurer: treasurer,
  } = signatories;

  return (
    <Document title={`${payroll.year} Gratuity Pay & Wage Premium Payroll - Job Order`}>
      {pages.map((rows, pageIndex) => (
        <Page key={pageIndex} size="LEGAL" orientation="landscape" style={styles.page}>
          <Text style={styles.title}>JOB ORDER PAYROLL</Text>
          <Text style={styles.title}>OFFICE OF THE CITY MAYOR LGU-OZAMIZ CITY</Text>
          <Text style={[styles.title, { marginTop: 8 }]}>
            {`GRATUITY PAY & WAGE PREMIUM ${payroll.year}`}
          </Text>

          <View style={styles.ack}>
            <Text style={styles.ackText} hyphenationCallback={noHyphens}>
              We acknowledge receipt of the sum shown opposite our names as full
              compensation for services rendered for the period stated:
            </Text>
            <View style={styles.accountant}>
              <Text style={styles.accountantName}>{accountant.name}</Text>
              <Text>{accountant.position}</Text>
            </View>
          </View>

          <View style={styles.table}>
            <TableHead W={W} withAtm={withAtm} />
            {rows.map((r, i) => {
              const no = String(pageIndex * GRATUITY_ROWS_PER_PAGE + i + 1);
              return (
                <View key={r.id} style={styles.row}>
                  <Cell width={W.no}>{no}</Cell>
                  <Cell width={W.name} align="left">{r.full_name}</Cell>
                  {/* The registry has no designation; the Daily Wages form
                      prints the same constant. */}
                  <Cell width={W.designation}>JOB ORDER</Cell>
                  <Cell width={W.date} align="right">{date(r.employed_from)}</Cell>
                  <Cell width={W.date} align="left">
                    {r.present ? "Present" : date(r.employed_to)}
                  </Cell>
                  <Money width={W.daily_rate} value={r.daily_rate} peso={i === 0} />
                  <AmountCells W={W} amounts={r} peso={i === 0} />
                  <Cell width={W.no}>{no}</Cell>
                  <Cell width={W.signature} />
                  {withAtm && (
                    <Cell width={W.atm}>{r.landbank_account_number ?? ""}</Cell>
                  )}
                </View>
              );
            })}
            <TotalRow W={W} withAtm={withAtm} label="TOTAL" totals={sumGratuity(rows)} />
            {pageIndex === pages.length - 1 && (
              <TotalRow
                W={W}
                withAtm={withAtm}
                label="GRAND TOTAL"
                totals={payroll.totals}
              />
            )}
          </View>

          <View style={styles.signatories} wrap={false}>
            <View style={styles.signatoryColumn}>
              <Text>CERTIFIED: Services have been duly rendered as stated</Text>
              <Signature name={mayor.name} position={mayor.position} space={12} />
              <View style={styles.fundsLine}>
                <Text>CERTIFIED: Funds available in the amount of P</Text>
                <View style={styles.fundsBlank} />
              </View>
              <Signature
                name={treasurer.name}
                position="(Name & Signature of Treasurer)"
                space={14}
              />
            </View>
            <View style={styles.signatoryColumn}>
              <Text>Approved for Payment:</Text>
              <Signature name={mayor.name} position={mayor.position} space={12} />
              <Text style={{ marginTop: 5 }} hyphenationCallback={noHyphens}>
                CERTIFIED: Each employee whose name appears above has been paid the
                amount indicated opposite his/her name
              </Text>
              <Signature name=" " position="Disbursing Officer" space={6} />
            </View>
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
