import { selectionBar } from "./pdf-selection";
/** Shared document view; only mounted inside extension-owned pages. */
import { VAULT_DOWN_REASON } from "./notices";

export type PdfViewMode = "original" | "as-sent";
export type PdfViewAction = "replace" | "redact" | "keep";
export interface PdfViewFinding {
  id: string;
  start: number;
  end: number;
  original: string;
  entityType: string;
  action: PdfViewAction;
  manual?: boolean;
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
  /** Whether the vault can't be opened, so values can only be masked. */
  maskOnly?: boolean;
}
/** An action for every value at once: include brings back left-out ones. */
export type PdfAllAction = PdfViewAction | "include";
export type PdfViewerCommand =
  | {
      type: "manual";
      choice?: "redact" | "replace";
      pageIndex: number;
      start: number;
      end: number;
    }
  | { type: "remove-mask"; id: string }
  | { type: "undo-mask" }
  | { type: "action"; id: string; action: PdfViewAction }
  | { type: "all"; action: PdfAllAction }
  | { type: "page"; pageIndex: number }
  | { type: "mode"; mode: PdfViewMode }
  | { type: "select"; id: string }
  | { type: "insert" | "cancel" | "copy" };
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
      : "[Preparing reversible mask…]")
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
/**
 * Turn a Reversible mask button off while the vault can't be opened, saying
 * why as a tooltip and to screen readers.
 *
 * @param button The button.
 */
function reversibleOff(button: HTMLButtonElement | HTMLInputElement): void {
  button.disabled = true;
  button.title = VAULT_DOWN_REASON;
  button.setAttribute("aria-description", VAULT_DOWN_REASON);
}
export function findingCheck(
  finding: PdfViewFinding,
  working: boolean,
  onCommand: (command: PdfViewerCommand) => void,
  maskOnly = false,
): HTMLElement {
  const check = document.createElement("button");
  if (finding.manual) {
    check.type = "button";
    check.textContent = "Remove mask";
    check.disabled = working;
    check.addEventListener("click", () =>
      onCommand({ type: "remove-mask", id: finding.id }),
    );
    return check;
  }
  check.type = "button";
  check.className = "pdf-value-check";
  check.setAttribute("role", "checkbox");
  check.setAttribute("aria-checked", String(finding.action !== "keep"));
  check.setAttribute("aria-label", `Protect ${finding.original}`);
  check.textContent = finding.action === "keep" ? "○" : "✓";
  check.disabled = working;
  check.addEventListener("click", () =>
    onCommand({
      type: "action",
      id: finding.id,
      action:
        finding.action !== "keep" ? "keep" : maskOnly ? "redact" : "replace",
    }),
  );
  return check;
}
export function findingModes(
  finding: PdfViewFinding,
  working: boolean,
  onCommand: (command: PdfViewerCommand) => void,
  surface: "inline" | "table",
  maskOnly = false,
): HTMLElement {
  const controls = document.createElement("div");
  if (finding.manual) return controls;
  controls.className = "pdf-radio-group";
  controls.setAttribute("role", "radiogroup");
  controls.setAttribute("aria-label", `Action for ${finding.original}`);

  for (const [action, label] of [
    ["redact", "Mask"],
    ["replace", "Reversible mask"],
  ] as const) {
    const option = document.createElement("label");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = `${surface}-${finding.id}`;
    radio.value = action;
    radio.checked = finding.action === action;
    radio.disabled = working || finding.action === "keep";
    if (maskOnly && action === "replace") reversibleOff(radio);
    radio.addEventListener("change", () =>
      onCommand({ type: "action", id: finding.id, action }),
    );
    option.append(radio, label);
    controls.append(option);
  }
  return controls;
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
  if (!page) return;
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
      mark.title = "Manual";
    }
    mark.dataset.findingId = finding.id;
    mark.textContent = findingDisplay(finding, mode);
    mark.setAttribute(
      "aria-label",
      `${finding.entityType}: ${mark.textContent}`,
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
        findingCheck(
          finding,
          snapshot.working || !!(finding.manual && snapshot.sealed),
          onCommand,
          snapshot.maskOnly,
        ),
        findingModes(
          finding,
          snapshot.working,
          onCommand,
          "inline",
          snapshot.maskOnly,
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
 * @param maskOnly Whether the vault can't be opened, so values can only be
 * masked.
 */
export function renderAllControls(
  container: HTMLElement,
  pages: readonly PdfViewPage[],
  working: boolean,
  onCommand: (command: PdfViewerCommand) => void,
  maskOnly = false,
): void {
  const focused = container.querySelector<HTMLElement>(":focus")?.dataset.all;
  const findings = pages.flatMap((page) =>
    page.findings.filter((f) => !f.manual),
  );
  container.replaceChildren();
  container.hidden = findings.length < 2;
  if (container.hidden) return;
  const included = findings.filter((finding) => finding.action !== "keep");
  const every = included.length === findings.length;
  const check = document.createElement("button");
  check.type = "button";
  check.className = "pdf-all-check";
  check.dataset.all = "include";
  check.setAttribute("role", "checkbox");
  check.setAttribute("aria-label", "Protect every value on all pages");
  check.setAttribute(
    "aria-checked",
    every ? "true" : included.length === 0 ? "false" : "mixed",
  );
  check.textContent = every ? "✓" : included.length === 0 ? "○" : "–";
  check.disabled = working;
  check.addEventListener("click", () =>
    onCommand({ type: "all", action: every ? "keep" : "include" }),
  );
  const label = document.createElement("span");
  label.className = "pdf-all-label";
  label.textContent = pages.some((p) => p.findings.some((f) => f.manual))
    ? "Automatic · All pages"
    : "All pages";
  const modes = document.createElement("div");
  modes.className = "pdf-all-modes";
  modes.setAttribute("role", "group");
  modes.setAttribute("aria-label", "Action for every value on all pages");
  for (const [action, text] of [
    ["redact", "Mask"],
    ["replace", "Reversible mask"],
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.all = action;
    button.textContent = text;
    button.setAttribute(
      "aria-pressed",
      String(
        included.length > 0 &&
          included.every((finding) => finding.action === action),
      ),
    );
    button.disabled = working || included.length === 0;
    if (maskOnly && action === "replace") reversibleOff(button);
    button.addEventListener("click", () => onCommand({ type: "all", action }));
    modes.append(button);
  }
  container.append(check, label, modes);
  if (focused)
    container.querySelector<HTMLElement>(`[data-all="${focused}"]`)?.focus();
}
