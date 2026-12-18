/**
 * Content script on each chat site: watches the chat box as the user types.
 *
 * Redact and Pseudonymize edit the chat box; Dismiss hides the warning, and the
 * user sends with ChatGPT's own button.
 */

import { InlineReview, type InlineCommit } from "./inline-review";
import { Badge } from "./badge";
import { MODEL_DOWN, VAULT_DOWN } from "./notices";
import {
  type BlockSendsResponse,
  type ErrorResponse,
  type KeepPlace,
  type ReviewItem,
  type RedactResponse,
  type Request,
  type PreviewResponse,
  type ScanResponse,
  type TabRequest,
} from "./messages";
import { watchAnswers } from "./originals";
import { clickSend, watchPage } from "./page";
import { phraseMatches, type MaskAction } from "./mask-controls";
import { loadSettings, saveSettings } from "./settings";
import { claimPage, isRetired, onRetire } from "./single";
import { siteFor } from "./site";
import { PENDING_UPDATE } from "./update";
import { recordUsage } from "./usage-events";
import { recordProcessingFailure } from "./usage-errors";

/** The last redaction or pseudonymization, kept so it can be undone and redone. */
interface Redaction {
  /** The chat box's text without, and with, the redaction. */
  before: string;
  after: string;
  /** The edits from one text to the other. */
  redact: RedactResponse;
  restore: RedactResponse;
}

/** Idle time after the last keystroke before scanning. */
const DEBOUNCE_MS = 400;

/** How long to hold a send for a scan before treating the scan as failed. */
const HOLD_TIMEOUT_MS = 3000;

/** Why a send was held. */
const HELD_WARNING = "Choose how to send this message.";
const HELD_FAILURE = "datafog couldn't check this text, so sending is paused.";

/** How long to look for the chat box before warning it can't be found. */
const FIND_TIMEOUT_MS = 10_000;

// A live copy is already on this page (see single.ts): leave it be
if (!claimPage()) throw new Error("datafog is already running on this page");

const site = siteFor(location.hostname);
const lifecycle = new AbortController();

let composer: HTMLElement | null = null;
let composerListeners: AbortController | null = null;
let timer: number | undefined;
let retryTimer: number | undefined;
let pasteTimer: number | undefined;
let seq = 0;
let lastScanned = "";
let lastContent = "";
type ScanState =
  | { kind: "idle" | "dirty" | "disabled" }
  | { kind: "checking"; text: string; seq: number }
  | { kind: "checked"; text: string; found: boolean; unresolvedOnly: boolean }
  | { kind: "unavailable"; text: string; code: string };
let scanState: ScanState = { kind: "idle" };
let redaction: Redaction | null = null;
let blockSends = false;
type SendState =
  | { kind: "ready" }
  | { kind: "held"; presses: number }
  | { kind: "warned" | "overridden"; text: string };
let sendState: SendState = { kind: "ready" };
let holdTimer: number | undefined;
let sending = false;
let revision = 0;
let operationId = 0;
type ActionState =
  | { kind: "idle" }
  | { kind: "working"; message: string; operationId: number; revision: number }
  | { kind: "complete" | "failed"; message: string }
  | { kind: "superseded"; operationId: number };
let actionState: ActionState = { kind: "idle" };
let applying = false;
let findings: ReviewItem[] = [];
let kept: KeepPlace[] = [];
let redacted: KeepPlace[] = [];
let choicesText = "";
let phrases: string[] = [];
let previewId: string | undefined;
// Whether the last check was made without the vault, so Mask is unavailable
let maskOnly = false;
/** Whether checking is on. Assumed on if the setting can't be read, so a scan reports why. */
let enabled = true;
let autoReplaceOnPaste = false;
let pasteIntent: {
  element: HTMLElement;
  text: string;
  revision: number;
} | null = null;
let pasteEvent = 0;
let settingsError = false;
let expectedPolicyVersion: string | undefined;
let policyRefresh = 0;
/**
 * Load this site's settings again after a first failure, a few times. A copy
 * injected right after an install or update can start while the vault is
 * still opening.
 *
 * @returns The settings.
 */
async function retrySettings(): ReturnType<typeof loadSettings> {
  for (let attempt = 0; ; attempt++) {
    if (isRetired()) throw new Error("retired");
    await new Promise<void>((resolve) => {
      retryTimer = window.setTimeout(
        () => {
          retryTimer = undefined;
          resolve();
        },
        250 * 2 ** attempt,
      );
    });
    if (isRetired()) throw new Error("retired");
    try {
      return await loadSettings(location.hostname);
    } catch (error) {
      if (attempt >= 3) throw error;
    }
  }
}
function applySettings(settings: Awaited<ReturnType<typeof loadSettings>>) {
  if (isRetired() || policyRefresh !== 0) return;
  enabled = settings.enabled;
  inline.shortcuts = settings.keyboardShortcuts;
  autoReplaceOnPaste = settings.autoReplaceOnPaste;
  expectedPolicyVersion = settings.policyVersion ?? expectedPolicyVersion;
  blockSends = settings.enabled && settings.blockSends;
}
const settingsLoaded = loadSettings(location.hostname).then(applySettings, () =>
  retrySettings().then(applySettings, () => {
    if (!isRetired() && policyRefresh === 0) settingsError = true;
  }),
);

const badge = new Badge({
  review: () => inline.start(),
  blur: (on) => inline.setBlur(on),
  pseudonymize: applyComposer,
  undo: undoRedaction,
  redo: redoRedaction,
  send: sendAnyway,
  mode: (original, mode) => void chooseFinding(original, mode),
  modeAll: (mode) => void chooseFinding(null, mode),
  count: (phrase) => unlistedMatches(phrase).length,
  listed: (phrase) =>
    !!composer && phraseMatches(readText(composer), phrase).length > 0,
  add: (phrase) => void addPhrase(phrase),
  retry: () => void refreshPolicy(),
});

