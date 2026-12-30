/**
 * PDF chunk scanning, failure-splitting, cross-chunk overlap handling, and
 * final preview/output chunk assembly for the PDF review panel.
 */

import type {
  PdfDraft,
  PdfFinding,
  PdfPreviewChunk,
  PdfPreviewResponse,
  PdfRequest,
  UnresolvedSpan,
} from "./messages";
import type { PdfPage } from "./pdf";
import { covers, overlaps, validateRange, type Manual } from "./pdf-manual";
import {
  owned,
  pdfPieces,
  setAsideOverlaps,
  pdfChunks,
  splitChunk,
  type PdfChunk,
  type PdfRange,
} from "./pdf-review";
import type { PdfViewAction } from "./pdf-view";

/**
 * A page under review. Unchecked text and values set aside stay as written,
 * so the panel flags them.
 */
export interface PageEntry {
  page: PdfPage;
  chunks: PdfChunk[];
  /** Ranges whose check failed. */
  unchecked: PdfRange[];
  /** Values the review couldn't take with the rest. */
  setAside: UnresolvedSpan[];
}

export type Overlay = Omit<Manual, "action"> & {
  pageIndex: number;
  action: PdfViewAction;
  selection: boolean;
};

/** A piece of the output; only checked pieces go to the vault's preview. */
export type FinalChunk = PdfPreviewChunk & {
  pageIndex: number;
  start: number;
  checked: boolean;
};

/** What a PDF scan finds in one chunk. */
export interface ChunkScan {
  reversibleManual?: boolean;
  findings: PdfFinding[];
  policyVersion: string;
  unresolved?: UnresolvedSpan[];
  blockSends: boolean;
  /** Names and addresses weren't checked in this part. */
  modelUnavailable?: boolean;
  /** The vault couldn't be opened, so only Redact and Keep are available. */
  maskOnly?: boolean;
}

/** The most extra checks one file gets for narrowing down failures. */
export const MAX_SPLITS = 64;

/** Throwing message sender supplied by the PDF panel. */
export type PdfAsk = <T>(request: PdfRequest) => Promise<T>;

/** Checked chunks and status flags collected from scanning a part. */
export interface CheckPartResult {
  chunks: PdfChunk[];
  holdUnchecked?: boolean;
  modelDown: boolean;
  reversibleManual?: boolean;
  maskOnly: boolean;
}

/**
 * Masks belonging to one page.
 *
 * @param masks All active masks.
 * @param pageIndex The page index.
 * @returns Masks on that page.
 */
export function onPage(
  masks: readonly Overlay[],
  pageIndex: number,
): Overlay[] {
  return masks.filter((m) => m.pageIndex === pageIndex);
}

/**
 * A page's findings, placed in the page's text.
 *
 * @param entry The page.
 * @returns Each finding its chunk owns, in order.
 */
export function pageFindings(entry: PageEntry): PdfFinding[] {
  return entry.chunks
    .flatMap((chunk) =>
      chunk.findings
        .filter((f) => owned(chunk, f))
        .map((f) => ({
          ...f,
          start: f.start + chunk.start,
          end: f.end + chunk.start,
        })),
    )
    .toSorted((a, b) => a.start - b.start);
}

/** Final chunks are disjoint, and no boundary cuts a reviewed occurrence. */
export function prepareChunks(
  pages: readonly PageEntry[],
  masks: readonly Overlay[],
): FinalChunk[] {
  const result: FinalChunk[] = [];
  for (const [pageIndex, entry] of pages.entries()) {
    const findings = pageFindings(entry);
    // A kept overlay also keeps every automatic finding that it covers.
    const overlays = onPage(masks, pageIndex);
    for (const finding of findings)
      if (overlays.some((m) => m.action === "keep" && covers(m, finding)))
        finding.action = "keep";
    const manual = overlays
      .filter(
        (m): m is Overlay & { action: "redact" | "replace" } =>
          m.action !== "keep",
      )
      .toSorted((a, b) => a.start - b.start);
    for (const m of manual) {
      validateRange(entry.page.text, m, findings, []);
      if (
        entry.page.text.slice(m.start, m.end) !== m.original ||
        entry.unchecked.some((r) => overlaps(m, r))
      )
        throw new Error("Check the selected text again.");
    }
    if (findings.some((f, i) => i > 0 && findings[i - 1].end > f.start))
      throw new Error("pdf_overlapping_findings");
    const policyVersion =
      entry.chunks.find((chunk) => chunk.policyVersion)?.policyVersion ?? "";
    for (const { start, end, checked } of pdfPieces(
      entry.page.text.length,
      [...manual, ...findings.filter((f) => !manual.some((m) => covers(m, f)))],
      entry.unchecked,
    ))
      result.push({
        id: `p${pageIndex}:${start}`,
        ...(manual.length
          ? {
              manual: manual
                .filter((m) => checked && m.start >= start && m.end <= end)
                .map((m) => ({
                  id: `p${pageIndex}:${start}/${m.id}`,
                  start: m.start - start,
                  end: m.end - start,
                  original: m.original,
                  action: m.action,
                })),
            }
          : {}),
        pageIndex,
        start,
        checked,
        text: entry.page.text.slice(start, end),
        policyVersion,
        findings: checked
          ? findings
              .filter((f) => f.start >= start && f.end <= end)
              .map((f) => ({
                ...f,
                start: f.start - start,
                end: f.end - start,
              }))
          : [],
      });
  }
  return result;
}

