import type { PdfFinding, RedactEdit } from "./messages";

/** Overlap preserves multiline context; only spans starting in a chunk's core belong to it. */
export interface PdfChunk {
  text: string;
  start: number;
  coreStart: number;
  coreEnd: number;
  findings: PdfFinding[];
  policyVersion: string;
}
export function pdfChunks(text: string): PdfChunk[] {
  const chunks: PdfChunk[] = [];
  for (let coreStart = 0; coreStart < text.length; coreStart += 8000) {
    const coreEnd = Math.min(text.length, coreStart + 8000);
    const start = Math.max(0, coreStart - 512);
    chunks.push({
      text: text.slice(start, Math.min(text.length, coreEnd + 512)),
      start,
      coreStart,
      coreEnd,
      findings: [],
      policyVersion: "",
    });
  }
  return chunks;
}
export function owned(chunk: PdfChunk, finding: PdfFinding): boolean {
  const start = chunk.start + finding.start;
  return start >= chunk.coreStart && start < chunk.coreEnd;
}
export function applyPdfEdits(text: string, edits: RedactEdit[]): string {
  const sorted = edits.toSorted((a, b) => a.start - b.start);
  for (let i = 0; i < sorted.length; i++) {
    const edit = sorted[i];
    if (
      edit.start < 0 ||
      edit.end > text.length ||
      edit.end <= edit.start ||
      (i > 0 && sorted[i - 1].end > edit.start)
    )
      throw new Error("pdf_overlapping_findings");
  }
  for (const edit of sorted.toReversed())
    text = text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
  return text;
}

/** A range of a page's text. */
export interface PdfRange {
  start: number;
  end: number;
}

/** A piece of a page's text, and whether it was checked. */
export interface PdfPiece extends PdfRange {
  checked: boolean;
}

/** The most text in one checked piece, as the vault reviews it. */
const PIECE_SIZE = 8000;

/**
 * Keep findings that don't overlap, setting aside any finding that overlaps
 * one kept before it. Findings come from overlapping chunks, which can place
 * the same value differently.
 *
 * @param findings A page's findings, placed in the page's text.
 * @returns The findings kept, in order, and those set aside.
 */
export function setAsideOverlaps<T extends PdfRange>(
  findings: readonly T[],
): { kept: T[]; setAside: T[] } {
  const kept: T[] = [];
  const setAside: T[] = [];
  for (const finding of findings.toSorted(
    (a, b) => a.start - b.start || b.end - a.end,
  )) {
    const last = kept.at(-1);
    if (last && last.end > finding.start) setAside.push(finding);
    else kept.push(finding);
  }
  return { kept, setAside };
}

/**
 * Split a page into pieces for the vault to review, keeping text that
 * couldn't be checked in pieces of its own, so it's never reviewed again.
 * No piece boundary cuts a finding: a finding that runs into unchecked text
 * stays whole in the checked piece before it.
 *
 * @param length The page text's length.
 * @param findings The page's findings, which don't overlap.
 * @param unchecked Ranges that couldn't be checked.
 * @returns Pieces that cover the page in order.
 */
export function pdfPieces(
  length: number,
  findings: readonly PdfRange[],
  unchecked: readonly PdfRange[],
): PdfPiece[] {
  const pieces: PdfPiece[] = [];
  const crossing = (at: number) =>
    findings.find((f) => f.start < at && f.end > at);
  // Add checked text up to a point, in pieces no finding crosses
  const addChecked = (from: number, to: number) => {
    for (let start = from; start < to;) {
      let end = Math.min(to, start + PIECE_SIZE);
      const crossed = end < to ? crossing(end) : undefined;
      if (crossed) end = crossed.start > start ? crossed.start : crossed.end;
      pieces.push({ start, end, checked: true });
      start = end;
    }
  };
  let at = 0;
  for (const range of unchecked.toSorted((a, b) => a.start - b.start)) {
    // A finding that runs into unchecked text keeps the text it covers
    const start = Math.max(at, crossing(range.start)?.end ?? range.start);
    const end = Math.min(length, range.end);
    if (start >= end) continue;
    addChecked(at, start);
    const last = pieces.at(-1);
    if (last && !last.checked && last.end === start) last.end = end;
    else pieces.push({ start, end, checked: false });
    at = end;
  }
  addChecked(at, length);
  return pieces;
}
