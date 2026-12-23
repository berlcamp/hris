import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";

import { Button } from "@/components/ui/button";
import { getCurrentUser } from "@/lib/actions/auth-actions";
import {
  getCorrectableEmployees,
  getCorrectionDraft,
  getCorrectionDraftDays,
  getCorrectionWindow,
} from "@/lib/actions/attendance-correction-actions";
import { getSchedules } from "@/lib/actions/schedule-actions";
import {
  canDirectApplyAttendanceCorrection,
  canFileAttendanceCorrection,
} from "@/lib/auth-helpers";
import {
  CorrectionRequestForm,
  type CorrectionFormDraft,
} from "@/components/attendance-corrections/correction-request-form";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

export default async function NewCorrectionRequestPage({
  searchParams,
}: {
  searchParams: Promise<{ employee?: string; date?: string; draft?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (!canFileAttendanceCorrection(user)) {
    redirect("/attendance-corrections");
  }
  // Prefill for "Correct entry" on the attendance table, which used to open the
  // single-entry form. Keeps that a one-click path. Validated here rather than
  // trusted: these only preselect a picker, and the actions re-authorise the
  // employee independently, but a bad date would put the grid in a broken state.
  const { employee, date, draft: draftId } = await searchParams;
  const prefill = {
    employeeId: employee ?? null,
    date: date && ISO_DATE.test(date) ? date : null,
  };
  // Every filing waits for a reviewer. The roles that used to apply on save
  // (HR / DTR / OCM) may still submit without a supporting document. Passed
  // down only so the form can say so — the actions re-derive it from the role.
  const proofOptional = canDirectApplyAttendanceCorrection(user.roles);

  // Picking up a saved draft. Its filer and its department's admins get it
  // back; anyone else, or a draft already submitted, lands on the list.
  let draft: CorrectionFormDraft | null = null;
  let draftKey = "new";
  if (draftId) {
    const saved = await getCorrectionDraft(draftId);
    if (!saved) redirect("/attendance-corrections");
    const { request } = saved;
    // Loaded fresh, so the grid shows the days as they are now. Null if the
    // range has since fallen outside the correction window: the form then
    // asks for Load days, which says why.
    const days = await getCorrectionDraftDays(
      request.employee_id,
      request.date_from,
      request.date_to,
    ).catch(() => null);
    draft = {
      id: request.id,
      employeeId: request.employee_id,
      dateFrom: request.date_from,
      dateTo: request.date_to,
      reason: request.reason,
      items: saved.items,
      proofs: saved.proofs.map((p, i) => ({
        path: p.path,
        filename: p.filename,
        mime: p.mime,
        thumbUrl: p.url,
        href: `/attendance-corrections/${request.id}/proof/${i}`,
      })),
      days,
      isAuthor: saved.isAuthor,
    };
    // A new save changes updated_at, which remounts the form from what was
    // stored — see handleSave.
    draftKey = `${request.id}:${request.updated_at}`;
  }

  // Null for a direct-apply role — they have no date limit. For a department
  // admin it is the payroll months still being closed, derived from the server's
  // Manila clock so it cannot move with the filer's machine.
  const [employees, schedules, correctionWindow] = await Promise.all([
    getCorrectableEmployees(),
    getSchedules(),
    getCorrectionWindow(),
  ]);

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-3">
        <Link href="/attendance-corrections">
          <Button variant="ghost" size="icon-sm">
            <ArrowLeft className="h-4 w-4" />
          </Button>
        </Link>
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            {draft ? "Draft Correction Request" : "New Correction Request"}
          </h1>
          <p className="text-sm text-muted-foreground">
            Fix misread or incomplete attendance days. Save as a draft to
            finish later, or submit it for review — HR / the DTR Manager
            approves every request before anything reaches the DTR.
          </p>
        </div>
      </div>

      {employees.length === 0 ? (
        <div className="rounded-lg border border-dashed p-8 text-center">
          <p className="text-sm font-medium">
            No active employees are assigned or detailed to your department.
          </p>
          <p className="text-sm text-muted-foreground mt-1">
            Corrections are filed against the department that supervises the
            duty. If someone is missing here, ask HR to check their department —
            or their &ldquo;detailed to&rdquo; department, which takes
            precedence.
          </p>
        </div>
      ) : (
        <CorrectionRequestForm
          key={draftKey}
          employees={employees}
          schedules={schedules}
          proofOptional={proofOptional}
          correctionWindow={correctionWindow}
          prefill={prefill}
          draft={draft}
        />
      )}
    </div>
  );
}
