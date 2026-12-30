import {
  type MaskAction,
  actionControl,
  addField,
  explanation,
  countMatches,
} from "./mask-controls";
import { MANUAL_REASON, selectionDisabledReason } from "./pdf-manual";
import { clearSelectionBar, selectionBar } from "./pdf-selection";
/** Shared document view; only mounted inside extension-owned pages. */
import { VAULT_DOWN_REASON } from "./notices";

export type PdfViewMode = "original" | "as-sent";
export type PdfViewAction = MaskAction;
export interface PdfViewFinding {
  id: string;
  start: number;
  end: number;
  original: string;
  entityType: string;
  action: PdfViewAction;
  manual?: boolean;
  selection?: boolean;
  replacement?: string;
}
export interface PdfViewPage {
  pageNumber: number;
  text: string;
  warnings: string[];
  findings: PdfViewFinding[];
}
export interface PdfViewerSnapshot {
  reviewId?: string;
  revision?: number;
  reversibleManual?: boolean;
  canUndo?: boolean;
  sealed?: boolean;
  fileName: string;
  pages: PdfViewPage[];
  pageIndex: number;
  working: boolean;
  status: string;
  mode?: PdfViewMode;
  selectedId?: string;
  /** Whether the vault can't be opened, so only Redact and Keep are available. */
  maskOnly?: boolean;
  /** Whether Insert and Copy wait until unchecked text is acknowledged. */
  holding?: boolean;
  /** Whether an exact preview is ready for Insert and Copy. */
  previewReady?: boolean;
  /** Whether names and addresses weren't checked in this document. */
  modelDown?: boolean;
  /** Whether settings changed since the scan, so Insert and Copy wait. */
  stale?: boolean;
  /** Whether the document is being checked again. */
  rescanning?: boolean;
}
export type PdfViewerCommand =
  | {
      type: "manual";
      choice?: "redact" | "replace";
      pageIndex: number;
      start: number;
      end: number;
    }
  | { type: "phrase"; phrase: string }
  | { type: "undo-mask" }
  | { type: "action"; id: string; action: PdfViewAction }
  | { type: "all"; action: PdfViewAction }
  | { type: "page"; pageIndex: number }
  | { type: "mode"; mode: PdfViewMode }
  | { type: "select"; id: string }
  | { type: "rescan" | "rescan-cancel" }
  | { type: "insert" | "insert-anyway" | "cancel" | "copy" };
export function findingDisplay(
  finding: PdfViewFinding,
  mode: PdfViewMode,
): string {
  if (mode === "original" || finding.action === "keep") return finding.original;
  // A missing reversible preview must never masquerade as the final token.
  return (
    finding.replacement ??
    (finding.action === "redact"
      ? `[${finding.entityType}]`
      : "[Preparing mask…]")
  );
}
export function validViewFindings(page: PdfViewPage): PdfViewFinding[] {
  let end = 0;
  return page.findings
    .toSorted((a, b) => a.start - b.start)
    .filter((finding) => {
      if (
        finding.start < end ||
        finding.start < 0 ||
        finding.end <= finding.start ||
        finding.end > page.text.length ||
        page.text.slice(finding.start, finding.end) !== finding.original
      )
        return false;
      end = finding.end;
      return true;
    });
}
export function findingModes(
  finding: PdfViewFinding,
  working: boolean,
  onCommand: (command: PdfViewerCommand) => void,
  maskOnly = false,
  reversibleManual = false,
) {
  const reason = finding.selection
    ? selectionDisabledReason(reversibleManual, maskOnly)
    : maskOnly
      ? VAULT_DOWN_REASON
      : finding.manual
        ? MANUAL_REASON
        : undefined;
  return actionControl(
    "Action for " + finding.original,
    finding.action,
    (action) => onCommand({ type: "action", id: finding.id, action }),
    working,
    reason,
  );
}

/**
 * Offer to check the document again after settings change, or to cancel while
 * it's being checked.
 *
 * @param container The notice, reused between renders.
 * @param state The review.
 * @param send Receives the chosen command.
 */
