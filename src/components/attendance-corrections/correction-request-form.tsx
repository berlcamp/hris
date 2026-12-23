"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import {
  Loader2,
  AlertTriangle,
  Lock,
  CalendarPlus,
  Check,
  ChevronsUpDown,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import {
  createCorrectionRequest,
  createProofUploadTicket,
  deleteCorrectionDraft,
  getCorrectionDraftDays,
  saveCorrectionDraft,
  type CorrectableEmployee,
  type CorrectionDraftDay,
  type CorrectionItemRow,
  type CorrectionProofRef,
} from "@/lib/actions/attendance-correction-actions";
import { createClient } from "@/lib/supabase/client";
import { MAX_PROOF_FILES, PROOF_BUCKET } from "@/lib/attendance-proof";
import {
  ProofPicker,
  type PickedProof,
  type SavedProof,
} from "@/components/attendance-corrections/proof-picker";
import { commandSubstringFilter } from "@/lib/command-filter";
import { employeeSearchKeywords } from "@/lib/employee-name-match";
import type { ScheduleRow } from "@/lib/actions/schedule-actions";
import { reasonOnDay } from "@/lib/schedule-resolver";
import type { CorrectionItemFormValues } from "@/lib/validations/attendance-correction-schema";
import {
  isBlankCreateItem,
  trailingDaysNeedingDisposition,
  weekendReasonFor,
  type TrailingDraft,
} from "@/lib/attendance-corrections";
import {
  NO_REASON,
  foldBreakSlots,
  scheduleHoursLabel,
  scheduleOptions,
  setSlotReason,
  settleAbsentPairs,
  type SlotName,
} from "@/lib/correction-draft";
import {
  hasBreak,
  DEFAULT_SCHEDULE,
  type ScheduleLike,
} from "@/lib/attendance-schedule";
import { buildAttendanceRecord, dayReasonFor } from "@/lib/attendance-record";
import {
  correctionWindowError,
  describeCorrectionWindow,
  isDateInCorrectionWindow,
  type CorrectionWindow,
} from "@/lib/correction-window";
import {
  CORRECTION_REASONS,
  NO_TIME_REASON_LABELS,
  type CorrectionReason,
} from "@/lib/constants";
import { formatManilaShortDate } from "@/lib/format-date";
import { cn } from "@/lib/utils";

// Sentinel value for the schedule Select — base-ui Select cannot hold null, and
// "" is reserved for its own empty state. See NO_REASON for the slot Selects.
const INHERIT = "__inherit__";

// Indexed by CorrectionDraftDay.day_of_week, which the server computes so the
// weekday shown never depends on the browser's timezone.
const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

const inheritOption = (s: ScheduleLike) => ({
  value: INHERIT,
  label: `Default (${scheduleHoursLabel(s)})`,
});

interface DayDraft {
  include: boolean;
  scheduleId: string;
  time_in_am: string;
  time_out_am: string;
  time_in_pm: string;
  time_out_pm: string;
  reason_in_am: string;
  reason_out_am: string;
  reason_in_pm: string;
  reason_out_pm: string;
}

function draftFor(day: CorrectionDraftDay): DayDraft {
  // A day the schedule calendar sets to OFF defaults every slot to OFF, and any
  // other weekend day with no punches at all to SATURDAY / SUNDAY, so it reads as a rest day rather than an absence
  // (buildAttendanceRecord clears is_absent whenever any reason is set). Only
  // when the day is genuinely blank: if the employee punched, those times are
  // the point of the correction and must not be papered over with a label.
  const blank =
    !day.time_in_am && !day.time_out_am && !day.time_in_pm && !day.time_out_pm;
  // A weekend the calendar rosters as a workday gets no default.
  const dayDefault = day.off
    ? "off"
    : day.rest_day
      ? weekendReasonFor(day.date)
      : null;
  const fallback = (blank && dayDefault) || NO_REASON;

  // A slot holds a time or a reason. A row saved before that rule can carry both;
  // the reason wins because it is what the DTR already prints for that slot.
  const reasonInAm = reasonOnDay(day.time_in_am_reason, day.off) ?? fallback;
  const reasonOutAm = reasonOnDay(day.time_out_am_reason, day.off) ?? fallback;
  const reasonInPm = reasonOnDay(day.time_in_pm_reason, day.off) ?? fallback;
  const reasonOutPm = reasonOnDay(day.time_out_pm_reason, day.off) ?? fallback;
  const timeUnless = (reason: string, time: string | null) =>
    reason === NO_REASON ? (time ?? "") : "";

  return {
    // Unchecked by default: an included day writes an attendance row and locks
    // its date against further requests, so inclusion is an explicit act. The
    // "Include all" control covers the common whole-range case.
    include: false,
    scheduleId: day.schedule_id ?? INHERIT,
    time_in_am: timeUnless(reasonInAm, day.time_in_am),
    time_out_am: timeUnless(reasonOutAm, day.time_out_am),
    time_in_pm: timeUnless(reasonInPm, day.time_in_pm),
    time_out_pm: timeUnless(reasonOutPm, day.time_out_pm),
    reason_in_am: reasonInAm,
    reason_out_am: reasonOutAm,
    reason_in_pm: reasonInPm,
    reason_out_pm: reasonOutPm,
  };
}

// A saved draft's day. A draft stores only the days that were included, so it
// comes back included. A null pin is "Default": itemFor sends INHERIT as null.
function draftFromItem(item: CorrectionItemRow, off: boolean): DayDraft {
  const t = (v: string | null) => (v ? v.slice(0, 5) : "");
  return {
    include: true,
    scheduleId: item.proposed_schedule_id ?? INHERIT,
    time_in_am: t(item.proposed_time_in_am),
    time_out_am: t(item.proposed_time_out_am),
    time_in_pm: t(item.proposed_time_in_pm),
    time_out_pm: t(item.proposed_time_out_pm),
    reason_in_am: reasonOnDay(item.proposed_in_am_reason, off) ?? NO_REASON,
    reason_out_am: reasonOnDay(item.proposed_out_am_reason, off) ?? NO_REASON,
    reason_in_pm: reasonOnDay(item.proposed_in_pm_reason, off) ?? NO_REASON,
    reason_out_pm: reasonOnDay(item.proposed_out_pm_reason, off) ?? NO_REASON,
  };
}