const inline = new InlineReview({
  current: () => {
    if (
      !composer?.isConnected ||
      !enabled ||
      settingsError ||
      isRetired() ||
      scanState.kind !== "checked" ||
      actionState.kind === "working" ||
      readText(composer) !== scanState.text
    )
      return undefined;
    return {
      editor: composer,
      text: scanState.text,
      items: findings,
      previewId,
      phrases: [...phrases],
      maskOnly,
      policyVersion: expectedPolicyVersion,
    };
  },
  begin: () => {
    // A voluntary review supersedes even a previously intercepted send.
    dropHeldSend();
    sendState = { kind: "ready" };
    pasteIntent = null;
    badge.holdSend(null);
    updateAction({ kind: "idle" });
    badge.reviewing(true);
  },
  preview: (request) => ask<PreviewResponse>(request),
  nextSeq: () => ++seq,
  rescan: (error) => {
    previewId = undefined;
    const restored = scanNow(true, true);
    if (error) {
      if (actionState.kind !== "failed")
        updateAction({ kind: "failed", message: error });
      badge.showDetails();
    }
    return restored;
  },
  commit: (review) => transform(review),
  undo: undoRedaction,
  flag: (flags) => void saveFlags(flags),
  end: () => badge.reviewing(false),
});

// ChatGPT's editor applies some edits itself, such as Backspace over a
// selection, without an input event; the DOM change still shows them
const edits = new MutationObserver(() => schedule(DEBOUNCE_MS));

/**
 * Find the chat box.
 *
 * @returns The chat box element, or null if it isn't on the page.
 */
function findComposer(): HTMLElement | null {
  for (const selector of site.composers) {
    // A page being swapped out can leave its hidden chat box behind
    const element = Array.from(
      document.querySelectorAll<HTMLElement>(selector),
    ).find((candidate) => candidate.checkVisibility());
    if (element) return element;
  }
  return null;
}

/**
 * Read the chat box's text.
 *
 * @param element The chat box.
 * @returns Its current text.
 */
function readText(element: HTMLElement): string {
  return element instanceof HTMLTextAreaElement
    ? element.value
    : element.innerText;
}

/**
 * Whether two readings of the chat box hold the same text. innerText follows
 * layout, so it gains or loses line breaks as an editor redraws, as ChatGPT's
 * does around a link; whitespace alone doesn't count as a change.
 *
 * @param text One reading.
 * @param other The other, if there is one.
 * @returns Whether they match, ignoring whitespace.
 */
function sameText(text: string, other: string | undefined): boolean {
  return (
    other !== undefined &&
    text.replace(/\s+/g, "") === other.replace(/\s+/g, "")
  );
}

/**
 * Note a change to the chat box since it was last looked at. Runs on every
 * keystroke, so it reads textContent, which needs no layout, not innerText.
 *
 * @param element The chat box.
 * @returns The chat box's contents, or null if they haven't changed.
 */
function newContent(element: HTMLElement): string | null {
  const content =
    element instanceof HTMLTextAreaElement
      ? element.value
      : (element.textContent ?? "");
  if (content === lastContent) return null;
  lastContent = content;
  return content;
}

/**
 * Send a request to the service worker.
 *
 * @param request The request.
 * @returns The response, or an error code if it failed.
 */
async function ask<T extends object>(
  request: Request,
): Promise<T | ErrorResponse> {
  try {
    const response = await chrome.runtime.sendMessage<
      Request,
      T | ErrorResponse | undefined
    >(request);
    return response ?? { error: "no_response" };
  } catch {
    // The extension was reloaded under this page; the old script is orphaned
    return { error: "extension_reloaded" };
  }
}

/**
 * Scan the chat box now.
 *
 * @param force Scan even if the text is unchanged.
 */
async function scanNow(force = false, restoreChoices = false): Promise<void> {
  await settingsLoaded;
  if (isRetired() || !composer) return;
  if (settingsError) {
    scanState = {
      kind: "unavailable",
      text: readText(composer),
      code: "settings_unavailable",
    };
    badge.show({ kind: "failed", code: "settings_unavailable" });
    return;
  }
  // With checking off the badge is greyed out, and nothing is sent to be checked
  if (!enabled) {
    window.clearTimeout(timer);
    scanState = { kind: "disabled" };
    badge.show({ kind: "off" });
    return;
  }
  const text = readText(composer);
  if (!force && scanState.kind !== "dirty" && text === lastScanned) return;
  lastScanned = text;
  if (!inline.active && !restoreChoices) inline.clear();
  if (choicesText !== text) {
    kept = [];
    redacted = [];
    choicesText = text;
    keepPhrases(text);
  }
  // Anything typed since means the redaction no longer lines up with the text
  badge.offer({
    undo: sameText(text, redaction?.after),
    redo: sameText(text, redaction?.before),
  });

  if (!text.trim()) {
    scanState = { kind: "idle" };
    badge.show({ kind: "idle" });
    return;
  }

  // Drop answers to older requests: only the latest text counts
  const mine = ++seq;
  scanState = { kind: "checking", text, seq: mine };
  badge.show({ kind: "checking" });
  const response = await ask<ScanResponse>({
    type: "scan",
    seq: mine,
    text,
    ...draftFlags(),
    ...(kept.length || restoreChoices ? { keep: kept } : {}),
    ...(redacted.length
      ? {
          redact: redacted.filter(
            (place) =>
              !kept.some(
                (skip) => skip.start === place.start && skip.end === place.end,
              ),
          ),
        }
      : {}),
  });
  if (
    isRetired() ||
    mine !== seq ||
    composer === null ||
    readText(composer) !== text
  )
    return;
  if ("error" in response) {
    badge.show({ kind: "failed", code: response.error });
    scanState = { kind: "unavailable", text, code: response.error };
    settleHeldSend(text);
    return;
  }

  if (
    expectedPolicyVersion &&
    response.policyVersion !== expectedPolicyVersion
  ) {
    scanState = { kind: "dirty" };
    badge.show({ kind: "checking" });
    return;
  }
  blockSends = response.blockSends;
  findings = response.findings ?? [];
  previewId = response.previewId;
  maskOnly = response.maskOnly === true;
  badge.setMaskOnly(maskOnly);
  badge.preview(findings.map((f) => ({ ...f, added: addedPhrase(f) })));
  // Values that couldn't be checked stay as typed, so they count as found:
  // a held send waits for the user to deal with them
  const setAside = response.unresolved ?? [];
  const found =
    findings.length > 0 ||
    Object.keys(response.counts).length > 0 ||
    setAside.length > 0;
  scanState = {
    kind: "checked",
    text,
    found,
    unresolvedOnly: !findings.length && setAside.length > 0,
  };
  // What isn't working is said up front, whatever was found
  const notices = [
    ...(response.maskOnly ? [VAULT_DOWN] : []),
    ...(response.modelUnavailable ? [MODEL_DOWN] : []),
  ];
  if (!response.enabled) badge.show({ kind: "off" });
  else
    badge.show(
      found
        ? {
            kind: "found",
            counts: response.counts,
            unresolved: setAside.length,
            notices,
          }
        : { kind: "clean", notices },
    );
  badge.setUnresolved(
    response.enabled
      ? setAside.map(({ start, end, entityType }) => ({
          entityType,
          original: text.slice(start, end),
        }))
      : [],
  );
  badge.inlineMenu(
    response.enabled && previewId ? findings.length : 0,
    inline.shortcuts,
  );
  if (response.enabled) inline.sync();
  const pasted = pasteIntent;
  if (
    pasted &&
    pasted.element === composer &&
    pasted.text === text &&
    pasted.revision === revision &&
    found &&
    previewId &&
    autoReplaceOnPaste &&
    response.enabled &&
    // Without the vault, pasted values aren't masked for good unasked
    !response.maskOnly
  ) {
    pasteIntent = null;
    dropHeldSend();
    void transform("paste");
  } else settleHeldSend(text);
}