/**
 * Check one part of a page. A part whose check fails is split in two and
 * each half checked again, down to a small size or until the file's extra
 * checks run out, so only the text that fails stays unchecked. A failure
 * stops the review instead when checking no text fails too, since then
 * nothing in the part caused it.
 *
 * @param entry The page.
 * @param chunk The part.
 * @param target The chat draft the review is for.
 * @param splits Extra checks left for this file.
 * @param splits.left How many.
 * @param ask Message sender that throws on error responses.
 * @param isCurrent Whether this PDF review is still active.
 * @returns The checked parts and combined scan flags.
 * @throws The part's error, when it isn't caused by the part.
 */
export async function checkPart(
  entry: PageEntry,
  chunk: PdfChunk,
  target: PdfDraft,
  splits: { left: number },
  ask: PdfAsk,
  isCurrent: () => boolean,
): Promise<CheckPartResult> {
  let response: ChunkScan;
  try {
    response = await ask<ChunkScan>({
      type: "pdf-scan",
      text: chunk.text,
      draft: target,
    });
  } catch (error) {
    try {
      await ask<ChunkScan>({ type: "pdf-scan", text: "", draft: target });
    } catch {
      throw error;
    }
    if (!isCurrent()) return { chunks: [], modelDown: false, maskOnly: false };
    const halves =
      splits.left >= 2 ? splitChunk(entry.page.text, chunk) : undefined;
    if (!halves) {
      entry.unchecked.push({ start: chunk.coreStart, end: chunk.coreEnd });
      return { chunks: [], modelDown: false, maskOnly: false };
    }
    splits.left -= 2;
    const result: CheckPartResult = {
      chunks: [],
      modelDown: false,
      maskOnly: false,
    };
    for (const half of halves) {
      const part = await checkPart(entry, half, target, splits, ask, isCurrent);
      result.chunks.push(...part.chunks);
      if (part.holdUnchecked !== undefined)
        result.holdUnchecked = part.holdUnchecked;
      result.modelDown ||= part.modelDown;
      if (part.reversibleManual !== undefined)
        result.reversibleManual = part.reversibleManual;
      result.maskOnly ||= part.maskOnly;
    }
    return result;
  }
  chunk.findings = response.findings;
  chunk.policyVersion = response.policyVersion;
  entry.setAside.push(
    ...(response.unresolved ?? [])
      .map((span) => ({
        ...span,
        start: span.start + chunk.start,
        end: span.end + chunk.start,
      }))
      .filter(({ start }) => start >= chunk.coreStart && start < chunk.coreEnd),
  );
  return {
    chunks: [chunk],
    holdUnchecked: response.blockSends,
    modelDown: response.modelUnavailable === true,
    reversibleManual: response.reversibleManual === true,
    maskOnly: response.maskOnly === true,
  };
}

/**
 * Set aside findings that overlap one found by a neighboring chunk, keeping
 * the earlier, so the page's findings never overlap.
 *
 * @param entry The page.
 */
export function setAsideCrossChunk(entry: PageEntry): void {
  const placed = entry.chunks.flatMap((chunk) =>
    chunk.findings
      .filter((finding) => owned(chunk, finding))
      .map((finding) => ({
        chunk,
        finding,
        start: chunk.start + finding.start,
        end: chunk.start + finding.end,
      })),
  );
  for (const { chunk, finding, start, end } of setAsideOverlaps(placed)
    .setAside) {
    chunk.findings = chunk.findings.filter((item) => item !== finding);
    entry.setAside.push({ start, end, entityType: finding.entityType });
  }
}

/** Every page of a file, checked, and the flags its parts raised. */
export type PagesScan = Omit<CheckPartResult, "chunks"> & {
  pages: PageEntry[];
};

/**
 * Check every page of a file.
 *
 * @param source The pages' extracted text.
 * @param target The chat draft the review is for.
 * @param ask Message sender that throws on error responses.
 * @param isCurrent Whether this scan is still wanted.
 * @param beforePage Called with each page before it's checked.
 * @returns The checked pages, or nothing once the scan isn't wanted.
 * @throws When nothing could be checked.
 */
