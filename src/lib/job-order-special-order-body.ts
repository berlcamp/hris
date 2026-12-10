/**
 * The Special Order's body sentence — shared by the printable, the edit form's
 * live preview and the unit tests, so what is previewed is what prints.
 *
 * Two pieces of syntax are recognised in the stored text:
 *
 *   <i>words</i>   prints the words in italics (the convention the office's
 *                  previous Job Order system used, so old wording pastes in);
 *   {effective}    prints the order's "Effective" field.
 *
 * Anything else, other HTML included, is plain text.
 */

export const DEFAULT_SPECIAL_ORDER_BODY =
  "In the exigency of public service and the importance / necessity of timely access and delivery of public services the ensuing named personnel are directed to render additional time services during Saturdays and Holidays only effective {effective}; thus:";

export interface SpecialOrderBodySegment {
  text: string;
  italic: boolean;
}

/**
 * Splits the body into plain and italic runs. A blank body falls back to the
 * standard sentence. The effective phrase is substituted after the split, so
 * markup typed into that field is never interpreted.
 */
export function parseSpecialOrderBody(
  bodyText: string | null | undefined,
  effective: string | null | undefined,
): SpecialOrderBodySegment[] {
  const template = bodyText?.trim() || DEFAULT_SPECIAL_ORDER_BODY;
  // Splitting on a capturing pattern puts the italic runs at odd indexes.
  return template
    .split(/<i>([\s\S]*?)<\/i>/i)
    .map((text, i) => ({
      text: text.replace(/\{effective\}/gi, () => effective ?? ""),
      italic: i % 2 === 1,
    }))
    .filter((s) => s.text !== "");
}
