import { phraseMatches } from "./mask-controls";
import { clearSelectionBar } from "./pdf-selection";
import {
  covers,
  overlaps,
  selectionDisabledReason,
  validateRange,
  type Manual,
} from "./pdf-manual";
/** File contents and review state live only in extension-owned documents. */
import { extractPdf, MAX_PDF_MB, type PdfPage } from "./pdf";
import { MODEL_DOWN, VAULT_DOWN, type Notice } from "./notices";
import { LABELS } from "./settings";
import { recordUsage } from "./usage-events";
import { recordProcessingFailure } from "./usage-errors";
import type {
  PdfDraft,
  PdfFinding,
  PdfRequest,
  PdfPreviewChunk,
  PdfPreviewResponse,
  UnresolvedSpan,
} from "./messages";
import {
  owned,
  pdfChunks,
  pdfPieces,
  setAsideOverlaps,
  splitChunk,
  type PdfChunk,
  type PdfRange,
} from "./pdf-review";
import {
  renderAllControls,
  renderPdfView,
  renderPdfAdd,
  type PdfViewerSnapshot,
  type PdfViewerCommand,
  type PdfViewMode,
  type PdfViewAction,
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
const progress = document.querySelector<HTMLProgressElement>("#pdf-progress")!;
const anyway = document.querySelector<HTMLButtonElement>("#pdf-insert-anyway")!;
let generation = 0;
let previewRevision = 0;
let abort: AbortController | undefined;
let draft: PdfDraft | undefined;
let originWindow = 0;
let fileName = "";
/**
 * A page under review. Unchecked text and values set aside stay as written,
 * so the panel flags them.
 */
interface PageEntry {
  page: PdfPage;
  chunks: PdfChunk[];
  /** Ranges whose check failed. */
  unchecked: PdfRange[];
  /** Values the review couldn't take with the rest. */
  setAside: UnresolvedSpan[];
}
type Overlay = Omit<Manual, "action"> & {
  pageIndex: number;
  action: PdfViewAction;
  selection: boolean;
};
const approvedMarkers = new Map<string, string>();
let masks: Overlay[] = [];
let history: {
  masks: Overlay[];
  changes: [PdfFinding, PdfFinding["action"]][];
}[] = [];
let reviewId = crypto.randomUUID();
function onPage(pageIndex: number) {
  return masks.filter((m) => m.pageIndex === pageIndex);
}
let pages: PageEntry[] = [];
/** A piece of the output; only checked pieces go to the vault's preview. */
type FinalChunk = PdfPreviewChunk & {
  pageIndex: number;
  start: number;
  checked: boolean;
};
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
    previewReady: Boolean(preview),
    modelDown,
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
                return {
                  ...finding,
                  id: findingId(pageIndex, chunk, finding),
                  start,
                  end,
                  replacement: edit?.replacement,
                };
              }),
          )
          .filter((f) => !onPage(pageIndex).some((m) => covers(m, f))),
        ...onPage(pageIndex).map((m) => ({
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
 * @returns True while unchecked text would go in without that choice.
 */
function holding(): boolean {
  return holdUnchecked && !insertAnyway && flaggedPages() > 0;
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
  insert.disabled = working || previewPending || !preview || holding();
  copy.disabled = insert.disabled;
  pageSelect.disabled = working;
  cancel.disabled = finalizing;
}
/**
 * A page's findings, placed in the page's text.
 *
 * @param entry The page.
 * @returns Each finding its chunk owns, in order.
 */
function pageFindings(entry: PageEntry): PdfFinding[] {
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
function prepareChunks(): FinalChunk[] {
  const result: FinalChunk[] = [];
  for (const [pageIndex, entry] of pages.entries()) {
    const findings = pageFindings(entry);
    // A kept overlay also keeps every automatic finding that it covers.
    const overlays = onPage(pageIndex);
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
async function refreshPreview(): Promise<void> {
  if (!draft || working) return;
  const mine = generation;
  const revision = ++previewRevision;
  releasePreview();
  previewPending = true;
  status("Preparing exact preview…");
  render();
  try {
    const chunks = prepareChunks();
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
      // A drag covering earlier masks replaces them in a single undo step.
      if (action.type === "manual")
        next = next.filter((m) => m.pageIndex !== pageIndex || !covers(r, m));
      const existing = next.findIndex(
        (m) => m.pageIndex === pageIndex && m.start === start && m.end === end,
      );
      if (existing !== -1) {
        // A typed phrase must not downgrade an approved reversible selection.
        if (next[existing].action === "keep")
          next[existing] = { ...next[existing], action: "redact" };
        continue;
      }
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
    }
  }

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
        const overlays = onPage(index);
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
/** What a PDF scan finds in one chunk. */
interface ChunkScan {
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
const MAX_SPLITS = 64;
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
 * @returns The parts that were checked, with what was found in them.
 * @throws The part's error, when it isn't caused by the part.
 */
async function checkPart(
  entry: PageEntry,
  chunk: PdfChunk,
  target: PdfDraft,
  splits: { left: number },
): Promise<PdfChunk[]> {
  const mine = generation;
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
    if (mine !== generation) return [];
    const halves =
      splits.left >= 2 ? splitChunk(entry.page.text, chunk) : undefined;
    if (!halves) {
      entry.unchecked.push({ start: chunk.coreStart, end: chunk.coreEnd });
      return [];
    }
    splits.left -= 2;
    const checked: PdfChunk[] = [];
    for (const half of halves)
      checked.push(...(await checkPart(entry, half, target, splits)));
    return checked;
  }
  chunk.findings = response.findings;
  chunk.policyVersion = response.policyVersion;
  holdUnchecked = response.blockSends;
  modelDown ||= response.modelUnavailable === true;
  reversibleManual = response.reversibleManual === true;
  maskOnly ||= response.maskOnly === true;
  entry.setAside.push(
    ...(response.unresolved ?? [])
      .map((span) => ({
        ...span,
        start: span.start + chunk.start,
        end: span.end + chunk.start,
      }))
      .filter(({ start }) => start >= chunk.coreStart && start < chunk.coreEnd),
  );
  return [chunk];
}
/**
 * Set aside findings that overlap one found by a neighboring chunk, keeping
 * the earlier, so the page's findings never overlap.
 *
 * @param entry The page.
 */
function setAsideCrossChunk(entry: PageEntry): void {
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
    pages = extracted.pages.map((page) => ({
      page,
      chunks: pdfChunks(page.text),
      unchecked: [],
      setAside: [],
    }));
    if (!pages.some((entry) => entry.page.text.trim()))
      throw new Error("pdf_no_readable_text");
    const splits = { left: MAX_SPLITS };
    for (const entry of pages) {
      const checked: PdfChunk[] = [];
      for (const chunk of entry.chunks) {
        if (mine !== generation) return;
        status(`Checking page ${entry.page.pageNumber}…`);
        checked.push(...(await checkPart(entry, chunk, target, splits)));
        if (mine !== generation) return;
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
      entry.chunks = checked;
    }
    if (mine !== generation) return;
    if (!pages.some((entry) => entry.chunks.length))
      throw new Error("pdf_failed");
    for (const entry of pages) setAsideCrossChunk(entry);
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
function remove(): void {
  if (finalizing) return;
  const saving = working && phase === "review";
  clear();
  status(
    saving ? "Review cancelled. Saved replacements remain in your vault." : "",
  );
}
function approvedText(response: PdfPreviewResponse): string {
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
  if (working || previewPending || !preview || !draft || holding()) {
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
    const text = approvedText(preview);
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

    status(
      insertionDispatched &&
        !["pdf_draft_changed", "pdf_target_changed"].includes(code)
        ? "Insertion could not be confirmed. Check your chat draft before retrying."
        : `Nothing was inserted (${code}). Reopen the PDF to review again. Saved replacements remain in your vault.`,
    );
    working = false;
    finalizing = false;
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
/**
 * Fill a banner with a notice, in the same words as the badge so the two
 * never disagree.
 *
 * @param id The banner.
 * @param notice What isn't working.
 */
function showNotice(id: string, { title, body }: Notice): void {
  const heading = document.createElement("strong");
  heading.textContent = title;
  el(id).replaceChildren(heading, body);
}
showNotice("pdf-vault-down", VAULT_DOWN);
showNotice("pdf-model-down", MODEL_DOWN);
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
pageSelect.addEventListener("change", () => {
  selectedId = undefined;
  render();
});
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
window.addEventListener("pagehide", clear);
setPhase("empty");
