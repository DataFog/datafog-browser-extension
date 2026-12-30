import { phraseMatches } from "./mask-controls";
import { clearSelectionBar } from "./pdf-selection";
import {
  covers,
  overlaps,
  selectionDisabledReason,
  validateRange,
} from "./pdf-manual";
/** File contents and review state live only in extension-owned documents. */
import { extractPdf, MAX_PDF_MB } from "./pdf";
import { MODEL_DOWN, renderNotice, VAULT_DOWN } from "./notices";
import { LABELS } from "./settings";
import { recordUsage } from "./usage-events";
import { recordProcessingFailure } from "./usage-errors";
import type {
  PdfDraft,
  PdfFinding,
  PdfRequest,
  PdfPreviewResponse,
} from "./messages";
import { owned, type PdfChunk } from "./pdf-review";
import {
  approvedText,
  carryActions,
  carryMasks,
  onPage,
  pageFindings,
  prepareChunks,
  scanPages,
  type FinalChunk,
  type Overlay,
  type PageEntry,
  type PagesScan,
} from "./pdf-session";
import {
  renderAllControls,
  renderPdfView,
  renderPdfAdd,
  renderRescan,
  type PdfViewerSnapshot,
  type PdfViewerCommand,
  type PdfViewMode,
} from "./pdf-view";
import {
  closePdfViewer,
  copyPdfViewerText,
  rejectPdfViewerCopy,
  openPdfViewer,
  updatePdfViewer,
} from "./pdf-viewer-client";

const el = (id: string) => document.getElementById(id)!;
const picker = document.querySelector<HTMLInputElement>("#pdf-file")!;
const insert = document.querySelector<HTMLButtonElement>("#pdf-insert")!;
const copy = document.querySelector<HTMLButtonElement>("#pdf-copy")!;
const cancel = document.querySelector<HTMLButtonElement>("#pdf-cancel")!;
const pageSelect = document.querySelector<HTMLSelectElement>("#pdf-page")!;
const previousPage =
  document.querySelector<HTMLButtonElement>("#pdf-previous")!;
const nextPage = document.querySelector<HTMLButtonElement>("#pdf-next")!;
const progress = document.querySelector<HTMLProgressElement>("#pdf-progress")!;
const anyway = document.querySelector<HTMLButtonElement>("#pdf-insert-anyway")!;
let generation = 0;
let previewRevision = 0;
let abort: AbortController | undefined;
let draft: PdfDraft | undefined;
let originWindow = 0;
let fileName = "";
const approvedMarkers = new Map<string, string>();
let masks: Overlay[] = [];
let history: {
  masks: Overlay[];
  changes: [PdfFinding, PdfFinding["action"]][];
}[] = [];
let reviewId = crypto.randomUUID();
let pages: PageEntry[] = [];
let finalChunks: FinalChunk[] = [];
let preview: PdfPreviewResponse | undefined;
let sealed = false;
let committed = false;
let processed = false;
let completed = false;
let approvalDelivered = false;
let working = false;
let previewPending = false;
let finalizing = false;
let mode: PdfViewMode = "as-sent";
let selectedId: string | undefined;
let phase: "empty" | "reading" | "review" | "inserted" = "empty";
/** Whether to hold Insert and Copy while text couldn't be checked. */
let holdUnchecked = false;
/** Whether any part of the file was checked without names and addresses. */
let modelDown = false;
/** Whether the file was checked without the vault, so only Redact and Keep are available. */
let reversibleManual = false;
let maskOnly = false;
/** Set once the user chooses to insert unchecked text anyway. */
let insertAnyway = false;
/** Whether settings changed since the scan, so its results can't be used. */
let stale = false;
/** Whether the open file is being checked again. */
let rescanning = false;
/** Tells a rescan it was canceled. */
let rescanRun = 0;

