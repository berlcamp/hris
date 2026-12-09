"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import {
  overrideApprovedLeaveDaysWithPay,
  type PreProvisionLeaveRow,
} from "@/lib/actions/leave-actions";

const fmt = (n: number) => String(parseFloat(n.toFixed(3)));

/** "Jan 4" from a `YYYY-MM-DD` date, without a timezone shift. */
function shortDate(d: string): string {
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  return `${months[Number(d.slice(5, 7)) - 1]} ${Number(d.slice(8, 10))}`;
}

/**
 * Leaves of `year` approved in the year before, against a projected balance,
 * whose paid days no longer match the real balance. Hidden when there are none.
 */
export function PreProvisionLeaveReview({
  year,
  rows,
}: {
  year: number;
  rows: PreProvisionLeaveRow[];
}) {
  const router = useRouter();
  const [busyId, setBusyId] = useState<string | null>(null);

  if (rows.length === 0) return null;

  const apply = async (row: PreProvisionLeaveRow) => {
    setBusyId(row.id);
    const result = await overrideApprovedLeaveDaysWithPay(
      row.id,
      row.supportedDaysWithPay,
      `Re-checked against the final ${year} balance (approved against a projected balance)`,
    );
    setBusyId(null);
    if ("error" in result && result.error) {
      toast.error(result.error);
      return;
    }
    toast.success(`${row.employeeName}: paid days set to ${fmt(row.supportedDaysWithPay)}.`);
    router.refresh();
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>Leaves approved before {year} credits were set up</CardTitle>
        <CardDescription>
          These {year} leaves were approved in {year - 1} against a projected balance.
          Their paid days no longer match the real {year} balance. Apply one at a
          time: the list is recalculated after each change, because leaves of the
          same employee share a balance.
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Employee</TableHead>
              <TableHead>Leave</TableHead>
              <TableHead>Dates</TableHead>
              <TableHead className="text-right">Applied</TableHead>
              <TableHead className="text-right">Paid now</TableHead>
              <TableHead className="text-right">Balance supports</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((row) => (
              <TableRow key={row.id}>
                <TableCell className="font-medium">{row.employeeName}</TableCell>
                <TableCell>
                  <Badge variant="outline">{row.leaveTypeCode}</Badge>
                </TableCell>
                <TableCell>
                  <Link href={`/leaves/${row.id}`} className="underline-offset-2 hover:underline">
                    {row.startDate === row.endDate
                      ? shortDate(row.startDate)
                      : `${shortDate(row.startDate)} – ${shortDate(row.endDate)}`}
                  </Link>
                </TableCell>
                <TableCell className="text-right">{fmt(row.daysApplied)}</TableCell>
                <TableCell className="text-right">{fmt(row.daysWithPay)}</TableCell>
                <TableCell className="text-right font-semibold">
                  {fmt(row.supportedDaysWithPay)}
                </TableCell>
                <TableCell className="text-right">
                  {row.needsManualReview ? (
                    <span className="text-xs text-amber-600 dark:text-amber-500">
                      {row.leaveTypeName} cannot be leave without pay — review manually
                    </span>
                  ) : (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={busyId !== null}
                      onClick={() => apply(row)}
                    >
                      {busyId === row.id && <Loader2 className="h-4 w-4 animate-spin" />}
                      Set paid days to {fmt(row.supportedDaysWithPay)}
                    </Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
