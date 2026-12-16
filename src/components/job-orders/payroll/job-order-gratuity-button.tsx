"use client";

import { useState } from "react";
import { Download, Loader2 } from "lucide-react";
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
import { getJobOrderGratuityPayroll } from "@/lib/actions/job-order-payroll-actions";
import { getJobOrderSignatories } from "@/lib/actions/job-order-signatory-actions";
import { GRATUITY_YEAR, type GratuityNote } from "@/lib/job-order-gratuity";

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

/**
 * Downloads the Gratuity Pay & Wage Premium payroll as a PDF. Nothing is stored: it
 * is computed from the roster on every click. Records with missing details are
 * listed afterwards: those left off, and those paid on a payroll-derived date.
 */
export function JobOrderGratuityButton() {
  const [loading, setLoading] = useState(false);
  const [skipped, setSkipped] = useState<GratuityNote[]>([]);
  const [estimated, setEstimated] = useState<GratuityNote[]>([]);
  const [reviewOpen, setReviewOpen] = useState(false);

  const handleGenerate = async () => {
    setLoading(true);
    try {
      const [{ payroll, error }, signatories] = await Promise.all([
        getJobOrderGratuityPayroll(),
        getJobOrderSignatories(),
      ]);
      if (error || !payroll) {
        toast.error(error ?? "Could not compute the gratuity payroll.");
        return;
      }

      if (payroll.rows.length === 0) {
        toast.error("No Job Order employee has gratuity pay or wage premium to compute.");
      } else {
        // Loaded on demand: the PDF renderer is large and most visits to this
        // page never need it.
        const [{ pdf }, { JobOrderGratuityPdf }] = await Promise.all([
          import("@react-pdf/renderer"),
          import("@/components/pdf/job-order-gratuity-pdf"),
        ]);
        const blob = await pdf(
          <JobOrderGratuityPdf payroll={payroll} signatories={signatories} />,
        ).toBlob();
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = `JO_Gratuity_Pay_Wage_Premium_Payroll_${payroll.year}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(
          `Generated gratuity pay and wage premium for ${payroll.rows.length} Job Order employees.`,
        );
      }

      setSkipped(payroll.skipped);
      setEstimated(payroll.estimated);
      setReviewOpen(payroll.skipped.length + payroll.estimated.length > 0);
    } catch {
      toast.error("Could not generate the gratuity payroll. Please try again.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Button size="sm" variant="outline" onClick={handleGenerate} disabled={loading}>
        {loading ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : (
          <Download className="h-4 w-4" />
        )}
        Generate {GRATUITY_YEAR} Gratuity Pay &amp; Wage Premium Payroll
      </Button>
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