export function renderRescan(
  container: HTMLElement,
  state: PdfViewerSnapshot,
  send: (command: PdfViewerCommand) => void,
): void {
  container.hidden = !state.stale && !state.rescanning;
  const label = state.rescanning ? "Cancel" : "Scan again";
  const previous = container.querySelector("button");
  // Only on a change, so screen readers don't repeat it on every render
  if (container.hidden || previous?.textContent === label) return;
  const message = document.createElement("p");
  message.textContent = state.rescanning
    ? "Scanning again. Your choices are kept."
    : "Your settings changed. Scan again to apply them.";
  const button = document.createElement("button");
  button.type = "button";
  button.textContent = label;
  const command = state.rescanning ? "rescan-cancel" : "rescan";
  button.addEventListener("click", () => send({ type: command }));
  const focused = previous?.matches(":focus");
  container.replaceChildren(message, button);
  if (focused) button.focus();
}
export function renderPdfAdd(
  container: HTMLElement,
  state: PdfViewerSnapshot,
  send: (command: PdfViewerCommand) => void,
) {
  const field = addField(
    "Add text to redact",
    (phrase) => countMatches(state.pages, phrase),
    (phrase) => send({ type: "phrase", phrase }),
  );
  const previous = container.querySelector("input");
  field.input.value = previous?.value ?? "";
  field.input.disabled = state.working;
  field.update();
  const focused = previous?.matches(":focus");
  container.hidden = !!state.sealed;
  container.replaceChildren(field.form);
  if (focused) field.input.focus();
  if (state.canUndo) {
    const undo = document.createElement("button");
    undo.type = "button";
    undo.textContent = "Undo";
    undo.disabled = state.working;
    undo.addEventListener("click", () => send({ type: "undo-mask" }));
    container.append(undo);
  }
}
export function renderPdfView(
  container: HTMLElement,
  snapshot: PdfViewerSnapshot,
  onCommand: (command: PdfViewerCommand) => void,
  options?: { mode?: PdfViewMode; selectedId?: string },
): void {
  const page = snapshot.pages[snapshot.pageIndex];
  container.replaceChildren();
  container.classList.add("pdf-document-text");
  if (!page) {
    clearSelectionBar(container);
    return;
  }
  const mode = options?.mode ?? snapshot.mode ?? "original";
  const selectedId = options?.selectedId ?? snapshot.selectedId;
  let cursor = 0;
  for (const finding of validViewFindings(page)) {
    container.append(
      document.createTextNode(page.text.slice(cursor, finding.start)),
    );
    const wrap = document.createElement("span");
    wrap.className = "pdf-inline-wrap";
    const mark = document.createElement("button");
    mark.type = "button";
    mark.className = `pdf-inline-value ${finding.action}`;
    if (finding.manual) {
      mark.classList.add("manual");
      mark.title = "Added by you";
    }
    mark.dataset.findingId = finding.id;
    if (mode === "as-sent" && finding.action !== "keep")
      mark.dataset.placeholder = String(finding.end);
    mark.textContent = findingDisplay(finding, mode);
    mark.setAttribute(
      "aria-label",
      `${finding.manual ? "Added by you" : finding.entityType}: ${mark.textContent}`,
    );
    mark.setAttribute("aria-expanded", String(finding.id === selectedId));
    mark.disabled = snapshot.working;
    mark.addEventListener(
      "click",
      () =>
        window.getSelection()?.isCollapsed !== false &&
        onCommand({ type: "select", id: finding.id }),
    );
    wrap.append(mark);
    if (finding.id === selectedId) {
      const controls = document.createElement("span");
      controls.className = "pdf-value-controls";
      controls.append(
        findingModes(
          finding,
          snapshot.working || !!(finding.manual && snapshot.sealed),
          onCommand,
          snapshot.maskOnly,
          snapshot.reversibleManual,
        ),
      );
      controls.classList.add("pdf-inline-controls");
      controls.setAttribute("aria-label", `Controls for ${finding.original}`);
      wrap.append(controls);
    }
    container.append(wrap);
    cursor = finding.end;
  }
  container.append(document.createTextNode(page.text.slice(cursor)));
  selectionBar(container, snapshot, onCommand);
}

/**
 * Show controls that change every value in the document at once, keeping
 * keyboard focus on the same control across renders. They show only for two
 * or more values.
 *
 * @param container Where the controls go.
 * @param pages Every page, so the controls cover the whole document.
 * @param working Whether a change is in progress.
 * @param onCommand What to do with a choice.
 * @param maskOnly Whether the vault can't be opened, so only Redact and Keep are available.
 */
export function renderAllControls(
  container: HTMLElement,
  pages: readonly PdfViewPage[],
  working: boolean,
  onCommand: (command: PdfViewerCommand) => void,
  maskOnly = false,
  sealed = false,
): void {
  const focused = container.querySelector<HTMLElement>(":focus")?.dataset.mode;
  const findings = pages.flatMap((page) => page.findings);
  container.replaceChildren();
  container.hidden = findings.length < 2;
  if (container.hidden) return;
  const manual = findings.some((f) => f.manual);
  const current = findings.every((f) => f.action === findings[0].action)
    ? findings[0].action
    : undefined;
  const label = document.createElement("strong");
  label.textContent = "All pages";
  const note = document.createElement("p");
  note.textContent = explanation(current);
  container.append(
    label,
    actionControl(
      "Action for every value on all pages",
      current,
      (action) => onCommand({ type: "all", action }),
      working || (manual && sealed),
      maskOnly ? VAULT_DOWN_REASON : manual ? MANUAL_REASON : undefined,
    ),
    note,
  );
  if (focused)
    container.querySelector<HTMLElement>(`[data-mode="${focused}"]`)?.focus();
}
