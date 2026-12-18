/** Shared workspace helpers used by the vault host and PDF review coordinator. */

import type { FogVaultWorkspace } from "@datafog/core-fogvault-browser";
import type { WorkspaceFinding, WorkspacePreview } from "@datafog/wasm";

import {
  applyEdits,
  type RedactEdit,
  type RedactResponse,
  type UnresolvedSpan,
} from "./messages";

/** The parts of Core's adapter the host uses. */
export type Owner = Pick<
  FogVaultWorkspace,
  | "prepareBatch"
  | "prepare"
  | "prepareReview"
  | "review"
  | "prepareForget"
  | "preparePolicyChanges"
  | "policy"
  | "commit"
  | "lock"
  | "closed"
  | "restoreReport"
>;

/**
 * The edits a saved change makes to the chat box, in order.
 *
 * @param preview The change's preview of the text.
 * @param source The original text.
 * @returns The new text and each edit, in UTF-16 positions.
 */
export function editsOf(
  preview: WorkspacePreview,
  source: string,
): RedactResponse {
  const edits: RedactEdit[] = preview.transformations
    .map((item) => ({
      start: item.sourceUtf16Range.start,
      end: item.sourceUtf16Range.end,
      replacement: preview.text.slice(
        item.outputUtf16Range.start,
        item.outputUtf16Range.end,
      ),
    }))
    .toSorted((a, b) => a.start - b.start);
  // The preview's own text may hold filler where a placeholder was hidden
  return { text: applyEdits(source, edits), edits };
}

/**
 * Where a review finding is in its text, as the chat box counts.
 *
 * @param text The text.
 * @param finding The finding, placed in UTF-8 bytes as Core counts.
 * @returns Its place in UTF-16 units, and its type.
 */
export function spanIn(
  text: string,
  finding: WorkspaceFinding,
): UnresolvedSpan {
  const bytes = new TextEncoder().encode(text);
  const at = (offset: number) =>
    new TextDecoder().decode(bytes.subarray(0, offset)).length;
  return {
    start: at(finding.range.start),
    end: at(finding.range.end),
    entityType: finding.entityType,
  };
}