export async function scanPages(
  source: readonly PdfPage[],
  target: PdfDraft,
  ask: PdfAsk,
  isCurrent: () => boolean,
  beforePage: (page: PdfPage) => void,
): Promise<PagesScan | undefined> {
  const result: PagesScan = { pages: [], modelDown: false, maskOnly: false };
  const splits = { left: MAX_SPLITS };
  for (const page of source) {
    const entry: PageEntry = { page, chunks: [], unchecked: [], setAside: [] };
    result.pages.push(entry);
    for (const chunk of pdfChunks(page.text)) {
      if (!isCurrent()) return undefined;
      beforePage(page);
      const part = await checkPart(
        entry,
        chunk,
        target,
        splits,
        ask,
        isCurrent,
      );
      if (!isCurrent()) return undefined;
      if (part.holdUnchecked !== undefined)
        result.holdUnchecked = part.holdUnchecked;
      result.modelDown ||= part.modelDown;
      if (part.reversibleManual !== undefined)
        result.reversibleManual = part.reversibleManual;
      result.maskOnly ||= part.maskOnly;
      entry.chunks.push(...part.chunks);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }
  if (!isCurrent()) return undefined;
  if (!result.pages.some((entry) => entry.chunks.length))
    throw new Error("pdf_failed");
  for (const entry of result.pages) setAsideCrossChunk(entry);
  return result;
}

/**
 * Give values a new scan found again the choices made for them. Redact always
 * carries over. Keep doesn't when the value's type changed, such as when it
 * matches a new flag rule.
 *
 * @param from The pages as reviewed.
 * @param to The same pages, checked again.
 */
export function carryActions(
  from: readonly PageEntry[],
  to: readonly PageEntry[],
): void {
  for (const [index, entry] of to.entries()) {
    const before = new Map(
      pageFindings(from[index]).map((f) => [`${f.start}:${f.end}`, f]),
    );
    for (const chunk of entry.chunks)
      for (const finding of chunk.findings) {
        const old = before.get(
          `${chunk.start + finding.start}:${chunk.start + finding.end}`,
        );
        if (
          old?.action === "redact" ||
          (old?.action === "keep" && old.entityType === finding.entityType)
        )
          finding.action = old.action;
      }
  }
}

/**
 * The masks the user added, fitted to a new scan. A mask that partly overlaps
 * a new value grows to cover both. Added text set to Keep is dropped, since it
 * stays as written either way and would hide a new match.
 *
 * @param entries The checked pages.
 * @param masks The masks added so far.
 * @param reversible Whether added text can still use Mask.
 * @returns The masks to review with those pages.
 * @throws When a mask can't be applied to the new scan.
 */
export function carryMasks(
  entries: readonly PageEntry[],
  masks: readonly Overlay[],
  reversible: boolean,
): Overlay[] {
  let result: Overlay[] = [];
  for (const mask of masks) {
    if (mask.action === "keep") continue;
    const entry = entries[mask.pageIndex];
    const findings = pageFindings(entry);
    const next = { ...mask };
    if (!reversible) next.action = "redact";
    for (;;) {
      const others = onPage(result, next.pageIndex);
      const crossed = [...findings, ...others].find(
        (item) => overlaps(item, next) && !covers(next, item),
      );
      if (!crossed) break;
      next.start = Math.min(next.start, crossed.start);
      next.end = Math.max(next.end, crossed.end);
    }
    const inside = onPage(result, next.pageIndex).filter((m) =>
      covers(next, m),
    );
    if (inside.some((m) => m.action === "redact")) next.action = "redact";
    result = result.filter((m) => !inside.includes(m));
    next.original = entry.page.text.slice(next.start, next.end);
    validateRange(entry.page.text, next, findings, []);
    if (entry.unchecked.some((part) => overlaps(part, next)))
      throw new Error("Text you added couldn't be checked.");
    result.push(next);
  }
  return result;
}

/** Assemble the approved output text across all pages and chunks. */
export function approvedText(
  pages: readonly PageEntry[],
  finalChunks: readonly FinalChunk[],
  response: PdfPreviewResponse,
): string {
  return pages
    .map((_, pageIndex) =>
      finalChunks
        .filter((chunk) => chunk.pageIndex === pageIndex)
        .map((chunk) => {
          // Text that couldn't be checked goes in as written
          if (!chunk.checked) return chunk.text;
          const result = response.chunks.find((item) => item.id === chunk.id);
          if (!result) throw new Error("pdf_preview_incomplete");
          return result.text;
        })
        .join(""),
    )
    .join("\n\n");
}
