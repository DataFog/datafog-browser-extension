import { SCOPED_RESTORATION } from "./scoped-restoration";
import { VAULT_DOWN_REASON } from "./notices";
import type { PdfPreviewChunk } from "./messages";
import type { PdfRange } from "./pdf-review";
const graphemeSegmenter = new Intl.Segmenter();
const wordSegmenter = new Intl.Segmenter(undefined, { granularity: "word" });

export interface Manual extends PdfRange {
  action?: "redact" | "replace";
  id: string;
  original: string;
}
export const overlaps = (a: PdfRange, b: PdfRange) =>
  a.start < b.end && b.start < a.end;
export const covers = (a: PdfRange, b: PdfRange) =>
  a.start <= b.start && b.end <= a.end;
export function validateRange(
  text: string,
  r: PdfRange,
  automatic: readonly PdfRange[],
  manual: readonly PdfRange[],
) {
  const { start, end } = r;
  const value = text.slice(start, end);
  const shorter = "Select a shorter section in one column.";
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > text.length ||
    end - start > 4000 ||
    !value.trim() ||
    /[\t\f]| {3,}/.test(value) ||
    (/\n/.test(value) &&
      text.split("\n").some((line) => /\S {3,}\S/.test(line)))
  )
    throw new Error(shorter);
  const segments = graphemeSegmenter.segment(text);
  if (
    segments.containing(start)?.index !== start ||
    (end !== text.length && segments.containing(end)?.index !== end)
  )
    throw new Error("Invalid character boundary.");
  if (automatic.some((f) => overlaps(f, r) && !covers(r, f)))
    throw new Error(
      "This phrase overlaps a finding. Select the whole value instead.",
    );
  if (manual.some((f) => overlaps(f, r)))
    throw new Error(
      "This overlaps text you added. Select the entire value or undo the earlier addition.",
    );
}
export function validateManual(chunks: PdfPreviewChunk[]) {
  const ids = new Set<string>();
  for (const chunk of chunks) {
    if (chunk.manual === undefined) continue;
    if (!Array.isArray(chunk.manual) || chunk.manual.length > 200)
      throw new Error("Invalid manual masks");
    let last = 0;
    for (const m of chunk.manual) {
      if (
        !m ||
        typeof m.id !== "string" ||
        !m.id.startsWith(chunk.id + "/") ||
        m.id.length > 150 ||
        ids.has(m.id) ||
        ids.size >= 200 ||
        m.start < last ||
        (m.action !== undefined &&
          m.action !== "replace" &&
          m.action !== "redact") ||
        Object.keys(m).toSorted().join() !==
          (m.action === undefined
            ? "end,id,original,start"
            : "action,end,id,original,start") ||
        m.original !== chunk.text.slice(m.start, m.end)
      )
        throw new Error("Invalid manual mask");
      validateRange(chunk.text, m, chunk.findings, []);
      last = m.end;
      ids.add(m.id);
    }
  }
}

export const MANUAL_REASON =
  "Reversible mask isn't available for text added by hand in a PDF.";

/** Only a verified selection can request a reversible save in a scoped build. */
export function selectionDisabledReason(
  reversibleManual = false,
  maskOnly = false,
) {
  if (maskOnly) return VAULT_DOWN_REASON;
  if (!SCOPED_RESTORATION) return MANUAL_REASON;
  if (!reversibleManual)
    return "Reversible mask is unavailable because delivery to this conversation cannot be verified.";
  return undefined;
}

/** Expand a drag to whole words and complete findings before validating it. */
export function snapRange(
  text: string,
  range: PdfRange,
  findings: readonly PdfRange[],
): PdfRange {
  const words = wordSegmenter.segment(text);
  const first = words.containing(range.start);
  const last = words.containing(range.end - 1);
  const result = {
    start: first?.isWordLike ? first.index : range.start,
    end: last?.isWordLike ? last.index + last.segment.length : range.end,
  };
  const chars = graphemeSegmenter.segment(text);
  const tail = chars.containing(result.end - 1);
  result.start = chars.containing(result.start)?.index ?? result.start;
  if (tail) result.end = tail.index + tail.segment.length;
  for (const f of findings)
    if (overlaps(f, result)) {
      result.start = Math.min(result.start, f.start);
      result.end = Math.max(result.end, f.end);
    }
  return result;
}
