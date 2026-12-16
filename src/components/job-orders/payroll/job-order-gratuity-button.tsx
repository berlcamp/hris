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
import { GRATUITY_YEAR, type GratuitySkipped } from "@/lib/job-order-gratuity";

/**
 * Downloads the Service Gratuity Pay payroll as a PDF. Nothing is stored: it
 * is computed from the roster on every click. Anyone whose record lacks a date
 * or rate is left off the PDF, so they are listed afterwards to be fixed.
 */
export function JobOrderGratuityButton() {
  const [loading, setLoading] = useState(false);
  const [skipped, setSkipped] = useState<GratuitySkipped[]>([]);
  const [skippedOpen, setSkippedOpen] = useState(false);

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
        toast.error("No Job Order employee has gratuity pay to compute.");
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
        a.download = `JO_Service_Gratuity_Pay_Payroll_${payroll.year}.pdf`;
        a.click();
        URL.revokeObjectURL(url);
        toast.success(
          `Generated gratuity pay for ${payroll.rows.length} Job Order employees.`,
        );
      }

      setSkipped(payroll.skipped);
      setSkippedOpen(payroll.skipped.length > 0);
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
        Generate {GRATUITY_YEAR} Service Gratuity Pay Payroll
      </Button>
      <Dialog open={skippedOpen} onOpenChange={setSkippedOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>Not included in the payroll ({skipped.length})</DialogTitle>
            <DialogDescription>
              These records are missing details the computation needs. Complete
              them in JO Employees, then generate again.
            </DialogDescription>
          </DialogHeader>
          <ul className="max-h-[50vh] divide-y overflow-y-auto rounded-md border text-sm">
            {skipped.map((s) => (
              <li key={s.id} className="flex justify-between gap-4 px-3 py-2">
                <span className="font-medium">{s.full_name}</span>
                <span className="text-muted-foreground text-right">{s.reason}</span>
              </li>
            ))}
          </ul>
          <DialogFooter>
            <Button variant="outline" onClick={() => setSkippedOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