/**
 * Whether text has found values the user hasn't chosen an action for.
 *
 * @param text The text.
 * @returns True if it does.
 */
function unresolved(text: string): boolean {
  return (
    scanState.kind === "checked" && scanState.found && text === scanState.text
  );
}

/**
 * Decide whether a send can go ahead, holding it if not.
 *
 * @param repeat Whether this is a held-down key rather than a new press.
 * @returns Whether to let the send through.
 */
function allowSend(repeat: boolean): boolean {
  // A retired copy never holds a send; the newer copy decides
  if (isRetired()) return true;
  const text = composer ? readText(composer) : "";
  if (inline.active) return false;
  if (sending) return sendGoesAhead();
  if (actionState.kind === "working") {
    badge.holdSend("Wait for the current change to finish.");
    return false;
  }
  if (!blockSends || !text.trim()) return sendGoesAhead();
  if (sendState.kind === "overridden" && sendState.text === text)
    return sendGoesAhead();
  if (sendState.kind === "held") {
    if (!repeat) sendState.presses++;
    return false;
  }
  if (
    scanState.kind === "checking" ||
    scanState.kind === "dirty" ||
    text !== lastScanned
  ) {
    holdForScan(text);
    return false;
  }
  if (scanState.kind === "unavailable" && text === scanState.text) {
    sendState = { kind: "warned", text };
    badge.holdSend(HELD_FAILURE);
    return false;
  }
  if (!unresolved(text)) return sendGoesAhead();
  // A native button's pointerdown may have closed the popup. Reopen the
  // same explicit choices on every held send, never bypass the warning.
  warnSend(text);
  return false;
}

/**
 * Clear what a send leaves behind.
 *
 * @returns True, to let the send through.
 */
function sendGoesAhead(): boolean {
  badge.warnFiles(false);
  badge.holdSend(null);
  return true;
}

/**
 * Hold a send until the user chooses an explicit popup action.
 *
 * @param text The text being sent.
 */
function warnSend(text: string): void {
  sendState = { kind: "warned", text };
  badge.holdSend(HELD_WARNING);
}

/**
 * Hold a send until its text has been scanned.
 *
 * @param text The text being sent.
 */
function holdForScan(text: string): void {
  sendState = { kind: "held", presses: 1 };
  window.clearTimeout(timer);
  // Never trap a message behind a scan that doesn't answer
  holdTimer = window.setTimeout(() => {
    if (isRetired()) return;
    seq++;
    scanState = { kind: "unavailable", text, code: "scan_timeout" };
    badge.show({ kind: "failed", code: "scan_timeout" });
    settleHeldSend(text);
  }, HOLD_TIMEOUT_MS);
  if (scanState.kind !== "checking") void scanNow(true);
}

/**
 * Finish a send held for a scan, now that the text's result is in.
 *
 * @param text The text that was scanned.
 */
function settleHeldSend(text: string): void {
  if (sendState.kind !== "held") return;
  dropHeldSend();
  if (scanState.kind === "unavailable" && text === scanState.text) {
    sendState = { kind: "warned", text };
    badge.holdSend(HELD_FAILURE);
  } else if (!unresolved(text)) sendAnyway();
  else warnSend(text);
}

/** Forget a send held for a scan. */
function dropHeldSend(): void {
  if (sendState.kind === "held") sendState = { kind: "ready" };
  window.clearTimeout(holdTimer);
}

/** Send what's in the chat box, past the checks. */
function sendAnyway(): void {
  if (!composer) return;
  // Sending can report again, later, so this text has to stay let through
  sendState = { kind: "overridden", text: readText(composer) };
  sending = true;
  clickSend(composer, site);
  sending = false;
}

/**
 * Scan after the user pauses typing.
 *
 * @param delay Milliseconds to wait; 0 scans on the next tick.
 */
function schedule(delay: number): void {
  if (isRetired()) return;
  if (applying) return;
  window.clearTimeout(timer);
  timer = window.setTimeout(() => void scanNow(), delay);
  const content = composer && newContent(composer);
  if (content === null) return;
  inline.clear();
  badge.inlineMenu(0, inline.shortcuts);

  // Text isn't checked until the scan answers, so show that from the keystroke.
  // Moving seq on drops any answer about the text from before this change
  seq++;
  revision++;
  pasteIntent = null;
  const superseded =
    actionState.kind === "working" || actionState.kind === "superseded"
      ? actionState.operationId
      : undefined;
  operationId++;
  redaction = null;
  keepPhrases(composer ? readText(composer) : "");
  findings = [];
  previewId = undefined;
  badge.preview([]);
  updateAction(
    superseded === undefined
      ? { kind: "idle" }
      : { kind: "superseded", operationId: superseded },
  );
  badge.offer({ undo: false, redo: false });
  scanState = { kind: "dirty" };
  sendState = { kind: "ready" };
  dropHeldSend();
  badge.holdSend(null);
  if (enabled && content.trim()) badge.show({ kind: "checking" });
}