// The grid for freshly loaded days, with a draft's saved days laid over them.
// The days themselves are always loaded fresh, so the attendance row ids and
// "before" values are current when the draft is submitted.
//
// A fresh day on a no-break schedule has its break-slot punches folded into
// IN 1 / OUT 2 here, so a stray arrival shows in the grid instead of being
// hidden and then dropped on save (see foldBreakSlots).
function gridFor(
  days: CorrectionDraftDay[],
  items: CorrectionItemRow[] = [],
  schedules: ScheduleRow[] = [],
): Record<string, DayDraft> {
  const saved = new Map(items.map((i) => [i.duty_date, i]));
  return Object.fromEntries(
    days.map((d) => {
      const item = saved.get(d.date);
      if (item) return [d.date, draftFromItem(item, d.off)];
      const fresh = draftFor(d);
      // As scheduleFor resolves it: a row pin first, then the calendar's day.
      const sched =
        (d.schedule_id ? schedules.find((s) => s.id === d.schedule_id) : null) ??
        d.day_schedule ??
        DEFAULT_SCHEDULE;
      return [d.date, hasBreak(sched) ? fresh : foldBreakSlots(fresh)];
    }),
  );
}

/** 1,234 minutes as "1,234m (20h 34m)"; under an hour as just "45m". */
function minutesLabel(m: number): string {
  const total = `${m.toLocaleString("en-US")}m`;
  if (m < 60) return total;
  const h = Math.floor(m / 60);
  const rest = m % 60;
  return `${total} (${h}h${rest ? ` ${rest}m` : ""})`;
}

interface RangeTally {
  late: number;
  ut: number;
  absent: number;
}