async function ask<T>(request: PdfRequest): Promise<T> {
  const response = await chrome.runtime.sendMessage(request);
  if (!response || response.error)
    throw new Error(response?.error ?? "no_response");
  return response;
}
function status(text: string): void {
  el("pdf-status").textContent = text;
}
function setPhase(next: typeof phase): void {
  phase = next;
  el("pdf-tools").dataset.state = next;
  el("pdf-empty").hidden = next !== "empty";
  el("pdf-file-card").hidden = next === "empty" || next === "inserted";
  el("pdf-reading").hidden = next !== "reading";
  el("pdf-review").hidden = next !== "review";
  el("pdf-inserted").hidden = next !== "inserted";
}
function pickerState(): void {
  picker.disabled = working;
  el("pdf-drop").setAttribute("aria-disabled", String(working));
}
function releasePreview(): void {
  if (preview && !committed)
    void ask({
      type: "pdf-preview-cancel",
      previewId: preview.previewId,
    }).catch(() => {});
  approvedMarkers.clear();
  preview = undefined;
  committed = false;
  approvalDelivered = false;
}
function clear(): void {
  generation++;
  processed = false;
  completed = false;
  sealed = false;
  masks = [];
  history = [];
  reviewId = crypto.randomUUID();
  previewRevision++;
  abort?.abort();
  abort = undefined;
  releasePreview();
  closePdfViewer();
  draft = undefined;
  pages = [];
  finalChunks = [];
  fileName = "";
  picker.value = "";
  pageSelect.replaceChildren();
  clearSelectionBar(el("pdf-preview"));
  el("pdf-preview").replaceChildren();
  el("pdf-add").replaceChildren();
  insert.disabled = true;
  copy.disabled = true;
  cancel.disabled = true;
  working = false;
  stale = false;
  rescanning = false;
  previewPending = false;
  finalizing = false;
  mode = "as-sent";
  selectedId = undefined;
  holdUnchecked = false;
  insertAnyway = false;
  modelDown = false;
  reversibleManual = false;
  maskOnly = false;
  el("pdf-hold").hidden = true;
  el("pdf-model-down").hidden = true;
  el("pdf-vault-down").hidden = true;
  pickerState();
  setPhase("empty");
}
function findingId(
  pageIndex: number,
  chunk: PdfChunk,
  finding: PdfFinding,
): string {
  return `${pageIndex}:${chunk.start + finding.start}:${chunk.start + finding.end}`;
}
function snapshot(): PdfViewerSnapshot {
  return {
    fileName,
    reviewId,
    revision: previewRevision,
    reversibleManual: reversibleManual && !maskOnly,
    canUndo: history.length > 0,
    sealed,
    pageIndex: Number(pageSelect.value || 0),
    working: working || previewPending,
    mode,
    selectedId,
    maskOnly,
    holding: holding(),
    previewReady: Boolean(preview) && !stale,
    modelDown,
    stale,
    rescanning,
    status: el("pdf-status").textContent ?? "",
    pages: pages.map((entry, pageIndex) => ({
      pageNumber: entry.page.pageNumber,
      text: entry.page.text,
      warnings: [...entry.page.warnings, ...flags(entry)],
      findings: [
        ...entry.chunks
          .flatMap((chunk) =>
            chunk.findings
              .filter((finding) => owned(chunk, finding))
              .map((finding) => {
                const start = chunk.start + finding.start;
                const end = chunk.start + finding.end;
                const outputChunk = finalChunks.find(
                  (item) =>
                    item.pageIndex === pageIndex &&
                    start >= item.start &&
                    end <= item.start + item.text.length,
                );
                const edit =
                  outputChunk &&
                  preview?.chunks
                    .find((item) => item.id === outputChunk.id)
                    ?.edits.find(
                      (item) =>
                        item.start + outputChunk.start === start &&
                        item.end + outputChunk.start === end,
                    );
                // Until a rescan, the last preview may not fit a newer choice
                const outdated =
                  stale &&
                  edit?.replacement.startsWith("[[") !==
                    (finding.action === "replace");
                return {
                  ...finding,
                  id: findingId(pageIndex, chunk, finding),
                  start,
                  end,
                  replacement: outdated ? undefined : edit?.replacement,
                };
              }),
          )
          .filter((f) => !onPage(masks, pageIndex).some((m) => covers(m, f))),
        ...onPage(masks, pageIndex).map((m) => ({
          ...m,
          manual: true,
          entityType: "CUSTOM",
          replacement:
            m.action === "replace" ? approvedMarkers.get(m.id) : "[CUSTOM]",
        })),
      ].toSorted((a, b) => a.start - b.start),
    })),
  };
}
/**
 * What a page says about text that couldn't be checked.
 *
 * @param entry The page.
 * @returns A sentence for each kind of problem it has.
 */
