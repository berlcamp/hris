"use client";

import { useState } from "react";
import { Calculator, ChevronDown, Download, Landmark, Loader2, Users } from "lucide-react";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { getJobOrderGratuityPayroll } from "@/lib/actions/job-order-payroll-actions";
import { getJobOrderSignatories } from "@/lib/actions/job-order-signatory-actions";
import {
  GRATUITY_YEAR,
  splitGratuityPayroll,
  sumGratuity,
  type GratuityNote,
  type GratuityPayroll,
} from "@/lib/job-order-gratuity";

function NoteList({
  title,
  description,
  notes,
}: {
  title: string;
  description: string;
  notes: GratuityNote[];
}) {
  if (notes.length === 0) return null;
  return (
    <section className="space-y-2">
      <div>
        <h3 className="text-sm font-medium">
          {title} ({notes.length})
        </h3>
        <p className="text-muted-foreground text-xs">{description}</p>
      </div>
      <ul className="divide-y rounded-md border text-sm">
        {notes.map((n) => (
          <li key={n.id} className="flex justify-between gap-4 px-3 py-2">
            <span className="font-medium">{n.full_name}</span>
            <span className="text-muted-foreground text-right">{n.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

type GratuityDocument = "payroll" | "second" | "separate" | "summary" | "secondSummary";

const FILE_LABEL: Record<GratuityDocument, string> = {
  payroll: "Payroll",
  second: "Payroll_LandBank_List_2",
  separate: "Payroll_Separate_List",
  summary: "Computation_Summary",
  secondSummary: "Computation_Summary_LandBank_List_2",
};

const TOAST_LABEL: Record<GratuityDocument, string> = {
  payroll: "payroll",
  second: "second LandBank payroll",
  separate: "separate-list payroll",
  summary: "computation summary",
  secondSummary: "List 2 computation summary",
};

const MENU: { kind: GratuityDocument; label: string; icon: typeof Download; title?: string }[] = [
  { kind: "payroll", label: "Payroll (with LandBank)", icon: Download },
  {
    kind: "second",
    label: "Payroll (with LandBank) – List 2",
    icon: Landmark,
    title: "Quirante, Malinis and Lumapas, printed with the LandBank column",
  },
  {
    kind: "separate",
    label: "Payroll (Separate List)",
    icon: Users,
    title: "Separated Job Orders and the listed exceptions, printed without the LandBank column",
  },
  { kind: "summary", label: "Computation Summary", icon: Calculator },
  { kind: "secondSummary", label: "Computation Summary – List 2", icon: Calculator },
];

/**
 * Downloads the Gratuity Pay & Wage Premium payroll, or the summary of how its
 * amounts were computed, as a PDF. Nothing is stored: all are computed from
 * the roster on every click. The main payroll prints LandBank account numbers
 * and holds only people still employed ("Present"), less
 * GRATUITY_SECOND_LANDBANK_PAYROLL_IDS, who get a LandBank payroll of their
 * own; those who separated during the year and GRATUITY_SEPARATE_PAYROLL_IDS
 * get a payroll without that column. The summary has a section for each
 * payroll. Records with missing
 * details are listed afterwards: those left off, and those paid on a
 * payroll-derived date.
 */
/** The rows and review notes of two parts, for a document that covers both. */
function mergeParts(a: GratuityPayroll, b: GratuityPayroll) {
  const rows = [...a.rows, ...b.rows];
  return {
    rows,
    skipped: [...a.skipped, ...b.skipped],
    estimated: [...a.estimated, ...b.estimated],
    totals: sumGratuity(rows),
  };
}

export function JobOrderGratuityButton() {
  const [loading, setLoading] = useState<GratuityDocument | null>(null);
  const [skipped, setSkipped] = useState<GratuityNote[]>([]);
  const [estimated, setEstimated] = useState<GratuityNote[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);

  const handleGenerate = async (kind: GratuityDocument) => {
    setLoading(kind);
    try {
      const [{ payroll: everyone, error }, signatories] = await Promise.all([
        getJobOrderGratuityPayroll(),
        getJobOrderSignatories(),
      ]);
      if (error || !everyone) {
        toast.error(error ?? "Could not compute the gratuity payroll.");
        return;
      }
      const { main, separate, second } = splitGratuityPayroll(everyone);
      const payroll =
        kind === "payroll"
          ? main
          : kind === "second"
            ? second
            : kind === "separate"
              ? separate
              : kind === "secondSummary"
                ? second
                : // The main summary covers the main and separate payrolls;
                  // List 2 has a summary of its own.
                  { ...everyone, ...mergeParts(main, separate) };

      if (payroll.rows.length === 0) {
        toast.error("No Job Order employee has gratuity pay or wage premium to compute.");
      } else {
        // Loaded on demand: the PDF renderer is large and most visits to this
        // page never need it.
        const { pdf } = await import("@react-pdf/renderer");
        let blob: Blob;
        if (kind !== "summary" && kind !== "secondSummary") {
          const { JobOrderGratuityPdf } = await import(
            "@/components/pdf/job-order-gratuity-pdf"
          );
          blob = await pdf(
            <JobOrderGratuityPdf
              payroll={payroll}
              signatories={signatories}
              withAtm={kind !== "separate"}
            />,
          ).toBlob();
        } else {
          const { JobOrderGratuitySummaryPdf } = await import(
            "@/components/pdf/job-order-gratuity-summary-pdf"
          );
          blob = await pdf(
            <JobOrderGratuitySummaryPdf
              year={everyone.year}
              sections={
                kind === "secondSummary"
                  ? [{ label: "PAYROLL WITH LANDBANK ATM ACCOUNT (LIST 2)", payroll: second }]
                  : [
                      { label: "PAYROLL WITH LANDBANK ATM ACCOUNT", payroll: main },
                      { label: "PAYROLL WITHOUT LANDBANK ATM ACCOUNT", payroll: separate },
                    ]
              }
            />,
          ).toBlob();
        }
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `JO_Gratuity_Pay_Wage_Premium_${FILE_LABEL[kind]}_${payroll.year}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(
          `Generated the ${TOAST_LABEL[kind]} for ${payroll.rows.length} Job Order employees.`,
        );
      }

      setSkipped(payroll.skipped);
      setEstimated(payroll.estimated);
      setReviewOpen(payroll.skipped.length + payroll.estimated.length > 0);
    } catch {
      toast.error("Could not generate the gratuity payroll. Please try again.");
    } finally {
      setLoading(null);
    }
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button size="sm" variant="outline" disabled={loading !== null} />}
        >
          {loading ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Download className="h-4 w-4" />
          )}
          {GRATUITY_YEAR} Gratuity Pay &amp; Wage Premium
          <ChevronDown className="h-4 w-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-auto min-w-64">
          <DropdownMenuGroup>
            <DropdownMenuLabel>{GRATUITY_YEAR} Gratuity Pay &amp; Wage Premium</DropdownMenuLabel>
            {MENU.slice(0, 3).map(({ kind, label, icon: Icon, title }) => (
              <DropdownMenuItem key={kind} title={title} onClick={() => handleGenerate(kind)}>
                <Icon className="h-4 w-4" />
                {label}
              </DropdownMenuItem>
            ))}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          {MENU.slice(3).map(({ kind, label, icon: Icon }) => (
            <DropdownMenuItem key={kind} onClick={() => handleGenerate(kind)}>
              <Icon className="h-4 w-4" />
              {label}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      <Dialog open={reviewOpen} onOpenChange={setReviewOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Records to review</DialogTitle>
            <DialogDescription>
              Complete these dates in JO Employees, then generate again.
            </DialogDescription>
          </DialogHeader>
          <div className="max-h-[60vh] space-y-4 overflow-y-auto">
            <NoteList
              title="Not included in the payroll"
              description="Missing details the computation needs."
              notes={skipped}
            />
            <NoteList
              title="Included using payroll dates"
              description="The roster has no date, so the first or last payroll period worked was used."
              notes={estimated}
            />
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setReviewOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