/**
 * Replace the chat box's contents through real edits, so the editor keeps them.
 *
 * Setting innerText directly is undone by ChatGPT's editor. Each line is
 * inserted as typed text, with a paragraph break between lines.
 *
 * @param element The chat box.
 * @param text The new contents.
 */
function replaceText(element: HTMLElement, text: string): void {
  element.focus();

  if (element instanceof HTMLTextAreaElement) {
    // The native setter, bypassing any the page's framework put on the element
    Reflect.set(HTMLTextAreaElement.prototype, "value", text, element);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }

  document.execCommand("selectAll");
  typeLines(element, text);
}

/**
 * Type text over the selection, with the chat box's kind of line break.
 *
 * ChatGPT's editor keeps every line in one paragraph, split by <br>s, and
 * innerText reads each as one newline. Editors with a paragraph per line put
 * two newlines between paragraphs and three more for each blank one, so there
 * n newlines are (n + 1) / 3 paragraph breaks.
 *
 * @param element The chat box.
 * @param text The text, with lines as innerText reads them.
 */
function typeLines(element: HTMLElement, text: string): void {
  if (!text) document.execCommand("delete");
  const oneParagraph = element.children.length <= 1;
  for (const part of text.split(/(\n+)/)) {
    if (part.startsWith("\n")) {
      const breaks = oneParagraph
        ? part.length
        : Math.max(1, Math.round((part.length + 1) / 3));
      const command = oneParagraph ? "insertLineBreak" : "insertParagraph";
      for (let count = 0; count < breaks; count++) {
        document.execCommand(command);
      }
    } else if (part) {
      document.execCommand("insertText", false, part);
    }
  }
}

/**
 * Count a value's occurrences in text that start before a position.
 *
 * @param text The text.
 * @param value The value.
 * @param end Count occurrences starting before this offset.
 * @returns How many there are.
 */
function countBefore(text: string, value: string, end: number): number {
  let count = 0;
  for (
    let at = text.indexOf(value);
    at !== -1 && at < end;
    at = text.indexOf(value, at + value.length)
  ) {
    count++;
  }
  return count;
}

/**
 * Find a value's nth occurrence within a single text node of the chat box.
 *
 * @param root The chat box.
 * @param value The value.
 * @param nth Which occurrence, from 0.
 * @returns A range covering it, or null if it isn't in one text node.
 */
function locate(root: HTMLElement, value: string, nth: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = node.nodeValue ?? "";
    for (
      let at = data.indexOf(value);
      at !== -1;
      at = data.indexOf(value, at + value.length)
    ) {
      if (seen++ < nth) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + value.length);
      return range;
    }
  }
  return null;
}

/**
 * Find a value in the chat box, even across lines: one range from its first
 * line's start to its last line's end, each line in a single text node.
 *
 * @param root The chat box.
 * @param text The chat box's text.
 * @param start Where the value starts in the text.
 * @param end Where it ends.
 * @returns A range covering it, or null if a line isn't in one text node.
 */
function locateSpan(
  root: HTMLElement,
  text: string,
  start: number,
  end: number,
): Range | null {
  const lines = text.slice(start, end).split("\n");
  const first = lines[0];
  const last = lines.at(-1) ?? "";
  if (!first || !last) return null;
  const head = locate(root, first, countBefore(text, first, start));
  if (lines.length === 1 || !head) return head;
  const tail = locate(root, last, countBefore(text, last, end - last.length));
  if (!tail) return null;
  head.setEnd(tail.endContainer, tail.endOffset);
  return head;
}

/** Links that keep their target apart from their text, as ChatGPT's chips do. */
const LINK = "[text-link-href], a[href]";

/**
 * Widen a value's range to the whole link it's in, so the link and the target
 * it holds are replaced with plain text, not just its visible text.
 *
 * @param range The value's range, changed in place.
 * @param replacement What replaces the value.
 * @returns What replaces the range: the link's text with the value replaced,
 *   or null if the value isn't in a link.
 */
function wholeLink(range: Range, replacement: string): string | null {
  const link =
    range.startContainer.parentElement?.closest(LINK) ??
    range.endContainer.parentElement?.closest(LINK);
  if (!link) return null;
  const before = document.createRange();
  before.setStartBefore(link);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEndAfter(link);
  range.setStartBefore(link);
  range.setEndAfter(link);
  return before.toString() + replacement + after.toString();
}

/**
 * Swap each found value for its label with one small edit apiece, so a long
 * prompt with a few values isn't retyped line by line.
 *
 * @param element The chat box.
 * @param text The text that was redacted.
 * @param response The redacted text and where each label goes.
 * @returns Whether every value was found and the chat box now matches.
 */
function replaceValues(
  element: HTMLElement,
  text: string,
  response: RedactResponse,
): boolean {
  const selection = window.getSelection();
  if (!selection) return false;
  element.focus();
  // Last first, so the values before each edit keep their places
  for (let index = response.edits.length - 1; index >= 0; index--) {
    const edit = response.edits[index];
    const range = locateSpan(element, text, edit.start, edit.end);
    if (!range) return false;
    const linked = wholeLink(range, edit.replacement);
    selection.removeAllRanges();
    selection.addRange(range);
    // Typing over a link keeps it, so remove it first
    if (linked !== null) document.execCommand("delete");
    typeLines(element, linked ?? edit.replacement);
  }
  return sameText(readText(element), response.text);
}

function updateAction(state: ActionState): void {
  actionState = state;
  badge.operation(
    "message" in state ? state.message : "",
    state.kind === "working",
  );
}

/**
 * Keep the added phrases that still appear in the draft, so an edit doesn't
 * quietly stop masking them.
 *
 * @param text The draft as it is now.
 */