function flags(entry: PageEntry): string[] {
  const result: string[] = [];
  if (entry.unchecked.length)
    result.push("Part of this page couldn't be checked and stays as written.");
  if (entry.setAside.length) {
    const values = entry.setAside.map(({ start, end, entityType }) => {
      const value = entry.page.text.slice(start, end);
      const shown = value.length > 40 ? `${value.slice(0, 40)}…` : value;
      return `${LABELS[entityType] ?? entityType} “${shown}”`;
    });
    result.push(
      `Couldn't check ${values.join(", ")}, so ${values.length === 1 ? "it stays" : "they stay"} as written.`,
    );
  }
  return result;
}
/**
 * The pages with text that couldn't be checked.
 *
 * @returns How many there are.
 */
function flaggedPages(): number {
  return pages.filter(
    (entry) => entry.unchecked.length || entry.setAside.length,
  ).length;
}
/**
 * Whether Insert and Copy wait for the user to choose Insert anyway.
 *
 * @returns True while unchecked text would go in without that choice. A scan
 *   that's needed first comes before that choice.
 */
function holding(): boolean {
  return (
    holdUnchecked &&
    !insertAnyway &&
    !stale &&
    !rescanning &&
    flaggedPages() > 0
  );
}
/**
 * What the status line says once the preview is ready.
 *
 * @returns The status.
 */
