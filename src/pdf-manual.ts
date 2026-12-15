import type { PdfPreviewChunk } from "./messages";
import type { PdfRange } from "./pdf-review";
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
  const segments = new Intl.Segmenter().segment(text);
  if (
    segments.containing(start)?.index !== start ||
    (end !== text.length && segments.containing(end)?.index !== end)
  )
    throw new Error("Select complete characters.");
  if (automatic.some((f) => overlaps(f, r) && !covers(r, f)))
    throw new Error("Select the whole highlighted finding.");
  if (manual.some((f) => overlaps(f, r)))
    throw new Error("Remove the overlapping manual mask first.");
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
