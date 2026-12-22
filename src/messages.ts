/**
 * Messages between the content script, the service worker and the offscreen
 * document.
 *
 * Prompt text stays inside the extension. Optional usage counts have a
 * separate, fixed vocabulary and never include these messages.
 */

import type { Settings } from "./settings";

/** Why a page isn't being checked, shown on the toolbar icon and page tab. */
export const NO_CHAT_BOX =
  "datafog can't find the chat box, so this page isn't being checked. Try reloading it.";

/** The same, when a DataFog update is waiting that may fix it. */
export const NO_CHAT_BOX_UPDATE =
  "datafog can't find the chat box, so this page isn't being checked. A datafog update is ready and may fix this: open datafog and choose Update now.";

export type Request =
  | {
      type: "scan";
      seq: number;
      text: string;
      tabId?: number;
      keep?: KeepPlace[];
      redact?: KeepPlace[];
      phrases?: string[];
    }
  | {
      type: "select";
      seq: number;
      text: string;
      tabId?: number;
      previewId: string;
      /** Inline review only refreshes its reservation before Apply. */
      previewOnly?: true;
      keep: KeepPlace[];
      redact?: KeepPlace[];
      phrases?: string[];
    }
  | { type: "pseudonymize"; text: string; previewId?: string }
  | { type: "apply"; phrases?: string[]; text: string; previewId: string }
  | { type: "protection"; protected: boolean }
  | { type: "block-sends" }
  | { type: "restore"; text: string }
  | { type: "always-flag"; phrases: string[] }
  | { type: "settings-get" }
  | { type: "forget-draft"; tabId?: number };

/** A content script request that needs Core. */
export type CoreRequest = Exclude<
  Request,
  | { type: "pseudonymize" }
  | { type: "apply" }
  | { type: "protection" }
  | { type: "block-sends" }
  | { type: "restore" }
  | { type: "always-flag" }
  | { type: "settings-get" }
>;

/**
 * A side panel request. Only extension pages may send these: they carry the
 * password, and the review shows the original values.
 */
export interface PdfDraft {
  tabId: number;
  url: string;
  text: string;
  revision: number;
  documentId: string;
}
export interface PdfFinding extends KeepPlace {
  entityType: string;
  original: string;
  action: "replace" | "redact" | "keep";
}
export interface PdfPreviewChunk {
  manual?: import("./pdf-manual").Manual[];
  id: string;
  text: string;
  findings: PdfFinding[];
  policyVersion: string;
}
export interface PdfPreviewResponse {
  previewId: string;
  policyVersion: string;
  chunks: { id: string; text: string; edits: RedactEdit[] }[];
}
export type PdfRequest =
  | { type: "pdf-preview"; draft: PdfDraft; chunks: PdfPreviewChunk[] }
  | {
      type: "pdf-apply";
      draft: PdfDraft;
      previewId: string;
      policyVersion: string;
    }
  | { type: "pdf-preview-cancel"; previewId: string }
  | { type: "pdf-target"; windowId: number }
  | { type: "pdf-check-target"; draft: PdfDraft }
  | { type: "pdf-scan"; text: string; draft: PdfDraft }
  | { type: "pdf-insert"; draft: PdfDraft; text: string };

export type PanelRequest =
  | PdfRequest
  /** autoUnlock: the panel just opened, so a remembered device may unlock. */
  | { type: "vault-status"; autoUnlock?: boolean }
  | { type: "update-status" }
  | { type: "vault-delete" }
  | { type: "forget-original"; marker: string }
  /** Replace a value remembered as not sensitive again. */
  | { type: "choice-clear"; entityType: string; value: string }
  | { type: "always-allow"; entityType: string; value: string }
  | { type: "settings-save"; settings: Settings };

/** A vault request the service worker forwards to the offscreen document. */
export type VaultRequest =
  | PanelRequest
  | { type: "restore"; text: string }
  | { type: "pseudonymize"; text: string; tabId: number; previewId?: string }
  | {
      type: "apply";
      phrases?: string[];
      text: string;
      tabId: number;
      previewId: string;
    }
  | { type: "always-flag"; phrases: string[] }
  | { type: "settings-get" };

/**
 * A request the service worker forwards to the offscreen document. Offscreen
 * documents can't read chrome.storage, so the settings and the vault's
 * routing travel with it.
 */
export interface OffscreenRequest {
  target: "offscreen";
  request: CoreRequest | VaultRequest;
  settings: Settings;
  routing?: VaultRouting | null;
  legacySettings?: Partial<Settings>;
  host?: string;
}

/** A request the service worker sends a chat tab. */
export type TabRequest =
  | { type: "pdf-draft" }
  | { type: "pdf-check"; draft: PdfDraft }
  | { type: "pdf-insert-approved"; draft: PdfDraft; text: string }
  /** Mask selection was chosen from the right-click menu. */
  | { type: "mask-selection" }
  /** Values marked not sensitive changed; check the chat box again. */
  | { type: "recheck"; policyVersion?: string };

/** Tells an open side panel the vault or its review changed. */
export interface PanelNotice {
  target: "panel";
  type: "vault-changed" | "update-ready";
}

/**
 * Where the workspace lives in the vault: public identifiers, base64, kept in
 * chrome.storage.local so the vault can be reopened.
 */
export interface VaultRouting {
  /** New automatic-only stores have no user-held recovery password. */
  automatic?: boolean;
  /** Once set, missing preference ciphertext is corruption, never defaults. */
  preferences?: 1;
  recordId: string;
  namespace: string;
}

export type VaultState = "none" | "locked" | "unlocked";

/** One value a review would replace, shown only in the side panel. */
export interface KeepPlace {
  start: number;
  end: number;
}

