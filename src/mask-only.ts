/**
 * A review that masks values for good, for when the vault can't be reached
 * and originals can't be saved. It holds one draft's findings so choices and
 * Apply act on exactly what was shown.
 */

import type {
  ApplyResponse,
  KeepPlace,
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
      }));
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
