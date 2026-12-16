import { covers, validateManual } from "./pdf-manual";
import { customEdit } from "./pdf-custom";
/**
 * A review that masks values for good, for when the vault can't be reached
 * and originals can't be saved. It holds one draft's findings so choices and
 * Apply act on exactly what was shown.
 */

import type {
  ApplyResponse,
  KeepPlace,
  PdfDraft,
  PdfPreviewChunk,
  PdfPreviewResponse,
  RedactEdit,
  ReviewItem,
} from "./messages";

/** A shown review, waiting for choices or Apply. */
interface Held {
  id: string;
  text: string;
  tabId: number;
  policyVersion: string;
  findings: ReviewItem[];
}

/**
 * Whether a place is one of a list's.
 *
 * @param findings The values or places to look in.
 * @param place The place.
 * @returns Whether one sits exactly there.
 */
function isFinding(
  findings: readonly { start?: number; end?: number }[],
  place: KeepPlace,
): boolean {
  return findings.some(
    (item) => item.start === place.start && item.end === place.end,
  );
}

export class MaskOnly {
  private held: Held | null = null;

  /**
   * Show a draft's values, all masked for good except those left out.
   *
   * @param text The draft.
   * @param findings Its values, from a fresh check.
   * @param tabId The draft's tab.
   * @param policyVersion The settings the values were found under.
   * @param keep Values to leave out.
   * @returns The values and an ID for choosing among them.
   */
  preview(
    text: string,
    findings: ReviewItem[],
    tabId: number,
    policyVersion: string,
    keep: KeepPlace[] = [],
  ): { findings: ReviewItem[]; previewId?: string } {
    this.held = null;
    if (findings.length === 0) return { findings };
    this.held = {
      id: crypto.randomUUID(),
      text,
      tabId,
      policyVersion,
      findings,
    };
    return this.choose(keep.filter((place) => isFinding(findings, place)));
  }

  /**
   * Leave out the chosen values. Every other value is masked for good, since
   * nothing can be reversibly masked without the vault.
   *
   * @param text The draft.
   * @param tabId The draft's tab.
   * @param previewId The shown review's ID.
   * @param policyVersion The settings now.
   * @param keep Values to leave out.
   * @returns The values and a new ID.
   */
  select(
    text: string,
    tabId: number,
    previewId: string,
    policyVersion: string,
    keep: KeepPlace[],
  ): { findings: ReviewItem[]; previewId: string } {
    const held = this.current(text, tabId, previewId, policyVersion);
    if (!keep.every((place) => isFinding(held.findings, place)))
      throw Object.assign(new Error(), { code: "selection_invalid" });
    return this.choose(keep);
  }

  /**
   * Mask the shown values that weren't left out.
   *
   * @param text The draft.
   * @param tabId The draft's tab.
   * @param previewId The shown review's ID.
   * @param policyVersion The settings now.
   * @returns The masked draft; nothing is saved.
   */
  apply(
    text: string,
    tabId: number,
    previewId: string,
    policyVersion: string,
  ): ApplyResponse {
    const held = this.current(text, tabId, previewId, policyVersion);
    const edits: RedactEdit[] = held.findings
      .filter((item) => item.action === "redact")
      .map((item) => ({
        start: item.start!,
        end: item.end!,
        replacement: item.marker,
      }))
      .toSorted((a, b) => a.start - b.start);
    if (!edits.length)
      throw Object.assign(new Error(), { code: "nothing_found" });
    this.held = null;
    let result = text;
    for (const edit of edits.toReversed())
      result =
        result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
    return {
      text: result,
      edits,
      applied: true,
      replaced: 0,
      redacted: edits.length,
      saved: false,
    };
  }

  /** Forget the shown review. */
  drop(): void {
    this.held = null;
  }

  /**
   * The shown review, if it's still for this draft and these settings.
   *
   * @param text The draft.
   * @param tabId The draft's tab.
   * @param previewId The ID it was shown with.
   * @param policyVersion The settings now.
   * @returns The review.
   */
  private current(
    text: string,
    tabId: number,
    previewId: string,
    policyVersion: string,
  ): Held {
    const held = this.held;
    if (
      !held ||
      held.id !== previewId ||
      held.text !== text ||
      held.tabId !== tabId ||
      held.policyVersion !== policyVersion
    )
      throw Object.assign(new Error(), { code: "preview_expired" });
    return held;
  }

  /**
   * Mark which values are left out, and give the review a new ID.
   *
   * @param keep Values to leave out.
   * @returns The values and the new ID.
   */
  private choose(keep: KeepPlace[]): {
    findings: ReviewItem[];
    previewId: string;
  } {
    const held = this.held!;
    held.findings = held.findings.map((item) => {
      const kept = isFinding(keep, { start: item.start!, end: item.end! });
      return { ...item, kept, action: kept ? "keep" : "redact" };
    });
    held.id = crypto.randomUUID();
    return { findings: held.findings, previewId: held.id };
  }
}