function keepPhrases(text: string) {
  phrases = phrases.filter((phrase) => phraseMatches(text, phrase).length);
  badge.resetDraft(phrases);
}

function draftFlags() {
  return phrases.length ? { phrases: [...phrases] } : {};
}
function addedPhrase(item: ReviewItem) {
  return phrases.find(
    (phrase) => phrase.toLowerCase() === item.original.toLowerCase(),
  );
}

/**
 * Find a phrase's matches that aren't already inside a listed value, since
 * adding one of those changes nothing.
 *
 * @param phrase The typed phrase.
 * @returns Each match the phrase would add.
 */
function unlistedMatches(phrase: string) {
  if (!composer) return [];
  return phraseMatches(readText(composer), phrase).filter(
    (match) =>
      !findings.some(
        (item) =>
          item.start !== undefined &&
          item.end !== undefined &&
          item.start <= match.start &&
          item.end >= match.end,
      ),
  );
}

async function addPhrase(phrase: string) {
  if (
    !composer ||
    scanState.kind !== "checked" ||
    actionState.kind === "working" ||
    readText(composer) !== scanState.text ||
    !phraseMatches(scanState.text, phrase).length
  )
    return;
  if (phrases.some((p) => p.toLowerCase() === phrase.toLowerCase())) return;
  phrases.push(phrase);
  pasteIntent = null;
  const mine = revision;
  await scanNow(true);
  if (mine !== revision || scanState.kind !== "checked") return;
  if (!findings.some((f) => addedPhrase(f) === phrase)) {
    phrases.pop();
    // Restore the reservation for the visible choices after an overlapping flag.
    await scanNow(true);
    if (mine !== revision || scanState.kind !== "checked") return;
    updateAction({
      kind: "failed",
      message: "Couldn't add that phrase. Check for overlapping values.",
    });
  }
}

/**
 * The text selected in the chat box, or elsewhere on the page.
 *
 * @returns The selection, without spaces around it.
 */
function selectedText(): string {
  const text =
    composer instanceof HTMLTextAreaElement &&
    document.activeElement === composer
      ? composer.value.slice(composer.selectionStart, composer.selectionEnd)
      : (window.getSelection()?.toString() ?? "");
  return text.trim();
}

async function chooseFinding(original: string | null, mode: MaskAction) {
  const places: KeepPlace[] = [];
  const phrase =
    original === null
      ? undefined
      : phrases.find((p) => p.toLowerCase() === original.toLowerCase());
  for (const item of findings) {
    if (
      original !== null &&
      item.original !== original &&
      (!phrase || addedPhrase(item) !== phrase)
    )
      continue;
    if (item.start !== undefined && item.end !== undefined)
      places.push({ start: item.start, end: item.end });
  }
  const other = (p: KeepPlace) =>
    !places.some((place) => place.start === p.start && place.end === p.end);
  await select(
    [...kept.filter(other), ...(mode === "keep" ? places : [])],
    [...redacted.filter(other), ...(mode === "redact" ? places : [])],
  );
}

/**
 * Refresh the preview with new choices, keeping them only once the preview
 * confirms them.
 *
 * @param next The values to leave out.
 * @param nextRedacted The values to mask for good.
 */
async function select(
  next: KeepPlace[],
  nextRedacted: KeepPlace[],
): Promise<void> {
  if (
    !composer ||
    actionState.kind === "working" ||
    scanState.kind !== "checked" ||
    !previewId
  )
    return;
  const text = readText(composer);
  const capturedRevision = revision;
  const mine = ++operationId;
  const scan = ++seq;
  const reservation = previewId;
  previewId = undefined;
  updateAction({
    kind: "working",
    message: "Updating selected previews…",
    operationId: mine,
    revision: capturedRevision,
  });
  const response = await ask<ScanResponse>({
    type: "select",
    text,
    seq: scan,
    previewId: reservation,
    ...draftFlags(),
    keep: next,
    redact: nextRedacted.filter(
      (place) =>
        !next.some(
          (skip) => skip.start === place.start && skip.end === place.end,
        ),
    ),
  });
  if (
    mine !== operationId ||
    scan !== seq ||
    capturedRevision !== revision ||
    !composer ||
    readText(composer) !== text
  )
    return;
  if (
    "error" in response ||
    (expectedPolicyVersion && response.policyVersion !== expectedPolicyVersion)
  ) {
    // Keep the user's intent, but never permit Replace with an unseen token.
    kept = next;
    redacted = nextRedacted;
    await scanNow(true);
    if (mine === operationId && revision === capturedRevision)
      updateAction({
        kind: "failed",
        message:
          "Selection preview was refreshed. Check the selected values before applying.",
      });
    return;
  }
  kept = next;
  redacted = nextRedacted;
  findings = response.findings ?? [];
  previewId = response.previewId;
  maskOnly = response.maskOnly === true;
  badge.setMaskOnly(maskOnly);
  badge.preview(findings.map((f) => ({ ...f, added: addedPhrase(f) })));
  updateAction({ kind: "idle" });
  inline.sync();
}

function keptAutomatic(item: ReviewItem): boolean {
  return (item.kept || item.action === "keep") && !addedPhrase(item);
}