/** Late, UT and absences over every loaded date: now, and after this request. */
function RangeTotals({ totals }: { totals: { now: RangeTally; after: RangeTally } }) {
  const rows: [string, RangeTally][] = [
    ["Currently", totals.now],
    ["After corrections", totals.after],
  ];
  return (
    <div className="rounded-md border text-sm">
      <table className="w-full">
        <thead>
          <tr className="border-b text-left text-xs text-muted-foreground">
            <th className="px-3 py-2 font-medium">All dates</th>
            <th className="px-3 py-2 font-medium">Late</th>
            <th className="px-3 py-2 font-medium">Undertime</th>
            <th className="px-3 py-2 font-medium">Absent</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(([label, t], i) => (
            <tr
              key={label}
              className={cn(i === rows.length - 1 && "font-medium")}
            >
              <td className="px-3 py-2">{label}</td>
              <td className="px-3 py-2 tabular-nums">{minutesLabel(t.late)}</td>
              <td className="px-3 py-2 tabular-nums">{minutesLabel(t.ut)}</td>
              <td className="px-3 py-2 tabular-nums">
                {t.absent} {t.absent === 1 ? "day" : "days"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** A saved draft, as the form picks it up again. */
export interface CorrectionFormDraft {
  id: string;
  employeeId: string;
  dateFrom: string;
  dateTo: string;
  reason: string;
  items: CorrectionItemRow[];
  proofs: SavedProof[];
  /** The draft's range, loaded on the server; null if it could not be. */
  days: CorrectionDraftDay[] | null;
  /** Whether the caller saved this draft. Only its author may delete it. */
  isAuthor: boolean;
}

const nullIfBlank = (v: string) => (v.trim() === "" ? null : v.trim());
const nullIfSentinel = (v: string, sentinel: string) =>
  v === sentinel ? null : v;

// The reason sentinels come out of a Select whose only non-sentinel options are
// CORRECTION_REASONS, so the narrowing cast is safe — and the server
// re-validates through correctionRequestSchema regardless.
const asReason = (v: string) =>
  nullIfSentinel(v, NO_REASON) as CorrectionReason | null;

// CORRECTION_REASONS is a subset of NO_TIME_REASONS (it drops 'holiday'), so
// the existing DTR labels apply unchanged. The first option is the slot's other
// state: no reason, so it takes a time.
const REASON_ITEMS: { value: string; label: string }[] = [
  { value: NO_REASON, label: "Set time" },
  ...CORRECTION_REASONS.map((r) => ({
    value: r,
    label: NO_TIME_REASON_LABELS[r],
  })),
];

export function CorrectionRequestForm({
  employees,
  schedules,
  proofOptional = false,
  correctionWindow = null,
  prefill,
  draft = null,
}: {
  employees: CorrectableEmployee[];
  schedules: ScheduleRow[];
  /** HR / DTR / OCM may submit without a supporting document. Presentational
   *  only — the actions re-derive this from the caller's role. */
  proofOptional?: boolean;
  /** The payroll months a department may still correct, or null for a role with
   *  no date limit. Computed on the server from the Manila clock — the browser's
   *  own clock never decides this. Presentational, like proofOptional: both
   *  server actions re-derive the window and refuse anything outside it. */
  correctionWindow?: CorrectionWindow | null;
  /** Preselects employee and date, for the "Correct entry" action on the
   *  attendance table. Server-validated; only preselects, never authorises. */
  prefill?: { employeeId: string | null; date: string | null };
  /** Set when picking up a saved draft. */
  draft?: CorrectionFormDraft | null;
}) {
  const router = useRouter();
  const [empOpen, setEmpOpen] = useState(false);

  // Only honour a prefilled employee that is actually in reach — otherwise the
  // picker would show a selection the grid can never load.
  const prefilledEmployee =
    prefill?.employeeId && employees.some((e) => e.id === prefill.employeeId)
      ? prefill.employeeId
      : "";
  // Same for the date: "Correct entry" on the attendance table can point at a
  // day the caller's window has closed over, and prefilling it would put the
  // form in a state whose only outcome is an error on Load days.
  const prefilledDate =
    prefill?.date &&
    (!correctionWindow || isDateInCorrectionWindow(prefill.date, correctionWindow))
      ? prefill.date
      : "";
  const [employeeId, setEmployeeId] = useState(
    draft?.employeeId ?? prefilledEmployee,
  );
  const [dateFrom, setDateFrom] = useState(draft?.dateFrom ?? prefilledDate);
  const [dateTo, setDateTo] = useState(draft?.dateTo ?? prefilledDate);

  const [days, setDays] = useState<CorrectionDraftDay[] | null>(
    draft?.days ?? null,
  );
  const [drafts, setDrafts] = useState<Record<string, DayDraft>>(() =>
    draft?.days ? gridFor(draft.days, draft.items, schedules) : {},
  );
  const [loadingDays, setLoadingDays] = useState(false);

  const [bulkSchedule, setBulkSchedule] = useState(INHERIT);
  const [reason, setReason] = useState(draft?.reason ?? "");
  const [proofs, setProofs] = useState<PickedProof[]>([]);
  // The draft's documents already in Storage. One removed here is deleted from
  // Storage by the next save.
  const [savedProofs, setSavedProofs] = useState<SavedProof[]>(
    draft?.proofs ?? [],
  );
  const [deleting, setDeleting] = useState(false);
  // Frees the thumbnails' object URLs when the form goes away. The picker frees
  // each one removed before that.
  const proofsRef = useRef(proofs);
  useEffect(() => {
    proofsRef.current = proofs;
  }, [proofs]);
  useEffect(
    () => () => proofsRef.current.forEach((p) => URL.revokeObjectURL(p.url)),
    [],
  );
  const [submitting, setSubmitting] = useState(false);
  const [uploading, setUploading] = useState(false);

  const selectedEmployee = employees.find((e) => e.id === employeeId);

  // What a day left on "Inherit" is actually measured against. Null when the
  // employee carries no assignment — scheduleFor then falls through to
  // DEFAULT_SCHEDULE, mirroring resolveCorrectionSchedule on the server.
  const employeeSchedule = useMemo<ScheduleLike | null>(() => {
    const sid = selectedEmployee?.schedule_id;
    return (sid ? schedules.find((s) => s.id === sid) : null) ?? null;
  }, [selectedEmployee, schedules]);

  const dayByDate = useMemo(
    () => new Map((days ?? []).map((d) => [d.date, d])),
    [days],
  );

  // Client-side twin of resolveCorrectionSchedule (src/lib/attendance-corrections.ts).
  // The row-level pin is already folded into the draft by draftFor — it seeds
  // scheduleId from the attendance row's schedule_id — so INHERIT here means
  // neither an item pin nor a row pin, and resolution falls to what the schedule
  // calendar says for that date (the employee's schedule unless overridden). Presentational only: approval re-resolves
  // this from the database and never trusts what the grid showed.
  const scheduleFor = useCallback(
    (date: string, scheduleId: string): ScheduleLike =>
      (scheduleId === INHERIT
        ? (dayByDate.get(date)?.day_schedule ?? employeeSchedule)
        : (schedules.find((s) => s.id === scheduleId) ?? null)) ??
      DEFAULT_SCHEDULE,
    [dayByDate, employeeSchedule, schedules],
  );

  // Hours only, in 12-hour time. `scheduleItems` is what a Select resolves its
  // current value's label from, so a day pinned to a schedule the list collapsed
  // as a duplicate still shows its hours. `scheduleChoices` is what the list
  // offers. Default keeps its word: it is not a schedule but "no pin", and without
  // it the entry would read the same as the schedule it falls back to. Its hours
  // are what scheduleFor measures an unpinned day against.
  const { scheduleItems, scheduleChoices } = useMemo(() => {
    const inherit = inheritOption(employeeSchedule ?? DEFAULT_SCHEDULE);
    const { all, choices } = scheduleOptions(schedules);
    return {
      scheduleItems: [inherit, ...all],
      scheduleChoices: [inherit, ...choices],
    };
  }, [schedules, employeeSchedule]);

  // Fits a day's slots to its schedule. Drops the two break punches from a day
  // whose schedule has no break window: the grid hides those inputs, but a value
  // can already be sitting in the draft — seeded from the attendance row, typed
  // before the schedule was switched, or defaulted to SATURDAY/SUNDAY on a blank
  // weekend — and submitting it would write a lunch-out onto a shift that has no
  // lunch. Then re-pairs ABSENT, since the schedule decides which slots pair up.
  const fitToSchedule = useCallback(
    (date: string, d: DayDraft): DayDraft => {
      const withBreak = hasBreak(scheduleFor(date, d.scheduleId));
      return settleAbsentPairs(withBreak ? d : foldBreakSlots(d), withBreak);
    },
    [scheduleFor],
  );

  // Drafts are keyed by DUTY DATE, not attendance-log id: since migration 067 a
  // day with no attendance row can be corrected, and those rows have a null id.
  // duty_date is also what the apply function keys on, and what the table
  // enforces UNIQUE (request_id, duty_date) over.
  const includedDates = useMemo(
    () => Object.keys(drafts).filter((d) => drafts[d]?.include),
    [drafts],
  );

  const loadDays = async () => {
    if (!employeeId || !dateFrom || !dateTo) {
      toast.error("Pick an employee and a date range first.");
      return;
    }
    if (dateTo < dateFrom) {
      toast.error("The end date must not precede the start date.");
      return;
    }
    // Catch an out-of-window range before the round trip. The server checks it
    // again — this only saves the user a failed request when they typed a date
    // past the input's min/max rather than picking one.
    if (correctionWindow) {
      const windowError =
        correctionWindowError(dateFrom, correctionWindow) ??
        correctionWindowError(dateTo, correctionWindow);
      if (windowError) {
        toast.error(windowError);
        return;
      }
    }
    setLoadingDays(true);
    try {
      const result = await getCorrectionDraftDays(employeeId, dateFrom, dateTo);
      setDays(result);
      setDrafts(gridFor(result, draft?.items, schedules));
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not load those days.");
    }
    setLoadingDays(false);
  };

  const patch = (date: string, values: Partial<DayDraft>) =>
    setDrafts((prev) => ({ ...prev, [date]: { ...prev[date], ...values } }));

  const setAllIncluded = (include: boolean) =>
    setDrafts((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([date, d]) => [date, { ...d, include }]),
      ),
    );

  // Switching a day's schedule can turn its break slots meaningless, so the
  // punches sitting in them go with it — see fitToSchedule.
  const setRowSchedule = (date: string, scheduleId: string) =>
    setDrafts((prev) => ({
      ...prev,
      [date]: fitToSchedule(date, { ...prev[date], scheduleId }),
    }));

  const setSlotChoice = (date: string, slot: SlotName, value: string) =>
    setDrafts((prev) => ({
      ...prev,
      [date]: setSlotReason(
        prev[date],
        slot,
        value,
        hasBreak(scheduleFor(date, prev[date].scheduleId)),
      ),
    }));

  const applyBulkSchedule = () => {
    if (includedDates.length === 0) {
      toast.error("Include at least one day first.");
      return;
    }
    setDrafts((prev) =>
      Object.fromEntries(
        Object.entries(prev).map(([date, d]) => [
          date,
          d.include
            ? fitToSchedule(date, { ...d, scheduleId: bulkSchedule })
            : d,
        ]),
      ),
    );
    toast.success(`Schedule applied to ${includedDates.length} day(s).`);
  };

  // What the day will read as once this is applied — computed with the SAME
  // function the apply path writes with (buildAttendanceRecord), so the numbers
  // shown here are the numbers that land on the DTR rather than a second,
  // drift-prone re-derivation of the late/undertime rules. Night shifts included:
  // buildAttendanceRecord dates the early-morning punches to the next calendar
  // day before measuring them.
  // The day as it will score once applied: a reason's label, absent / rest day,
  // or its late and undertime minutes.
  const scoreFor = (
    date: string,
    d: DayDraft,
  ):
    | { kind: "label"; label: string }
    | { kind: "absent"; restDay: boolean }
    | { kind: "minutes"; late: number; ut: number; outDate: string | null } => {
    const fields = {
      time_in_am: nullIfBlank(d.time_in_am),
      time_out_am: nullIfBlank(d.time_out_am),
      time_in_pm: nullIfBlank(d.time_in_pm),
      time_out_pm: nullIfBlank(d.time_out_pm),
      reason_in_am: asReason(d.reason_in_am),
      reason_out_am: asReason(d.reason_out_am),
      reason_in_pm: asReason(d.reason_in_pm),
      reason_out_pm: asReason(d.reason_out_pm),
    };
    // A day with no punches states itself through its reason — SATURDAY,
    // OFFICIAL BUSINESS, LEAVE. Running it through the late/undertime wording
    // would print "on time" for a rest day, since a reason suppresses both.
    //
    // dayReasonFor is the same function buildAttendanceRecord uses to fill
    // no_time_reason, so this preview names the label the DTR will actually
    // print. They were two separate re-derivations and the written row had no
    // day-level reason at all, which is how a day corrected to LEAVE on a
    // declared holiday printed HOLIDAY.
    const dayReason = dayReasonFor(fields);
    if (dayReason) {
      return {
        kind: "label",
        label: NO_TIME_REASON_LABELS[dayReason as CorrectionReason],
      };
    }
    const sched = scheduleFor(date, d.scheduleId);
    // As loadItemSchedules decides it: a pinned day is always a working day.
    const day = dayByDate.get(date);
    const restDay =
      d.scheduleId === INHERIT && !day?.schedule_id ? day?.rest_day : false;
    const record = buildAttendanceRecord("preview", date, fields, sched, {
      restDay,
      excuseAm: day?.excuse_am,
      excusePm: day?.excuse_pm,
    });
    if (record.is_absent) return { kind: "absent", restDay: !!restDay };
    const out = record.time_out_pm;
    return {
      kind: "minutes",
      late: record.late_minutes,
      ut: record.undertime_minutes,
      outDate: out && out.slice(0, 10) !== date ? out.slice(0, 10) : null,
    };
  };

  const previewFor = (date: string, d: DayDraft) => {
    const score = scoreFor(date, d);
    if (score.kind === "label") return score.label;
    if (score.kind === "absent") return score.restDay ? "rest day" : "absent";
    // Same wording as the "now" line above it, zeros included, so the two
    // read side by side and every edit visibly moves a number.
    const parts = [`late ${score.late}m`, `UT ${score.ut}m`];
    // A punch that rolled onto the next calendar day is the one thing about a
    // night shift that is invisible in the HH:MM the user typed.
    if (score.outDate) parts.push(`out ${formatManilaShortDate(score.outDate)}`);
    return parts.join(" · ");
  };

  // The whole range's late, undertime and absences: as the records stand now,
  // and after this request — included days as corrected, the rest unchanged.
  const rangeTotals = (() => {
    const now = { late: 0, ut: 0, absent: 0 };
    const after = { late: 0, ut: 0, absent: 0 };
    for (const day of days ?? []) {
      const current = day.has_record
        ? day.is_absent
          ? { late: 0, ut: 0, absent: 1 }
          : { late: day.late_minutes, ut: day.undertime_minutes, absent: 0 }
        : { late: 0, ut: 0, absent: 0 };
      now.late += current.late;
      now.ut += current.ut;
      now.absent += current.absent;

      const d = drafts[day.date];
      let next = current;
      if (d?.include) {
        const score = scoreFor(day.date, d);
        next =
          score.kind === "minutes"
            ? { late: score.late, ut: score.ut, absent: 0 }
            : score.kind === "absent" && !score.restDay
              ? { late: 0, ut: 0, absent: 1 }
              : { late: 0, ut: 0, absent: 0 };
      }
      after.late += next.late;
      after.ut += next.ut;
      after.absent += next.absent;
    }
    return { now, after };
  })();

  // The four slots as they stand in the grid, in the "now" line's layout: a
  // time, a reason's label, or a dash. Read straight from the draft, so it
  // follows every keystroke.
  const afterSlotsFor = (date: string, d: DayDraft) => {
    const noBreak = !hasBreak(scheduleFor(date, d.scheduleId));
    const slot = (time: string, reason: string, isBreak: boolean) => {
      if (isBreak && noBreak) return "—";
      if (reason !== NO_REASON) {
        return NO_TIME_REASON_LABELS[reason as CorrectionReason] ?? reason;
      }
      return time || "—";
    };
    return [
      slot(d.time_in_am, d.reason_in_am, false),
      slot(d.time_out_am, d.reason_out_am, true),
      slot(d.time_in_pm, d.reason_in_pm, true),
      slot(d.time_out_pm, d.reason_out_pm, false),
    ].join(" / ");
  };

  // A midnight-crossing pin pulls the next morning's punches back onto the
  // pinned day, which empties the FOLLOWING calendar day — see the night-shift
  // worked example in the design spec. That trailing row still needs an
  // explicit disposition or computeAttendanceFlags marks it absent, so warn
  // when it falls outside the loaded range and cannot be dispositioned here.
  const trailingWarning = useMemo(() => {
    if (!days) return { outOfRange: [] as string[], inRange: [] as string[] };
    // Reduce each draft to what the rule needs, resolving the schedule through
    // scheduleFor so a day left on "Inherit" whose employee is ASSIGNED a
    // nocturnal schedule is judged on what it actually is — reading the pin
    // alone missed exactly the people who work nights every day.
    const reduced: Record<string, TrailingDraft> = {};
    for (const [date, d] of Object.entries(drafts)) {
      reduced[date] = {
        schedule: scheduleFor(date, d.scheduleId),
        disposition: "update",
        include: d.include,
        hasTime: [
          d.time_in_am,
          d.time_out_am,
          d.time_in_pm,
          d.time_out_pm,
        ].some((v) => nullIfBlank(v)),
        hasReason: [
          d.reason_in_am,
          d.reason_out_am,
          d.reason_in_pm,
          d.reason_out_pm,
        ].some((r) => asReason(r)),
      };
    }
    return trailingDaysNeedingDisposition(days, reduced);
  }, [days, drafts, scheduleFor]);

  const hasTrailingWarning =
    trailingWarning.outOfRange.length > 0 || trailingWarning.inRange.length > 0;

  const listDates = (dates: string[]) =>
    dates.map((d) => formatManilaShortDate(d)).join(", ");

  const lockedIncluded = useMemo(
    () =>
      (days ?? []).filter(
        (d) => d.correction_locked && drafts[d.date]?.include,
      ).length,
    [days, drafts],
  );

  // One included day as the item the server receives.
  const itemFor = (date: string): CorrectionItemFormValues => {
    // Cleared again at the boundary rather than trusting the draft: the grid
    // hides the break inputs for a no-break schedule, but nothing about the
    // state guarantees they were emptied on the way in.
    const d = fitToSchedule(date, drafts[date]);
    const day = (days ?? []).find((x) => x.date === date)!;
    return {
      duty_date: date,
      // Null for a date with no attendance row — the item creates the day.
      attendance_log_id: day.id,
      disposition: "update",
      proposed_schedule_id: nullIfSentinel(d.scheduleId, INHERIT),
      time_in_am: nullIfBlank(d.time_in_am),
      time_out_am: nullIfBlank(d.time_out_am),
      time_in_pm: nullIfBlank(d.time_in_pm),
      time_out_pm: nullIfBlank(d.time_out_pm),
      reason_in_am: asReason(d.reason_in_am),
      reason_out_am: asReason(d.reason_out_am),
      reason_in_pm: asReason(d.reason_in_pm),
      reason_out_pm: asReason(d.reason_out_pm),
    };
  };

  // Included days with no record and nothing entered. They state nothing, and
  // the server drops them rather than lock an ABSENT row over a day whose
  // punches may simply not be imported yet (isBlankCreateItem).
  const blankCreatedDates = includedDates.filter((date) =>
    isBlankCreateItem(itemFor(date)),
  );

  // Days being CREATED rather than edited. Called out separately because it is
  // the one case where approval adds a row that never existed.
  const createdIncluded =
    (days ?? []).filter((d) => !d.has_record && drafts[d.date]?.include)
      .length - blankCreatedDates.length;

  // Puts the newly picked documents in Storage and returns the reference the
  // action verifies, with the draft's already-saved documents in front. The
  // documents go straight from this browser into Storage, using one-shot URLs
  // the server mints for paths it chooses. They deliberately do NOT ride along
  // as a Server Action argument: Next caps an action's request body and Vercel
  // caps it again, lower, at the edge — a scan over that cap was rejected before
  // the action ran, and all the user saw was "An unexpected response was
  // received from the server". The action then carries only a reference, and
  // re-reads each file's real size and type from Storage.
  const uploadProofs = async (): Promise<CorrectionProofRef | null> => {
    const kept = savedProofs.map((p) => ({ path: p.path, filename: p.filename }));
    if (proofs.length === 0) {
      return draft && kept.length > 0 ? { requestId: draft.id, files: kept } : null;
    }
    setUploading(true);
    try {
      const ticket = await createProofUploadTicket(
        employeeId,
        proofs.map((p) => p.file.name),
        draft?.id ?? null,
      );
      if ("error" in ticket) throw new Error(ticket.error);
      const bucket = createClient().storage.from(PROOF_BUCKET);
      const files = await Promise.all(
        proofs.map(async ({ file }, i) => {
          const { path, token } = ticket.uploads[i];
          const { error: uploadError } = await bucket.uploadToSignedUrl(
            path,
            token,
            file,
            { contentType: file.type },
          );
          if (uploadError) {
            throw new Error(
              `Could not upload ${file.name}: ${uploadError.message}`,
            );
          }
          return { path, filename: file.name };
        }),
      );
      return { requestId: ticket.requestId, files: [...kept, ...files] };
    } finally {
      setUploading(false);
    }
  };

  // Save as draft keeps the form for later, visible to the department's admins; Submit
  // sends it to the reviewers' queue (HR Admin / DTR Manager). Nothing reaches
  // the DTR until a reviewer approves it.
  const handleSave = async (mode: "draft" | "submit") => {
    const submit = mode === "submit";
    if (!employeeId || !dateFrom || !dateTo) {
      toast.error("Pick an employee and a date range first.");
      return;
    }
    if (submit && includedDates.length === 0) {
      toast.error("Include at least one day to correct.");
      return;
    }
    if (submit && reason.trim().length < 5) {
      toast.error("Describe the reason for this correction.");
      return;
    }
    // Only a department submission must justify itself with a document. The
    // server enforces the same rule, and so does the schema.
    if (
      submit &&
      proofs.length + savedProofs.length === 0 &&
      !proofOptional
    ) {
      toast.error("Attach at least one supporting document.");
      return;
    }
    const items = includedDates
      .map(itemFor)
      .filter((item) => !isBlankCreateItem(item));
    if (submit && items.length === 0) {
      toast.error(
        "None of the included days has a time or a reason — there is nothing to correct.",
      );
      return;
    }

    setSubmitting(true);
    try {
      const proofRef = await uploadProofs();
      const input = {
        employee_id: employeeId,
        date_from: dateFrom,
        date_to: dateTo,
        reason: reason.trim(),
        items,
      };
      // The actions RETURN their refusals rather than throwing them: Next strips
      // the message off anything a Server Action throws in a production build.
      const result = submit
        ? await createCorrectionRequest(input, proofRef, draft?.id ?? null)
        : await saveCorrectionDraft(input, proofRef, draft?.id ?? null);
      if ("error" in result) {
        toast.error(result.error);
        setSubmitting(false);
        return;
      }
      if (submit) {
        toast.success("Submitted for review.");
        router.push(`/attendance-corrections/${result.id}`);
        return;
      }
      toast.success("Draft saved.");
      // Reload the draft from the server, so the documents just uploaded show
      // as saved. The page keys this form on the draft's last save, so it
      // starts over from what was stored.
      if (draft?.id === result.id) {
        router.refresh();
      } else {
        router.replace(`/attendance-corrections/new?draft=${result.id}`);
      }
      setSubmitting(false);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Could not save.");
      setSubmitting(false);
    }
  };

  const handleDeleteDraft = async () => {
    if (!draft) return;
    setDeleting(true);
    const result = await deleteCorrectionDraft(draft.id);
    if ("error" in result) {
      toast.error(result.error);
      setDeleting(false);
      return;
    }
    toast.success("Draft deleted.");
    router.push("/attendance-corrections");
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">1. Employee and period</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          {correctionWindow && (
            <p className="rounded-md bg-muted px-3 py-2 text-sm text-muted-foreground">
              You can correct{" "}
              <span className="font-medium text-foreground">
                {describeCorrectionWindow(correctionWindow)}
              </span>
              . The current payroll month and the two before it stay open, and
              the oldest of them hangs on through the first 7 days of the month
              after it, along with any month HR has reopened — ask HR to correct
              anything older.
            </p>
          )}
          <div className="grid gap-4 sm:grid-cols-3">
            <div className="space-y-2">
              <Label htmlFor="employee">Employee</Label>
              {/* A searchable Command list, not a plain Select: for a
                  direct-apply role this holds every active employee (~1,000),
                  which no dropdown can be scrolled through usefully. Same
                  substring filter and keyword set as the other employee
                  pickers, so either name order and the biometric number all
                  match. */}
              <Popover open={empOpen} onOpenChange={setEmpOpen}>
                <PopoverTrigger
                  render={
                    <Button
                      id="employee"
                      variant="outline"
                      role="combobox"
                      // A draft's documents are filed under its employee.
                      disabled={!!draft}
                      className="w-full justify-between font-normal"
                    />
                  }
                >
                  <span className="truncate">
                    {selectedEmployee ? selectedEmployee.name : "Select an employee"}
                  </span>
                  <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                </PopoverTrigger>
                <PopoverContent className="w-[320px] p-0" align="start">
                  <Command filter={commandSubstringFilter}>
                    <CommandInput placeholder="Search employee..." />
                    <CommandList>
                      <CommandEmpty>No employee found.</CommandEmpty>
                      <CommandGroup>
                        {employees.map((e) => (
                          <CommandItem
                            key={e.id}
                            value={e.name}
                            keywords={employeeSearchKeywords(e)}
                            onSelect={() => {
                              setEmployeeId(e.id);
                              setDays(null);
                              setDrafts({});
                              setEmpOpen(false);
                            }}
                          >
                            <Check
                              className={cn(
                                "mr-2 h-4 w-4",
                                employeeId === e.id ? "opacity-100" : "opacity-0",
                              )}
                            />
                            {e.name}
                          </CommandItem>
                        ))}
                      </CommandGroup>
                    </CommandList>
                  </Command>
                </PopoverContent>
              </Popover>
            </div>
            <div className="space-y-2">
              <Label htmlFor="date_from">From</Label>
              {/* min/max keep the picker inside the payroll months a department
                  may still correct. Convenience only — the browser will happily
                  accept a typed-in date outside them, so getCorrectionDraftDays
                  and createCorrectionRequest both re-derive the window from the
                  server clock and refuse. Absent for direct-apply roles, whose
                  date reach is unrestricted. */}
              <Input
                id="date_from"
                type="date"
                min={
                  correctionWindow?.reopened?.[0]?.from ??
                  correctionWindow?.from
                }
                max={correctionWindow?.to}
                value={dateFrom}
                onChange={(e) => {
                  setDateFrom(e.target.value);
                  setDays(null);
                }}
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="date_to">To</Label>
              <Input
                id="date_to"
                type="date"
                min={
                  correctionWindow?.reopened?.[0]?.from ??
                  correctionWindow?.from
                }
                max={correctionWindow?.to}
                value={dateTo}
                onChange={(e) => {
                  setDateTo(e.target.value);
                  setDays(null);
                }}
              />
            </div>
          </div>
          <Button onClick={loadDays} disabled={loadingDays} size="sm">
            {loadingDays && <Loader2 className="h-4 w-4 animate-spin" />}
            Load days
          </Button>
        </CardContent>
      </Card>

      {days && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">
              2. Days to correct
              <span className="ml-2 text-sm font-normal text-muted-foreground">
                {includedDates.length} of {days.length} included
              </span>
            </CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {days.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                That range contains no days.
              </p>
            ) : (
              <>
                <div className="flex flex-wrap items-end gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setAllIncluded(true)}
                  >
                    Include all
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setAllIncluded(false)}
                  >
                    Include none
                  </Button>
                  <div className="ml-auto flex items-end gap-2">
                    <div className="space-y-1.5">
                      <Label className="text-xs">
                        Apply schedule to included days
                      </Label>
                      <Select
                        value={bulkSchedule}
                        items={scheduleItems}
                        onValueChange={(v) => setBulkSchedule(v as string)}
                      >
                        <SelectTrigger className="w-[260px]">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {scheduleChoices.map((s) => (
                            <SelectItem key={s.value} value={s.value}>
                              {s.label}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={applyBulkSchedule}
                    >
                      Apply
                    </Button>
                  </div>
                </div>

                {lockedIncluded > 0 && (
                  <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-700">
                    <Lock className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>
                      {lockedIncluded} included{" "}
                      {lockedIncluded === 1 ? "day was" : "days were"} already
                      corrected once. Filing again replaces what was approved
                      before.
                    </span>
                  </p>
                )}

                {createdIncluded > 0 && (
                  <p className="flex items-start gap-2 rounded-md border border-sky-500/40 bg-sky-500/5 p-3 text-sm text-sky-800">
                    <CalendarPlus className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>
                      {createdIncluded} included{" "}
                      {createdIncluded === 1 ? "day has" : "days have"} no
                      attendance record at all. Approving this request creates{" "}
                      {createdIncluded === 1 ? "it" : "them"}.
                    </span>
                  </p>
                )}

                {blankCreatedDates.length > 0 && (
                  <p className="flex items-start gap-2 rounded-md border border-muted-foreground/30 bg-muted/40 p-3 text-sm text-muted-foreground">
                    <CalendarPlus className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>
                      {blankCreatedDates.length} included{" "}
                      {blankCreatedDates.length === 1 ? "day has" : "days have"}{" "}
                      no attendance record and nothing entered, so{" "}
                      {blankCreatedDates.length === 1 ? "it is" : "they are"}{" "}
                      skipped. A later biometric import fills{" "}
                      {blankCreatedDates.length === 1 ? "it" : "them"} in.
                    </span>
                  </p>
                )}

                {hasTrailingWarning && (
                  <p className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/5 p-3 text-sm text-amber-700">
                    <AlertTriangle className="h-4 w-4 mt-0.5 shrink-0" />
                    <span>
                      A shift that crosses midnight belongs to the day it{" "}
                      <em>starts</em>, so the morning after is left with no
                      punches of its own and reads as an absence.{" "}
                      {trailingWarning.inRange.length > 0 && (
                        <>
                          Include{" "}
                          <strong>{listDates(trailingWarning.inRange)}</strong>{" "}
                          below and set{" "}
                          {trailingWarning.inRange.length === 1 ? "it" : "them"}{" "}
                          to <em>OFF</em>.{" "}
                        </>
                      )}
                      {trailingWarning.outOfRange.length > 0 && (
                        <>
                          Extend the range to{" "}
                          <strong>
                            {listDates(trailingWarning.outOfRange)}
                          </strong>{" "}
                          and do the same there — that{" "}
                          {trailingWarning.outOfRange.length === 1
                            ? "day is"
                            : "days are"}{" "}
                          outside the days loaded here.
                        </>
                      )}
                    </span>
                  </p>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full min-w-[1000px] text-sm">
                    <thead>
                      <tr className="border-b text-left text-xs text-muted-foreground">
                        <th className="w-10 py-2" />
                        <th className="py-2 pr-3">Date</th>
                        <th className="py-2 pr-3">Currently → after</th>
                        <th className="py-2 pr-3">Schedule</th>
                        <th className="py-2 pr-2">IN 1</th>
                        <th className="py-2 pr-2">OUT 1</th>
                        <th className="py-2 pr-2">IN 2</th>
                        <th className="py-2 pr-2">OUT 2</th>
                      </tr>
                    </thead>
                    <tbody>
                      {days.map((day) => {
                        const d = drafts[day.date];
                        if (!d) return null;
                        const isWeekend =
                          day.day_of_week === 0 || day.day_of_week === 6;
                        // The two middle slots exist only for a shift with a
                        // break window; for a straight-through shift the single
                        // in/out lives in IN 1 / OUT 2, which is exactly what
                        // bucketPunchesForDuty and undertimeMinutesFor read.
                        const rowHasBreak = hasBreak(
                          scheduleFor(day.date, d.scheduleId),
                        );
                        // "Default" names this date's hours, which the
                        // schedule calendar may have changed.
                        const inherit = inheritOption(day.day_schedule);
                        const slots = [
                          ["in_am", "time_in_am", "reason_in_am"],
                          ["out_am", "time_out_am", "reason_out_am"],
                          ["in_pm", "time_in_pm", "reason_in_pm"],
                          ["out_pm", "time_out_pm", "reason_out_pm"],
                        ] as const;
                        return (
                          <tr
                            key={day.date}
                            className={cn(
                              "border-b align-top",
                              !d.include && "opacity-75",
                              isWeekend && "bg-muted/30",
                            )}
                          >
                            <td className="py-3">
                              <Checkbox
                                checked={d.include}
                                onCheckedChange={(v) =>
                                  patch(day.date, { include: !!v })
                                }
                                aria-label={`Include ${day.date}`}
                              />
                            </td>
                            <td className="py-3 pr-3 whitespace-nowrap">
                              <div className="font-medium">
                                {formatManilaShortDate(day.date)}
                              </div>
                              <div className="text-[11px] text-muted-foreground">
                                {DAY_NAMES[day.day_of_week]}
                                {day.correction_locked && " · corrected before"}
                              </div>
                            </td>
                            <td className="py-3 pr-3 whitespace-nowrap text-xs text-muted-foreground">
                              {day.has_record ? (
                                <>
                                  <div>
                                    {[
                                      day.time_in_am,
                                      day.time_out_am,
                                      day.time_in_pm,
                                      day.time_out_pm,
                                    ]
                                      .map((t) => t ?? "—")
                                      .join(" / ")}
                                  </div>
                                  <div>
                                    {/* The attendance record as it stands
                                        today — not this request's result,
                                        which is the "after" line below. */}
                                    now:{" "}
                                    {day.is_absent
                                      ? "absent"
                                      : `late ${day.late_minutes}m · UT ${day.undertime_minutes}m`}
                                  </div>
                                </>
                              ) : (
                                <span className="italic">no record</span>
                              )}
                              {/* What the day will read as once applied. Only
                                  for included days — an unchecked row is not
                                  being written, so a projection of it is noise. */}
                              {d.include && (
                                <div className="mt-1 font-medium text-foreground">
                                  <div>→ {afterSlotsFor(day.date, d)}</div>
                                  <div>after: {previewFor(day.date, d)}</div>
                                </div>
                              )}
                            </td>
                            <td className="py-3 pr-3">
                              <Select
                                value={d.scheduleId}
                                items={[inherit, ...scheduleItems.slice(1)]}
                                onValueChange={(v) =>
                                  setRowSchedule(day.date, v as string)
                                }
                                disabled={!d.include}
                              >
                                <SelectTrigger className="w-[230px]">
                                  <SelectValue />
                                </SelectTrigger>
                                <SelectContent>
                                  {[inherit, ...scheduleChoices.slice(1)].map((s) => (
                                    <SelectItem key={s.value} value={s.value}>
                                      {s.label}
                                    </SelectItem>
                                  ))}
                                </SelectContent>
                              </Select>
                            </td>
                            {slots.map(([slot, timeKey, reasonKey], slotIndex) => {
                              const isBreakSlot =
                                slotIndex === 1 || slotIndex === 2;
                              if (isBreakSlot && !rowHasBreak) {
                                return (
                                  <td key={timeKey} className="py-3 pr-2">
                                    <div className="w-[110px] pt-2 text-center text-[11px] italic text-muted-foreground">
                                      no break
                                    </div>
                                  </td>
                                );
                              }
                              return (
                              <td key={timeKey} className="py-3 pr-2">
                                <div className="space-y-1">
                                  {/* On a straight-through shift the column
                                      headings (IN 1 / OUT 2) describe pairs
                                      around a break it lacks — the two punches
                                      are simply the arrival and the departure. */}
                                  {!rowHasBreak && (
                                    <div className="text-[10px] font-medium uppercase tracking-wide text-muted-foreground">
                                      {slotIndex === 0 ? "In" : "Out"}
                                    </div>
                                  )}
                                  {/* A slot holds a time or a reason. The time
                                      box exists only while no reason is set, so
                                      the two can never both be filled. */}
                                  {d[reasonKey] === NO_REASON && (
                                    <Input
                                      type="time"
                                      className="w-[110px]"
                                      value={d[timeKey]}
                                      disabled={!d.include}
                                      aria-label={`${slot} time, ${day.date}`}
                                      onChange={(e) =>
                                        patch(day.date, {
                                          [timeKey]: e.target.value,
                                        } as Partial<DayDraft>)
                                      }
                                    />
                                  )}
                                  <Select
                                    value={d[reasonKey]}
                                    items={REASON_ITEMS}
                                    onValueChange={(v) =>
                                      setSlotChoice(day.date, slot, v as string)
                                    }
                                    disabled={!d.include}
                                  >
                                    <SelectTrigger className="w-[110px] h-7 text-xs">
                                      <SelectValue />
                                    </SelectTrigger>
                                    <SelectContent>
                                      {REASON_ITEMS.map((r) => (
                                        <SelectItem
                                          key={r.value}
                                          value={r.value}
                                        >
                                          {r.label}
                                        </SelectItem>
                                      ))}
                                    </SelectContent>
                                  </Select>
                                </div>
                              </td>
                              );
                            })}
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                <RangeTotals totals={rangeTotals} />
                <p className="text-xs text-muted-foreground">
                  Each slot takes either a time or a reason: pick a reason and
                  the time box goes away, pick <strong>Set time</strong> to bring
                  it back. <strong>ABSENT</strong> fills its pair as well (IN 1
                  with OUT 1, IN 2 with OUT 2) and that session is charged as
                  an absence. <strong>OFF</strong> on a day&apos;s slots marks it
                  off — use it for the day a night shift empties out.{" "}
                  <strong>NO BREAK</strong> is for a day worked straight through
                  lunch. A schedule with no break window hides its two middle
                  slots and takes the arrival from <strong>In</strong> and the
                  departure from <strong>Out</strong>. A schedule that ends
                  earlier than it starts crosses midnight, so an early-morning
                  punch is measured against the following calendar day. The{" "}
                  <strong>→</strong> line shows what each included day will read
                  as once applied.
                </p>
              </>
            )}
          </CardContent>
        </Card>
      )}

      {days && days.length > 0 && (
        <Card>
          <CardHeader>
            <CardTitle className="text-base">3. Justification</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            <div className="space-y-2">
              <Label htmlFor="reason">Reason for this correction</Label>
              <Textarea
                id="reason"
                rows={3}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                placeholder="e.g. Assigned to night shift per Office Order 2026-114"
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="proof">
                Supporting documents
                {proofOptional && (
                  <span className="ml-1 font-normal text-muted-foreground">
                    (optional)
                  </span>
                )}
              </Label>
              <ProofPicker
                id="proof"
                proofs={proofs}
                onChange={setProofs}
                saved={savedProofs}
                onRemoveSaved={(path) =>
                  setSavedProofs((prev) => prev.filter((p) => p.path !== path))
                }
                disabled={submitting || deleting}
              />
              <p className="text-xs text-muted-foreground">
                PDF, JPEG or PNG, up to {MAX_PROOF_FILES} files of 10 MB each — the
                office order, duty roster or
                certification that backs this correction.{" "}
                {proofOptional
                  ? "Attach them where they exist; they are kept with the request either way."
                  : "Required to submit; a draft can be saved without them."}
              </p>
            </div>
            <p className="text-xs text-muted-foreground">
              <strong>Save as draft</strong> keeps this for later — you and your
              department&apos;s admins can see it. <strong>Submit for review</strong> sends it to HR / the DTR
              Manager; nothing reaches the DTR until they approve it.
            </p>
            <div className="flex flex-wrap items-center justify-end gap-2">
              {draft?.isAuthor && (
                <AlertDialog>
                  <AlertDialogTrigger
                    render={
                      <Button
                        variant="ghost"
                        className="mr-auto text-destructive"
                        disabled={submitting || deleting}
                      />
                    }
                  >
                    {deleting ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <Trash2 className="h-4 w-4" />
                    )}
                    Delete draft
                  </AlertDialogTrigger>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this draft?</AlertDialogTitle>
                      <AlertDialogDescription>
                        The draft and its attached documents are removed. This
                        cannot be undone.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <AlertDialogAction onClick={handleDeleteDraft}>
                        Delete draft
                      </AlertDialogAction>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              )}
              <Button
                variant="outline"
                onClick={() => handleSave("draft")}
                disabled={submitting || deleting}
              >
                Save as draft
              </Button>
              <Button
                onClick={() => handleSave("submit")}
                disabled={submitting || deleting}
              >
                {submitting && <Loader2 className="h-4 w-4 animate-spin" />}
                {uploading ? "Uploading documents…" : "Submit for review"}
              </Button>
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