function readyStatus(): string {
  const notes: string[] = [];
  if (pages.some((entry) => entry.page.warnings.length))
    notes.push(
      "Some pages are incomplete. Review their warnings before inserting.",
    );
  const flagged = flaggedPages();
  if (flagged)
    notes.push(
      `${flagged === 1 ? "1 page has" : `${flagged} pages have`} text that couldn't be checked, which stays as written.`,
    );
  return notes.join(" ");
}
function render(): void {
  if (phase !== "review") return;
  const state = snapshot();
  renderPdfView(el("pdf-preview"), state, command);
  renderAllControls(
    el("pdf-all"),
    state.pages,
    state.working,
    command,
    maskOnly,
    sealed,
  );
  renderPdfAdd(el("pdf-add"), state, command);
  renderRescan(el("pdf-rescan"), state, command);
  updatePdfViewer(state);
  el("pdf-original").setAttribute("aria-pressed", String(mode === "original"));
  el("pdf-as-sent").setAttribute("aria-pressed", String(mode === "as-sent"));
  const count = state.pages.reduce(
    (sum, page) =>
      sum + page.findings.filter((f) => f.action !== "keep").length,
    0,
  );
  el("pdf-finding-count").textContent = String(count);
  el("pdf-finding-count").title = "Values to review";
  el("pdf-finding-count").hidden = false;
  el("pdf-page-warning").textContent =
    state.pages[state.pageIndex]?.warnings.join(" ") ?? "";
  el("pdf-hold").hidden = !holding();
  el("pdf-model-down").hidden = !modelDown;
  el("pdf-vault-down").hidden = !maskOnly;
  anyway.disabled = working;
  insert.disabled = working || previewPending || stale || !preview || holding();
  copy.disabled = insert.disabled;
  pageSelect.disabled = working;
  previousPage.disabled = working || state.pageIndex === 0;
  nextPage.disabled = working || state.pageIndex >= pages.length - 1;
  cancel.disabled = finalizing;
}
async function refreshPreview(): Promise<void> {
  if (!draft || working) return;
  const mine = generation;
  const revision = ++previewRevision;
  // A preview would be refused until a rescan, which makes one from the choices
  if (stale) {
    previewPending = false;
    status("");
    render();
    return;
  }
  releasePreview();
  previewPending = true;
  status("Preparing exact preview…");
  render();
  try {
    const chunks = prepareChunks(pages, masks);
    const response = await ask<PdfPreviewResponse>({
      type: "pdf-preview",
      draft,
      chunks: chunks.filter((chunk) => chunk.checked),
    });
    if (mine !== generation || revision !== previewRevision) {
      void ask({
        type: "pdf-preview-cancel",
        previewId: response.previewId,
      }).catch(() => {});
      return;
    }
    const markers = new Map<string, string>();
    const edits = chunks.flatMap((c) =>
      (c.manual ?? []).map((m) => {
        const result = response.chunks.find((r) => r.id === c.id);
        if (!result) return false;
        let offset = m.start;
        for (const e of result.edits)
          if (e.end <= m.start)
            offset += e.replacement.length - (e.end - e.start);
        const matching = result.edits.filter(
          (e) => e.start === m.start && e.end === m.end,
        );
        if (matching.length !== 1) return false;
        const label = matching[0].replacement;
        if (m.action === "replace") {
          if (!/^\[\[CUSTOM_[A-Z0-9]+\]\]$/.test(label)) return false;
          markers.set(m.id.slice(c.id.length + 1), label);
        } else if (label !== "[CUSTOM]") return false;
        return result.text.slice(offset, offset + label.length) === label;
      }),
    );
    if (
      edits.length !== masks.filter((m) => m.action !== "keep").length ||
      edits.includes(false)
    ) {
      void ask({
        type: "pdf-preview-cancel",
        previewId: response.previewId,
      }).catch(() => {});
      throw new Error("Could not apply your selection. Undo and retry.");
    }
    for (const [key, value] of markers) approvedMarkers.set(key, value);
    finalChunks = chunks;
    preview = response;
    previewPending = false;
    status(readyStatus());
    render();
    if (!processed) {
      processed = true;
      recordUsage("pdf_processed");
    }
  } catch (error) {
    if (mine !== generation || revision !== previewRevision) return;
    previewPending = false;
    if (!processed) recordPdfFailure(error);
    status(
      `Preview unavailable (${error instanceof Error ? error.message : "pdf_failed"}). Reopen the PDF to review again.`,
    );
    render();
  }
}
/** Validate the entire addition before publishing it, including matches on other pages. */
function addMasks(
  action: Extract<PdfViewerCommand, { type: "manual" | "phrase" }>,
): Overlay[] {
  if (action.type === "manual" && action.choice === "replace") {
    const reason = selectionDisabledReason(reversibleManual, maskOnly);
    if (reason) throw new Error(reason);
  }
  let next = [...masks];
  let changed = false;
  for (const [pageIndex, entry] of pages.entries()) {
    if (
      action.type === "manual" &&
      (pageIndex !== action.pageIndex || pageIndex !== Number(pageSelect.value))
    )
      continue;
    const ranges =
      action.type === "manual"
        ? [action]
        : phraseMatches(entry.page.text, action.phrase);
    if (!ranges.length) continue;
    const automatic = pageFindings(entry);
    for (const { start, end } of ranges) {
      const r = { start, end };
      const existing = next.findIndex(
        (m) => m.pageIndex === pageIndex && m.start === start && m.end === end,
      );
      if (action.type === "phrase") {
        if (existing !== -1) {
          // A phrase must not downgrade an approved reversible selection.
          if (next[existing].action === "keep") {
            next[existing] = { ...next[existing], action: "redact" };
            changed = true;
          }
          continue;
        }
        // Skip a match already hidden inside a longer value, like a surname
        // in a masked full name. An exact match still becomes Redact.
        if (
          [...automatic, ...onPage(next, pageIndex)].some(
            (f) =>
              f.action !== "keep" &&
              covers(f, r) &&
              f.end - f.start > end - start,
          )
        )
          continue;
      }
      // Text covering earlier masks replaces them in a single undo step.
      next = next.filter((m) => m.pageIndex !== pageIndex || !covers(r, m));
      validateRange(
        entry.page.text,
        r,
        automatic,
        next.filter((m) => m.pageIndex === pageIndex),
      );
      if (entry.unchecked.some((part) => overlaps(part, r)))
        throw new Error("Select checked text only.");
      if (next.length >= 200)
        throw new Error(
          "A review can have up to 200 added values. Undo an addition first.",
        );
      next.push({
        id: crypto.randomUUID(),
        selection: action.type === "manual",
        pageIndex,
        start,
        end,
        action:
          action.type === "manual" ? (action.choice ?? "redact") : "redact",
        original: entry.page.text.slice(start, end),
      });
      changed = true;
    }
  }
  if (!changed) throw new Error("Every match is already masked or redacted.");
  return next;
}