export interface ReviewItem {
  action?: "replace" | "redact" | "keep";
  start?: number;
  end?: number;
  kept?: boolean;
  entityType: string;
  original: string;
  marker: string;
}

/** A value the user marked not sensitive; Core leaves it as is. */
export interface ValueChoice {
  entityType: string;
  value: string;
}

export interface VaultStatus {
  state: VaultState;
  access?: "ready" | "unavailable";
  commit?:
    "idle" | "saving" | "confirmed" | "uncertain" | "reconciling" | "failed";
  deletion?: "idle" | "deleting" | "complete" | "partial-failure";
  originals?: ReviewItem[];
  policyVersion?: string;
  /** Pseudonymize was asked for while locked; unlocking prepares it. */
  waiting: boolean;
  review: ReviewItem[] | null;
  /**
   * Why the last Pseudonymize couldn't be prepared or saved. Not named error,
   * which marks a failed response.
   */
  reviewError: string | null;
  /** When this device stops unlocking the vault, or null if not remembered. */
  rememberedUntil: number | null;
  /** Values marked not sensitive; empty while locked. */
  notSensitive: ValueChoice[];
}

export interface CreatedVault {
  status: VaultStatus;
  routing: VaultRouting;
}

/** The text a review was prepared from, and its tab. */
/** A marker and the original value it stands for. */
export interface RestoredValue {
  marker: string;
  original: string;
}

/** An answer with its markers restored, and how many were and weren't. */
export interface Restored {
  text: string;
  restored: number;
  unrestored: number;
}

/** What the vault restored, with each marker's value to show in the page. */
export interface RestoredWithValues extends Restored {
  values: RestoredValue[];
}

export interface ReviewSource {
  tabId: number;
  text: string;
}

/** A saved Pseudonymize, ready to apply to its tab's chat box. */
export interface Pseudonymized extends ReviewSource {
  response: RedactResponse;
}

/**
 * A value found but set aside because it couldn't be checked with the rest,
 * such as one that clashes with another finding. It's left as typed, and
 * counts as unresolved until the user deals with it.
 */
export interface UnresolvedSpan {
  /** UTF-16 offsets in the text that was checked. */
  start: number;
  end: number;
  entityType: string;
}

/** A review reservation does not determine whether it is safe to send. */
export interface PreviewResponse {
  seq: number;
  policyVersion?: string;
  findings?: ReviewItem[];
  previewId?: string;
  enabled: boolean;
  /**
   * The vault can't be reached, so values can only be masked for good:
   * Reversible mask is unavailable.
   */
  maskOnly?: boolean;
}

export interface ScanResponse extends PreviewResponse {
  counts: Record<string, number>;
  /** Values that couldn't be checked; none when everything was. */
  unresolved?: UnresolvedSpan[];
  /** Names and addresses weren't checked, because the model is down. */
  modelUnavailable?: boolean;
  blockSends: boolean;
}

export interface BlockSendsResponse {
  blockSends: boolean;
}

/** One redaction: a range of the original text and the label replacing it. */
export interface RedactEdit {
  /** UTF-16 offsets, as JavaScript strings index. */
  start: number;
  end: number;
  replacement: string;
}

/**
 * Apply non-overlapping edits, sorted by ascending `start` offset, to text.
 *
 * @param text The original text.
 * @param edits Edits sorted by ascending `start`.
 * @returns The edited text.
 */
export function applyEdits(text: string, edits: readonly RedactEdit[]): string {
  let result = text;
  for (const edit of edits.toReversed())
    result =
      result.slice(0, edit.start) + edit.replacement + result.slice(edit.end);
  return result;
}

export interface ApplyResponse extends RedactResponse {
  applied: true;
  replaced: number;
  redacted: number;
  saved: boolean;
  warning?: string;
}

export interface RedactResponse {
  text: string;
  edits: RedactEdit[];
}

/** Errors carry a code only, never prompt text. */
export interface ErrorResponse {
  error: string;
}

/**
 * An error carrying only a code, as every response does.
 *
 * @param code The error code.
 * @returns The error.
 */
export function coded(code: string): Error & { code: string } {
  return Object.assign(new Error(code), { code });
}

/**
 * The code of a thrown error. A Core error reports its catalog code with
 * the specific failure after it, such as
 * `review.overlapping_findings (review_conflict)`.
 *
 * @param error What was thrown.
 * @returns Its code, or a generic one.
 */
export function codeOf(error: unknown): string {
  if (typeof error !== "object" || error === null) return "datafog_failed";
  const code = "code" in error ? error.code : undefined;
  const detail = "detail" in error ? error.detail : undefined;
  if (typeof code !== "string") return "datafog_failed";
  return typeof detail === "string" && detail !== code
    ? `${code} (${detail})`
    : code;
}

/**
 * Send a request to the service worker, returning an error response instead of
 * throwing when the extension reloaded or gave no answer.
 *
 * @param request The request.
 * @returns The response, or an error code if messaging failed.
 */
export async function ask<T>(
  request: Request | PanelRequest,
): Promise<T | ErrorResponse> {
  try {
    const response = await chrome.runtime.sendMessage<
      Request | PanelRequest,
      T | ErrorResponse | undefined
    >(request);
    return response ?? { error: "no_response" };
  } catch {
    // The extension was reloaded or the service worker couldn't be reached
    return { error: "extension_reloaded" };
  }
}

/**
 * Reduce a failure to a code, so prompt text never lands in a log.
 *
 * @param error What was thrown.
 * @returns An error response.
 */
export function toError(error: unknown): ErrorResponse {
  return { error: codeOf(error) };
}