async function transform(
  intent: "paste" | "popup" | InlineCommit,
): Promise<RedactResponse["edits"] | undefined> {
  const review = typeof intent === "object" ? intent : undefined;
  if (!composer || actionState.kind === "working") return undefined;
  if (!review && findings.length > 0 && findings.every((item) => item.kept))
    return undefined;
  const element = composer;
  const text = readText(element);
  const mixed = intent !== "paste";
  const sendAfter =
    intent === "popup" &&
    sendState.kind === "warned" &&
    sendState.text === text;
  const capturedRevision = revision;
  const mine = ++operationId;
  updateAction({
    kind: "working",
    message: mixed ? "Applying choices…" : "Saving originals…",
    operationId: mine,
    revision: capturedRevision,
  });
  const response = await ask<
    RedactResponse & {
      saved?: boolean;
      warning?: string;
      applied?: boolean;
      replaced?: number;
      redacted?: number;
    }
  >(
    mixed
      ? {
          type: "apply",
          text,
          previewId: review?.previewId ?? previewId ?? "",
          ...(review ? { phrases: review.phrases } : draftFlags()),
        }
      : { type: "pseudonymize", text, ...(previewId ? { previewId } : {}) },
  );
  if (
    mine !== operationId ||
    capturedRevision !== revision ||
    composer !== element ||
    readText(element) !== text
  ) {
    if (
      actionState.kind === "superseded" &&
      actionState.operationId === mine &&
      !("error" in response) &&
      response.saved === true
    )
      updateAction({
        kind: "complete",
        message:
          "Originals from the earlier draft were saved. Your newer draft is unchanged.",
      });
    return undefined;
  }
  if (!review && "error" in response && response.error === "preview_expired") {
    previewId = undefined;
    findings = [];
    badge.preview([]);
    updateAction({
      kind: "working",
      message: "Refreshing preview…",
      operationId: mine,
      revision: capturedRevision,
    });
    await scanNow(true);
    if (
      mine === operationId &&
      revision === capturedRevision &&
      composer === element &&
      readText(element) === text
    ) {
      updateAction({
        kind: "failed",
        message:
          "The preview expired and was refreshed. Your draft is unchanged. Check it, then Apply again.",
      });
    }
    return undefined;
  }
  if ("error" in response) {
    if (
      !["nothing_found", "protection_disabled", "extension_reloaded"].includes(
        response.error,
      )
    )
      recordProcessingFailure("mask", response.error);
    updateAction({
      kind: "failed",
      message: `Couldn’t ${mixed ? "apply the choices" : "confirm the encrypted save"}. Your draft is unchanged. Retry the action to reconcile storage. (${response.error})`,
    });
    return undefined;
  }
  const unconfirmedSave =
    (!mixed || (response.replaced ?? 0) > 0) && response.saved !== true;
  if (unconfirmedSave || (mixed && response.applied !== true)) {
    if (unconfirmedSave) recordUsage("vault_error");
    else recordUsage("masking_error");
    updateAction({
      kind: "failed",
      message:
        "The result could not be confirmed. Your draft is unchanged. Retry the action.",
    });
    return undefined;
  }
  if (review) {
    const planned = review.items.filter(
      (item) => !item.kept && item.action !== "keep",
    );
    if (
      planned.length !== response.edits.length ||
      planned.some(({ start, end, marker }, i) => {
        const edit = response.edits[i];
        return (
          !marker ||
          start !== edit.start ||
          end !== edit.end ||
          marker !== edit.replacement
        );
      })
    ) {
      updateAction({
        kind: "failed",
        message:
          "The result differed from the preview. Your draft is unchanged.",
      });
      return undefined;
    }
  }
  const flags = review ? [] : badge.flags();
  // replaceFound rescans the new draft, clearing the previous choices.
  // The vault also skips undecided occurrences during partial Apply.
  // Count a dismissal only for an explicit Keep on a detected detail.
  const dismissed = review
    ? review.items.some(
        (item) =>
          keptAutomatic(item) &&
          review.kept.some(
            (place) => place.start === item.start && place.end === item.end,
          ),
      )
    : findings.some(keptAutomatic);
  const manual =
    review?.manual ||
    (phrases.length > 0 &&
      findings.some(
        (item) =>
          addedPhrase(item) &&
          response.edits.some(
            (edit) => edit.start === item.start && edit.end === item.end,
          ),
      ));
  const applied = await replaceFound(element, text, response, !!review);
  if (
    composer !== element ||
    mine !== operationId ||
    capturedRevision !== revision ||
    (applied && !sameText(readText(element), response.text))
  )
    return undefined;
  updateAction({
    kind: applied ? "complete" : "failed",
    message: applied
      ? mixed
        ? `Applied. ${response.redacted ?? 0} redacted, ${response.replaced ?? 0} masked.${response.saved ? " Originals saved in your vault." : maskOnly ? "" : " Nothing was saved."}`
        : response.warning
          ? "Masked. Originals saved; storage will retry a detail. Placeholders still restore."
          : "Masked. Originals saved in your vault."
      : response.saved === true
        ? "Originals saved, but the editor did not accept the change. Nothing was sent."
        : "The editor didn't take the full change. Check your draft before sending.",
  });
  if (!applied) recordUsage("masking_error");
  else {
    if (response.edits.length) {
      recordUsage("mask_applied");
      if (manual) recordUsage("manual_mask_applied");
      if (dismissed) recordUsage("automatic_finding_dismissed");
      if (!mixed || (response.replaced ?? 0) > 0)
        recordUsage("reversible_masking_used");
    }
    if (!review)
      badge.replaced(response.edits.length, sendAfter, response.redacted);
    if (sendAfter) {
      badge.close();
      sendAnyway();
    }
    if (!review) await saveFlags(flags);
  }
  return applied ? response.edits : undefined;
}

async function saveFlags(flags: string[]) {
  if (!flags.length) return;
  try {
    const settings = await loadSettings();
    await saveSettings({
      ...settings,
      denylist: [...new Set([...settings.denylist, ...flags])],
    });
  } catch {
    updateAction({
      kind: "failed",
      message: "Couldn't save Always flag. Add the phrase in settings.",
    });
  }
}

async function applyComposer(): Promise<void> {
  if (
    !composer ||
    actionState.kind === "working" ||
    scanState.kind !== "checked"
  )
    return;
  if (
    scanState.unresolvedOnly ||
    (findings.length > 0 &&
      findings.every((item) => item.kept || item.action === "keep"))
  ) {
    if (sendState.kind === "warned" && sendState.text === readText(composer)) {
      const flags = badge.flags();
      const dismissed =
        !scanState.unresolvedOnly && findings.some(keptAutomatic);
      badge.close();
      sendAnyway();
      if (dismissed) recordUsage("automatic_finding_dismissed");
      await saveFlags(flags);
    }
    return;
  }
  await transform("popup");
}