function command(action: PdfViewerCommand): void {
  if (finalizing) return;
  if (action.type === "cancel") {
    remove();
    return;
  }
  if (action.type === "insert") {
    void finish("insert");
    return;
  }
  if (action.type === "insert-anyway") {
    insertAnyway = true;
    render();
    void finish("insert");
    return;
  }
  if (action.type === "copy") {
    void finish("copy", true);
    return;
  }
  if (action.type === "rescan") {
    void rescan();
    return;
  }
  if (action.type === "rescan-cancel") {
    if (rescanning) endRescan("");
    return;
  }
  if (action.type === "mode") {
    mode = action.mode;
    render();
    return;
  }
  if (action.type === "select") {
    selectedId = selectedId === action.id ? undefined : action.id;
    render();
    return;
  }
  if (action.type === "page") {
    if (action.pageIndex >= 0 && action.pageIndex < pages.length) {
      pageSelect.value = String(action.pageIndex);
      selectedId = undefined;
      render();
      // Start each page at its top instead of where the last one was scrolled
      el("pdf-preview").scrollTop = 0;
    }
    return;
  }
  if (working || previewPending) return;
  if (phase !== "review") return;
  const previous = {
    masks,
    changes: [] as [PdfFinding, PdfFinding["action"]][],
  };
  if (action.type === "undo-mask") {
    const last = history.pop();
    if (!last || sealed) return;
    masks = last.masks;
    for (const [finding, choice] of last.changes) finding.action = choice;
    selectedId = undefined;
  } else {
    if (action.type === "manual" || action.type === "phrase") {
      if (sealed) return;
      try {
        masks = addMasks(action);
      } catch (error) {
        status(error instanceof Error ? error.message : "Invalid selection");
        render();
        return;
      }
      selectedId = undefined;
    } else if (action.type === "all" || action.type === "action") {
      const choice = action.action;
      const applies = (id: string) => action.type === "all" || action.id === id;
      const manual = masks.find((m) => applies(m.id));
      if (sealed && manual) return;
      if (choice === "replace") {
        if (maskOnly) return;
        // Only a single selected occurrence can opt in, never a phrase or a bulk action.
        if (
          manual &&
          (action.type === "all" ||
            !manual.selection ||
            selectionDisabledReason(reversibleManual, maskOnly))
        )
          return;
      }
      if (manual)
        masks = masks.map((m) =>
          applies(m.id) ? { ...m, action: choice } : m,
        );
      for (const [index, entry] of pages.entries()) {
        const overlays = onPage(masks, index);
        for (const chunk of entry.chunks)
          for (const f of chunk.findings) {
            if (
              !owned(chunk, f) ||
              f.action === choice ||
              !applies(findingId(index, chunk, f)) ||
              overlays.some((m) =>
                covers(m, {
                  start: chunk.start + f.start,
                  end: chunk.start + f.end,
                }),
              )
            )
              continue;
            previous.changes.push([f, f.action]);
            f.action = choice;
          }
      }
      if (!manual && !previous.changes.length) return;
    } else return;
    if (!sealed) history = [...history.slice(-99), previous];
  }
  void refreshPreview();
}
/** Ignore deliberate cancellations, stale drafts, and unsupported inputs. */
function recordPdfFailure(error: unknown): void {
  if (
    error instanceof Error &&
    (error.name === "AbortError" ||
      error.message.startsWith("Choose a PDF ") ||
      [
        "no_tab",
        "no_window",
        "no_chat_box",
        "pdf_draft_changed",
        "pdf_target_changed",
        "pdf_review_expired",
        "pdf_no_readable_text",
        "protection_disabled",
        "unverified_conversation",
      ].includes(error.message))
  )
    return;
  recordProcessingFailure(
    "pdf",
    error instanceof Error ? error.message : undefined,
  );
}