/**
 * Fail as an expired review does.
 *
 * @returns The error to throw.
 */
function expired(): Error {
  return Object.assign(new Error(), { code: "pdf_review_expired" });
}

/**
 * Whether a file's parts are ones a PDF review could have shown: few enough,
 * small enough, each named once, and all checked under these settings.
 *
 * @param chunks The parts.
 * @param policyVersion The settings now.
 * @returns Whether they are.
 */
export function pdfChunksValid(
  chunks: PdfPreviewChunk[],
  policyVersion: string,
): boolean {
  return (
    Array.isArray(chunks) &&
    chunks.length > 0 &&
    chunks.length <= 200 &&
    new Set(chunks.map((chunk) => chunk.id)).size === chunks.length &&
    chunks.every(
      (chunk) =>
        typeof chunk.id === "string" &&
        typeof chunk.text === "string" &&
        chunk.text.length <= 10000 &&
        chunk.policyVersion === policyVersion &&
        Array.isArray(chunk.findings),
    ) &&
    chunks.reduce((total, chunk) => total + chunk.text.length, 0) <= 1_000_000
  );
}

/**
 * A PDF review that masks values for good, for when the vault can't be
 * reached. It holds the one preview shown so Insert and Copy use exactly it.
 */
export class MaskOnlyPdf {
  private held: { response: PdfPreviewResponse; draftKey: string } | null =
    null;

  /**
   * Mask every value in a file's parts that wasn't left out.
   *
   * @param chunks The parts, with the choices made for each value.
   * @param found Each part's values, from a fresh check, in the same order.
   * @param draft The chat draft the review is for.
   * @param policyVersion The settings now.
   * @returns The masked parts and an ID for inserting them.
   */
  preview(
    chunks: PdfPreviewChunk[],
    found: ReviewItem[][],
    draft: PdfDraft,
    policyVersion: string,
  ): PdfPreviewResponse {
    this.held = null;
    if (
      !pdfChunksValid(chunks, policyVersion) ||
      found.length !== chunks.length
    )
      throw expired();
    validateManual(chunks);
    if (chunks.some((c) => c.manual?.some((m) => m.action === "replace")))
      throw expired();
    const response: PdfPreviewResponse = {
      previewId: crypto.randomUUID(),
      policyVersion,
      chunks: chunks.map((chunk, index) => {
        const values = found[index];
        // Every value shown must be one found now, and none can be kept
        // reversibly without the vault
        if (
          values.length !== chunk.findings.length ||
          new Set(chunk.findings.map((f) => f.start + ":" + f.end)).size !==
            values.length ||
          chunk.findings.some(
            (chosen) =>
              !["redact", "keep"].includes(chosen.action) ||
              !values.some(
                (item) =>
                  item.start === chosen.start &&
                  item.end === chosen.end &&
                  item.original === chosen.original &&
                  item.entityType === chosen.entityType,
              ),
          )
        )
          throw expired();
        const manual = chunk.manual ?? [];
        const edits: RedactEdit[] = [
          ...manual.map(customEdit),
          ...values
            .filter(
              (v) =>
                !manual.some((m) =>
                  covers(m, { start: v.start!, end: v.end! }),
                ),
            )
            .filter((item) =>
              chunk.findings.some(
                (chosen) =>
                  chosen.start === item.start &&
                  chosen.end === item.end &&
                  chosen.action === "redact",
              ),
            )
            .map((item) => ({
              start: item.start!,
              end: item.end!,
              replacement: item.marker,
            })),
        ].toSorted((a, b) => a.start - b.start);
        let text = chunk.text;
        for (const edit of edits.toReversed())
          text =
            text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
        return { id: chunk.id, text, edits };
      }),
    };
    this.held = { response, draftKey: JSON.stringify(draft) };
    return response;
  }

  /**
   * Hand over the shown preview for Insert or Copy.
   *
   * @param previewId The shown preview's ID.
   * @param draft The chat draft it's for.
   * @param policyVersion The settings now.
   * @returns The preview; nothing is saved.
   */
  apply(
    previewId: string,
    draft: PdfDraft,
    policyVersion: string,
  ): PdfPreviewResponse & { saved: false } {
    const held = this.held;
    if (
      !held ||
      held.response.previewId !== previewId ||
      held.response.policyVersion !== policyVersion ||
      held.draftKey !== JSON.stringify(draft)
    )
      throw expired();
    this.held = null;
    return { ...held.response, saved: false };
  }

  /**
   * Forget the shown preview, if it's this one.
   *
   * @param previewId The preview's ID.
   */
  cancel(previewId: string): void {
    if (this.held?.response.previewId === previewId) this.held = null;
  }

  /** Forget the shown preview. */
  drop(): void {
    this.held = null;
  }
}