async function replaceFound(
  element: HTMLElement,
  text: string,
  response: RedactResponse,
  inlineEdit = false,
): Promise<boolean> {
  if (element !== composer || readText(element) !== text) return false;
  applyEdits(element, text, response);
  const applied = sameText(readText(element), response.text);
  redaction = applied
    ? {
        before: text,
        after: readText(element),
        redact: response,
        restore: restoring(text, response),
      }
    : null;
  if (inlineEdit && applied) {
    // The vault commit and editor readback are complete. Retire the old
    // reservation now. Only protected sends have to wait for the new scan.
    seq++;
    scanState = { kind: "dirty" };
    findings = [];
    previewId = undefined;
    badge.preview([]);
    badge.inlineMenu(0, inline.shortcuts);
    badge.offer({ undo: true, redo: false });
    badge.show({ kind: "checking" });
    void scanNow(true);
  } else await scanNow(true);
  return applied;
}

/** A committed policy invalidates every pending scan and per-draft choice. */
async function refreshPolicy(): Promise<void> {
  inline.clear();
  const refresh = ++policyRefresh;
  const intercepted =
    sendState.kind === "warned" &&
    composer &&
    sendState.text === readText(composer)
      ? sendState.text
      : null;
  pasteIntent = null;
  pasteEvent++;
  answerVisibility.refresh();
  seq++;
  operationId++;
  if (actionState.kind === "working")
    updateAction({ kind: "superseded", operationId: actionState.operationId });
  findings = [];
  previewId = undefined;
  badge.preview([]);
  badge.show({ kind: "checking" });
  sendState =
    intercepted === null
      ? { kind: "ready" }
      : { kind: "warned", text: intercepted };
  dropHeldSend();
  scanState = { kind: "dirty" };
  try {
    const settings = await loadSettings(location.hostname);
    if (refresh !== policyRefresh) return;
    enabled = settings.enabled;
    inline.shortcuts = settings.keyboardShortcuts;
    autoReplaceOnPaste = settings.autoReplaceOnPaste;
    expectedPolicyVersion = settings.policyVersion ?? expectedPolicyVersion;
    settingsError = false;
    blockSends = settings.enabled && settings.blockSends;
  } catch {
    if (refresh !== policyRefresh) return;
    settingsError = true;
    badge.show({ kind: "failed", code: "settings_unavailable" });
    scanState = {
      kind: "unavailable",
      text: composer ? readText(composer) : "",
      code: "settings_unavailable",
    };
    return;
  }
  await scanNow(true);
}

/**
 * Answer the service worker: PDF target checks/insertion, selection masking,
 * or policy rechecks.
 *
 * @param request The request.
 * @returns The response.
 */
const pdfDocumentId = crypto.randomUUID();
// Returning to an earlier URL must not resurrect an old PDF insertion target.
function routeChanged() {
  revision++;
  if (inline.active) {
    inline.clear();
    if (actionState.kind === "working")
      updateAction({
        kind: "superseded",
        operationId: actionState.operationId,
      });
    void scanNow(true, true);
  }
}
window.addEventListener("popstate", routeChanged, { signal: lifecycle.signal });
(window as Window & { navigation?: EventTarget }).navigation?.addEventListener(
  "currententrychange",
  routeChanged,
  { signal: lifecycle.signal },
);
async function answer(request: TabRequest): Promise<object> {
  if (request.type === "pdf-draft") {
    if (!composer) return { error: "no_chat_box" };
    return {
      text: readText(composer),
      revision,
      url: location.href,
      documentId: pdfDocumentId,
    };
  }
  if (request.type === "pdf-check" || request.type === "pdf-insert-approved") {
    if (inline.active) return { error: "pdf_draft_changed" };
    const draft = request.draft;
    if (
      !composer ||
      draft.documentId !== pdfDocumentId ||
      location.href !== draft.url ||
      revision !== draft.revision ||
      readText(composer) !== draft.text
    )
      return { error: "pdf_draft_changed" };
    if (request.type === "pdf-check") return { valid: true };
    const text = draft.text + (draft.text ? "\n\n" : "") + request.text;
    const applied = await replaceFound(composer, draft.text, {
      text,
      edits: [
        {
          start: draft.text.length,
          end: draft.text.length,
          replacement: text.slice(draft.text.length),
        },
      ],
    });
    if (!applied) return { error: "pdf_insertion_unconfirmed" };
    if (composer && sameText(readText(composer), text)) badge.inserted();
    return { inserted: true };
  }
  if (request.type === "mask-selection") {
    if (inline.active) return {};
    const phrase = selectedText();
    if (composer && enabled && !isRetired() && phrase)
      badge.addSelection(phrase);
    return {};
  }
  if (request.type === "recheck") {
    expectedPolicyVersion = request.policyVersion ?? expectedPolicyVersion;
    void refreshPolicy();
    return {};
  }
  return { error: "unknown_request" };
}

/**
 * Change the chat box with edits, retyping it all only when the values can't
 * be edited in place.
 *
 * @param element The chat box.
 * @param text Its current text.
 * @param response The new text and the edits that make it.
 */
function applyEdits(
  element: HTMLElement,
  text: string,
  response: RedactResponse,
): void {
  applying = true;
  try {
    if (
      element instanceof HTMLTextAreaElement ||
      !replaceValues(element, text, response)
    )
      replaceText(element, response.text);
  } finally {
    applying = false;
  }
  // The caller arranges a rescan. Never carry a held send across an edit.
  newContent(element);
  dropHeldSend();
  sendState = { kind: "ready" };
  badge.holdSend(null);
}

/**
 * Work out the edits that take redacted text back to the original.
 *
 * @param text The original text.
 * @param response The redacted text and the edits that made it.
 * @returns The original text and the edits that restore it.
 */
function restoring(text: string, response: RedactResponse): RedactResponse {
  let shift = 0;
  const restored = response.edits.map(({ start, end, replacement }) => {
    const edit = {
      start: start + shift,
      end: start + shift + replacement.length,
      replacement: text.slice(start, end),
    };
    shift += replacement.length - (end - start);
    return edit;
  });
  return { text, edits: restored };
}

/** Put back the values the last redaction replaced. */
function undoRedaction(): void {
  if (!composer || !redaction) return;
  if (!sameText(readText(composer), redaction.after)) return;
  applyEdits(composer, redaction.after, redaction.restore);
  void scanNow(true);
}

