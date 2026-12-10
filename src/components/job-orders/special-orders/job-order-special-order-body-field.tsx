"use client";

import { useRef } from "react";
import { Italic, RotateCcw } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  DEFAULT_SPECIAL_ORDER_BODY,
  parseSpecialOrderBody,
} from "@/lib/job-order-special-order-body";

const OPEN = "<i>";
const CLOSE = "</i>";

interface JobOrderSpecialOrderBodyFieldProps {
  id: string;
  value: string;
  onChange: (value: string) => void;
  /** The form's "Effective" value, for the preview. */
  effective: string | null;
  error?: string;
}

/** The order's opening sentence: free text, with an Italic button and preview. */
export function JobOrderSpecialOrderBodyField({
  id,
  value,
  onChange,
  effective,
  error,
}: JobOrderSpecialOrderBodyFieldProps) {
  const ref = useRef<HTMLTextAreaElement>(null);

  /** Italicizes the selected words, or un-italicizes an already-italic run. */
  const toggleItalic = () => {
    const el = ref.current;
    if (!el) return;
    let { selectionStart: start, selectionEnd: end } = el;
    // Double-clicking a word also selects the space after it on Windows.
    while (start < end && /\s/.test(value[start])) start++;
    while (end > start && /\s/.test(value[end - 1])) end--;
    if (start === end) {
      el.focus();
      return;
    }

    const before = value.slice(0, start);
    const selected = value.slice(start, end);
    const after = value.slice(end);
    const wrapped = before.endsWith(OPEN) && after.startsWith(CLOSE);

    // Tags inside the selection are dropped so runs never nest.
    const inner = selected.replace(/<\/?i>/gi, "");
    const remove = wrapped || (selected.startsWith(OPEN) && selected.endsWith(CLOSE));

    const head = wrapped
      ? before.slice(0, -OPEN.length)
      : remove
        ? before
        : before + OPEN;
    const tail = wrapped
      ? after.slice(CLOSE.length)
      : remove
        ? after
        : CLOSE + after;

    onChange(head + inner + tail);
    // After React writes the new value, which would move the caret to the end.
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(head.length, head.length + inner.length);
    });
  };

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={id}>Opening sentence</Label>
        <div className="flex gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            title="Italicize the selected words (Ctrl+I)"
            // Keeps the textarea's selection while the button is clicked.
            onMouseDown={(e) => e.preventDefault()}
            onClick={toggleItalic}
          >
            <Italic className="h-4 w-4" />
            Italic
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            title="Restore the standard wording"
            disabled={value === DEFAULT_SPECIAL_ORDER_BODY}
            onClick={() => onChange(DEFAULT_SPECIAL_ORDER_BODY)}
          >
            <RotateCcw className="h-4 w-4" />
            Reset
          </Button>
        </div>
      </div>
      <Textarea
        id={id}
        ref={ref}
        rows={5}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "i") {
            e.preventDefault();
            toggleItalic();
          }
        }}
        aria-invalid={!!error}
      />
      {error && <p className="text-sm text-destructive">{error}</p>}
      <p className="text-xs text-muted-foreground">
        Select words and click Italic to italicize them.{" "}
        <code>{"{effective}"}</code> prints the Effective field.
      </p>
      <div className="rounded-md border bg-muted/40 p-3">
        <p className="mb-1 text-xs text-muted-foreground">Print preview</p>
        <p className="text-justify font-serif text-sm">
          {parseSpecialOrderBody(value, effective).map((s, i) =>
            s.italic ? <em key={i}>{s.text}</em> : <span key={i}>{s.text}</span>,
          )}
        </p>
      </div>
    </div>
  );
}