/**
 * Review the pages a scan checked.
 *
 * @param scan The scan.
 */
function useScan(scan: PagesScan): void {
  pages = scan.pages;
  holdUnchecked = scan.holdUnchecked ?? false;
  modelDown = scan.modelDown;
  reversibleManual = scan.reversibleManual ?? false;
  maskOnly = scan.maskOnly;
}

async function loadFile(file: File): Promise<void> {
  if (working) return;
  clear();
  const mine = generation;
  abort = new AbortController();
  working = true;
  fileName = file.name;
  el("pdf-file-name").textContent = fileName;
  el("pdf-file-name").title = fileName;
  el("pdf-finding-count").hidden = true;
  cancel.disabled = false;
  pickerState();
  setPhase("reading");
  status("Opening PDF…");
  progress.value = 0;
  el("pdf-progress-label").textContent = "";
  try {
    const { id } = await chrome.windows.getCurrent();
    if (id === undefined) throw new Error("no_window");
    const target = await ask<PdfDraft>({ type: "pdf-target", windowId: id });
    if (mine !== generation) return;
    draft = target;
    originWindow = id;
    const extracted = await extractPdf(file, {
      signal: abort.signal,
      onProgress: (value) => {
        if (mine !== generation) return;
        status(value.stage === "ocr" ? "Reading image text…" : "Reading PDF…");
        progress.max = value.totalPages;
        progress.value = value.pageNumber;
        el("pdf-progress-label").textContent =
          `${value.pageNumber}/${value.totalPages}`;
      },
    });
    if (mine !== generation) return;
    if (!extracted.pages.some((page) => page.text.trim()))
      throw new Error("pdf_no_readable_text");
    const scan = await scanPages(
      extracted.pages,
      target,
      ask,
      () => mine === generation,
      (page) => status(`Checking page ${page.pageNumber}…`),
    );
    if (!scan) return;
    useScan(scan);
    for (const [index, entry] of pages.entries()) {
      const option = document.createElement("option");
      option.textContent = `Page ${entry.page.pageNumber} of ${pages.length}`;
      option.value = String(index);
      pageSelect.append(option);
    }
    working = false;
    setPhase("review");
    render();
    await refreshPreview();
  } catch (error) {
    if (mine !== generation) return;
    recordPdfFailure(error);
    clear();
    status(
      `PDF could not be reviewed (${error instanceof Error ? error.message : "pdf_failed"}). Nothing was inserted.`,
    );
  }
}
/**
 * Stop a rescan and go back to the review as it was.
 *
 * @param message What the status line says.
 */
