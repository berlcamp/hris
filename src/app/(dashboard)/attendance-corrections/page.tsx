import Link from "next/link";
import { redirect } from "next/navigation";
import { CircleDashed, Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/tables/data-table";
import { attendanceCorrectionColumns } from "@/components/tables/columns/attendance-correction-columns";
import { getCurrentUser } from "@/lib/actions/auth-actions";
import { getDepartments } from "@/lib/actions/user-actions";
import { listCorrectionRequests } from "@/lib/actions/attendance-correction-actions";
import {
  canDirectApplyAttendanceCorrection,
  canFileAttendanceCorrection,
  canOpenAttendanceCorrections,
  canReviewAttendanceCorrection,
} from "@/lib/auth-helpers";

export default async function AttendanceCorrectionsPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const canRequest = canFileAttendanceCorrection(user);
  const isReviewer = canReviewAttendanceCorrection(user.roles);
  const isDirect = canDirectApplyAttendanceCorrection(user.roles);
  // Every side of the workflow shares this route — filers, reviewers, and the
  // read-only viewers who only watch their department's queue. Anyone on none
  // of them has no business here. listCorrectionRequests throws for them
  // anyway — this just turns that into a redirect instead of an error page.
  if (!canOpenAttendanceCorrections(user)) redirect("/dashboard");

  const requests = await listCorrectionRequests();

  // Reviewers work a queue, so live requests come first regardless of age;
  // within each bucket the action's `requested_at DESC` ordering stands.
  // Requesters are tracking their own filings, so newest-first is right for
  // them and the list is left as returned.
  //
  // Drafts go on top for everyone — the caller's own and, for a Department
  // Admin, every draft in their department: work not yet submitted.
  const LIVE = ["pending", "needs_rebase"];
  const drafts = requests.filter((r) => r.status === "draft");
  const filed = requests.filter((r) => r.status !== "draft");
  const rows = [
    ...drafts,
    ...(isReviewer
      ? [
          ...filed.filter((r) => LIVE.includes(r.status)),
          ...filed.filter((r) => !LIVE.includes(r.status)),
        ]
      : filed),
  ];

  const liveCount = requests.filter((r) => LIVE.includes(r.status)).length;

  // Only the cross-department roles — reviewers, and the direct-apply OCM Admin
  // reading back its own filings — see more than one department, so the filter
  // would be a single-option no-op for a department requester. isDirect is the
  // superset (reviewers are all direct-apply), so it alone is the test.
  const departments = isDirect ? await getDepartments() : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">
            Attendance Corrections
          </h1>
          <p className="text-sm text-muted-foreground mt-1">
            {isReviewer
              ? "Review the correction requests filed to the DTR. Nothing reaches the DTR until it is approved."
              : "File corrections to attendance. Save a draft to finish later; a submitted request reaches the DTR once HR / the DTR Manager approves it."}
          </p>
        </div>
        {canRequest && (
          <div className="flex flex-wrap gap-2">
            <Link href="/attendance-corrections/unsettled">
              <Button size="sm" variant="outline">
                <CircleDashed className="h-4 w-4" />
                Unsettled Days
              </Button>
            </Link>
            <Link href="/attendance-corrections/new">
              <Button size="sm">
                <Plus className="h-4 w-4" />
                New Request
              </Button>
            </Link>
          </div>
        )}
      </div>

      {isReviewer && liveCount > 0 && (
        <p className="text-sm text-muted-foreground">
          <span className="font-medium text-foreground">{liveCount}</span>{" "}
          {liveCount === 1 ? "request is" : "requests are"} waiting for review.
        </p>
      )}

      <DataTable
        columns={attendanceCorrectionColumns}
        data={rows}
        initialColumnVisibility={{ department: false }}
        searchableColumns={[{ id: "employee", title: "employee" }]}
        filterableColumns={[
          {
            id: "status",
            title: "Status",
            options: [
              { label: "Draft", value: "draft" },
              { label: "Pending", value: "pending" },
              { label: "Needs update", value: "needs_rebase" },
              { label: "Approved", value: "approved" },
              { label: "Rejected", value: "rejected" },
              { label: "Withdrawn", value: "cancelled" },
            ],
          },
          ...(isDirect
            ? [
                {
                  id: "department",
                  title: "Department",
                  options: departments.map((d) => ({
                    label: d.code ? `${d.code} — ${d.name}` : d.name,
                    value: d.code ?? "",
                  })),
                },
              ]
            : []),
        ]}
      />
    </div>
  );
}