/** Redact the same values again. */
function redoRedaction(): void {
  if (!composer || !redaction) return;
  if (!sameText(readText(composer), redaction.before)) return;
  applyEdits(composer, redaction.before, redaction.redact);
  void scanNow(true);
}

/**
 * Start watching a chat box.
 *
 * @param element The chat box.
 */
function bind(element: HTMLElement): void {
  composerListeners?.abort();
  composerListeners = new AbortController();
  const { signal } = composerListeners;
  window.clearTimeout(pasteTimer);
  composer = element;
  if (actionState.kind === "working")
    updateAction({ kind: "superseded", operationId: actionState.operationId });
  phrases = [];
  badge.resetDraft();
  revision++;
  lastScanned = "";
  redaction = null;
  newContent(element);
  // The outer chat box outlasts changes to the editor inside
  badge.attach(element.closest(site.box) ?? element);
  inline.attach(element, element.closest(site.box) ?? element, signal);
  element.addEventListener(
    "input",
    () => {
      schedule(DEBOUNCE_MS);
    },
    { signal },
  );
  edits.disconnect();
  edits.observe(element, {
    characterData: true,
    childList: true,
    subtree: true,
  });
  // Capture before provider bubble handlers insert sanitized paste content;
  // observe the resulting draft on the next tick without preventing the paste.
  element.addEventListener(
    "paste",
    () => {
      const before = readText(element);
      const paste = ++pasteEvent;
      window.clearTimeout(pasteTimer);
      pasteTimer = window.setTimeout(() => {
        if (isRetired() || paste !== pasteEvent || composer !== element) return;
        const text = readText(element);
        schedule(0);
        // schedule may discover a provider edit without an input event.
        if (autoReplaceOnPaste && enabled && text !== before && text.trim())
          pasteIntent = { element, text, revision };
      }, 0);
    },
    { capture: true, signal },
  );
  void ask({ type: "protection", protected: true });
  void ask<BlockSendsResponse>({ type: "block-sends" }).then((response) => {
    if (!isRetired() && !("error" in response))
      blockSends = response.blockSends;
  });
  void scanNow(true);
}

// ChatGPT re-renders the chat box when switching conversations, and moves it
// between layouts, such as to the middle of a new chat, without resizing it
let composerFrame = 0;
function checkComposer(): void {
  if (composerFrame) {
    cancelAnimationFrame(composerFrame);
    composerFrame = 0;
  }
  if (isRetired()) return;
  const element = findComposer();
  if (element && element !== composer) bind(element);
  else if (!element) inline.clear();
  else {
    badge.reposition();
    inline.reposition();
  }
}
const composers = new MutationObserver(() => {
  if (isRetired()) return;
  if (!composer?.isConnected || !composer.checkVisibility()) {
    checkComposer();
    return;
  }
  if (!composerFrame) composerFrame = requestAnimationFrame(checkComposer);
});
composers.observe(document.documentElement, { childList: true, subtree: true });

const onMessage = (
  request: TabRequest,
  _sender: chrome.runtime.MessageSender,
  respond: (response?: unknown) => void,
): boolean => {
  if (isRetired()) return false;
  void answer(request)
    .then(respond)
    .catch(() => {
      try {
        respond({ error: "content_failed" });
      } catch {
        // Response channel may already be closed
      }
    });
  return true;
};
chrome.runtime.onMessage.addListener(onMessage);

// Only bootstrap notices are read here; policy itself comes from encrypted storage.
const onStorageChanged = (
  changes: Record<string, chrome.storage.StorageChange>,
  area: string,
): void => {
  if (isRetired() || area !== "local") return;
  if (PENDING_UPDATE in changes && missing && !composer) void warnMissing();
  if (
    "policyVersion" in changes &&
    typeof changes.policyVersion.newValue === "string"
  )
    expectedPolicyVersion = changes.policyVersion.newValue;
  if ("settings" in changes || "policyVersion" in changes) void refreshPolicy();
};
chrome.storage.onChanged.addListener(onStorageChanged);

const answerVisibility = watchAnswers(site, async (text) =>
  ask({ type: "restore", text }),
);

/** Whether the chat box went unfound for the whole wait. */
let missing = false;

/**
 * Warn that the chat box is missing, and that an update may fix it if one is
 * waiting.
 */
async function warnMissing(): Promise<void> {
  if (isRetired()) return;
  const response = await ask<{ updateReady?: boolean }>({
    type: "protection",
    protected: false,
  });
  // Found while asking
  if (isRetired() || composer) return;
  const ready = !("error" in response) && response.updateReady === true;
  badge.show({
    kind: "failed",
    code: ready ? "update_ready_no_composer" : "no_composer",
  });
}

const stopWatchingPage = watchPage(() => composer, {
  send: allowSend,
  files: () => {
    if (!isRetired()) badge.warnFiles(true);
  },
  reviewControl: (target) => inline.owns(target),
  reviewKey: (event) => !isRetired() && inline.key(event),
  popupKey: (event) => !isRetired() && badge.keyboard(event),
});

const initial = findComposer();
if (initial) bind(initial);

const findTimer = window.setTimeout(() => {
  if (isRetired() || composer) return;
  missing = true;

  void warnMissing();
}, FIND_TIMEOUT_MS);

// Handed over to a newer copy: take down everything this copy owns
onRetire(() => {
  lifecycle.abort();
  composerListeners?.abort();
  composerListeners = null;
  composer = null;
  window.clearTimeout(timer);
  window.clearTimeout(retryTimer);
  window.clearTimeout(pasteTimer);
  window.clearTimeout(findTimer);
  if (composerFrame) {
    cancelAnimationFrame(composerFrame);
    composerFrame = 0;
  }
  dropHeldSend();
  stopWatchingPage();
  composers.disconnect();
  edits.disconnect();
  answerVisibility.dispose();
  inline.destroy();
  badge.destroy();
  try {
    chrome.runtime?.onMessage?.removeListener?.(onMessage);
  } catch {
    // Best effort: an orphaned copy's extension context may already be gone
  }
  try {
    chrome.storage?.onChanged?.removeListener?.(onStorageChanged);
  } catch {
    // Best effort: an orphaned copy's extension context may already be gone
  }
});