function endRescan(message: string): void {
  rescanRun++;
  rescanning = false;
  working = false;
  stale = true;
  status(message);
  render();
}
/** Check the open file again under the current settings, keeping choices. */
async function rescan(): Promise<void> {
  if (!draft || !stale || working || phase !== "review") return;
  const mine = generation;
  const run = ++rescanRun;
  const current = () => mine === generation && run === rescanRun;
  stale = false;
  rescanning = true;
  working = true;
  render();
  try {
    const scan = await scanPages(
      pages.map((entry) => entry.page),
      draft,
      ask,
      current,
      (page) => {
        status(`Checking page ${page.pageNumber}…`);
        render();
      },
    );
    if (!scan) return;
    const reversible =
      scan.reversibleManual === true &&
      !selectionDisabledReason(true, scan.maskOnly);
    const carried = carryMasks(scan.pages, masks, reversible);
    carryActions(pages, scan.pages);
    releasePreview();
    masks = carried;
    useScan(scan);
  } catch (error) {
    if (!current()) return;
    recordPdfFailure(error);
    endRescan(
      `Couldn't scan again (${error instanceof Error ? error.message : "pdf_failed"}). Your review is unchanged.`,
    );
    return;
  }
  finalChunks = [];
  history = [];
  sealed = false;
  insertAnyway = false;
  selectedId = undefined;
  rescanning = false;
  working = false;
  await refreshPreview();
}
function remove(): void {
  if (finalizing) return;
  const saving = working && !rescanning && phase === "review";
  clear();
  status(
    saving ? "Review cancelled. Saved replacements remain in your vault." : "",
  );
}
/** Count a document once, and each approved output only on its first successful delivery. */
function recordDelivery(output: PdfPreviewResponse): void {
  if (approvalDelivered) return;
  approvalDelivered = true;
  if (!completed) {
    completed = true;
    recordUsage("pdf_review_completed");
  }
  const masked = output.chunks.some((chunk) => chunk.edits.length > 0);
  if (masked) recordUsage("mask_applied");
  if (masked && finalChunks.some((chunk) => chunk.manual?.length))
    recordUsage("manual_mask_applied");
  // A manual mask supersedes any automatic choice under it.
  const automatic = (action: PdfFinding["action"]) =>
    finalChunks.some(({ findings, manual }) =>
      findings.some(
        (finding) =>
          finding.action === action &&
          !manual?.some((mask) => covers(mask, finding)),
      ),
    );
  if (
    masked &&
    (automatic("replace") ||
      finalChunks.some((chunk) =>
        chunk.manual?.some((m) => m.action === "replace"),
      ))
  )
    recordUsage("reversible_masking_used");
  if (automatic("keep")) recordUsage("automatic_finding_dismissed");
}

async function finish(
  action: "insert" | "copy",
  fromViewer = false,
): Promise<void> {
  if (working || previewPending || stale || !preview || !draft || holding()) {
    if (fromViewer) rejectPdfViewerCopy();
    return;
  }
  const mine = generation;
  const target = draft;
  working = true;
  let insertionDispatched = false;
  render();
  status("Saving approved replacements…");
  try {
    await ask({ type: "pdf-check-target", draft: target });
    if (mine !== generation) return;
    if (!committed) {
      const saved = await ask<PdfPreviewResponse>({
        type: "pdf-apply",
        draft: target,
        previewId: preview.previewId,
        policyVersion: preview.policyVersion,
      });
      if (mine !== generation) return;
      preview = saved;
      committed = true;
      sealed = true;
      history = [];
    }
    const text = approvedText(pages, finalChunks, preview);
    if (action === "copy") {
      if (fromViewer) await copyPdfViewerText(text);
      else await navigator.clipboard.writeText(text);
      if (mine !== generation) return;
      recordDelivery(preview);
      working = false;
      status("Copied to clipboard.");
      render();
      return;
    }
    finalizing = true;
    render();
    status("Inserting approved text…");
    insertionDispatched = true;
    await ask({ type: "pdf-insert", draft: target, text });
    recordDelivery(preview);
    // Said after clearing, which forgets the review
    const count = new Set(
      snapshot().pages.flatMap((page) =>
        page.findings
          .filter((f) => f.action === "replace" && f.replacement)
          .map((f) => f.replacement),
      ),
    ).size;
    clear();
    setPhase("inserted");
    status("");
    el("pdf-saved").hidden = el("pdf-vault").hidden = !count;
    el("pdf-saved").textContent = count
      ? `${count} ${count === 1 ? "original" : "originals"} saved to Vault`
      : "";
  } catch (error) {
    if (mine !== generation) return;
    const code = error instanceof Error ? error.message : "pdf_failed";
    if (fromViewer) rejectPdfViewerCopy();
    if (action === "copy" && committed) {
      working = false;
      status(
        "Could not copy. Any originals saved with Mask remain in your vault. Try copying again.",
      );
      render();
      return;
    }
    recordPdfFailure(error);
    working = false;
    finalizing = false;
    if (stale && !insertionDispatched) {
      status("Nothing was inserted.");
      render();
      return;
    }

    status(
      insertionDispatched &&
        !["pdf_draft_changed", "pdf_target_changed"].includes(code)
        ? "Insertion could not be confirmed. Check your chat draft before retrying."
        : `Nothing was inserted (${code}). Reopen the PDF to review again. Saved replacements remain in your vault.`,
    );
    releasePreview();
    render();
  }
}
picker.addEventListener("change", () => {
  const file = picker.files?.[0];
  if (file) void loadFile(file);
});
// The limit comes from the same number the reader checks, so they agree
el("pdf-size-limit").textContent = `Up to ${MAX_PDF_MB} MB`;
renderNotice(document.getElementById("pdf-vault-down"), VAULT_DOWN);
renderNotice(document.getElementById("pdf-model-down"), MODEL_DOWN);
el("pdf-drop").addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    picker.click();
  }
});
for (const type of ["dragenter", "dragover"]) {
  el("pdf-drop").addEventListener(type, (event) => {
    event.preventDefault();
    el("pdf-drop").dataset.dragging = "true";
  });
}
el("pdf-drop").addEventListener("dragleave", () => {
  delete el("pdf-drop").dataset.dragging;
});
el("pdf-drop").addEventListener("drop", (event) => {
  event.preventDefault();
  delete el("pdf-drop").dataset.dragging;
  if (!(event instanceof DragEvent)) return;
  const file = event.dataTransfer?.files[0];
  if (file) void loadFile(file);
});
pageSelect.addEventListener("change", () =>
  command({ type: "page", pageIndex: Number(pageSelect.value) }),
);
previousPage.addEventListener("click", () =>
  command({ type: "page", pageIndex: Number(pageSelect.value) - 1 }),
);
nextPage.addEventListener("click", () =>
  command({ type: "page", pageIndex: Number(pageSelect.value) + 1 }),
);
cancel.addEventListener("click", remove);
el("pdf-original").addEventListener("click", () =>
  command({ type: "mode", mode: "original" }),
);
el("pdf-as-sent").addEventListener("click", () =>
  command({ type: "mode", mode: "as-sent" }),
);
insert.addEventListener("click", () => void finish("insert"));
copy.addEventListener("click", () => void finish("copy"));
anyway.addEventListener("click", () => {
  insertAnyway = true;
  render();
  void finish("insert");
});
el("pdf-larger").addEventListener("click", () => {
  if (draft)
    void openPdfViewer(snapshot(), command, {
      windowId: originWindow,
      tabId: draft.tabId,
    }).catch(() =>
      status("The larger view could not open. Continue reviewing here."),
    );
});
el("pdf-another").addEventListener("click", () => {
  clear();
  status("");
  picker.click();
});
// A review only works under the settings it was scanned with
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !("policyVersion" in changes) || !draft) return;
  stale = true;
  if (working) render();
  else void refreshPreview();
});
window.addEventListener("pagehide", clear);
setPhase("empty");
