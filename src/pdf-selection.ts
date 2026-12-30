import type { PdfViewerSnapshot, PdfViewerCommand } from "./pdf-view";
import {
  covers,
  overlaps,
  validateRange,
  snapRange,
  selectionDisabledReason,
} from "./pdf-manual";
import { countMatches, phraseMatches } from "./mask-controls";
interface SelectionBinding {
  controller: AbortController;
  update: (
    state: PdfViewerSnapshot,
    send: (c: PdfViewerCommand) => void,
  ) => void;
}
const bindings = new WeakMap<HTMLElement, SelectionBinding>();
export function clearSelectionBar(container: HTMLElement) {
  bindings.get(container)?.controller.abort();
}
export function selectionBar(
  container: HTMLElement,
  state: PdfViewerSnapshot,
  send: (c: PdfViewerCommand) => void,
) {
  if (!state.reviewId || state.sealed || state.working) {
    clearSelectionBar(container);
    return;
  }
  const existing = bindings.get(container);
  if (existing) {
    existing.update(state, send);
    return;
  }
  const controller = new AbortController();
  const options = { signal: controller.signal };
  const bar = document.createElement("div");
  bar.className = "manual-bar";
  bar.setAttribute("aria-live", "polite");
  bar.hidden = true;
  container.before(bar);
  let frame = 0;
  controller.signal.addEventListener("abort", () => {
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    bar.remove();
    bindings.delete(container);
  });
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  let currentState = state;
  let currentSend = send;
  const button = (title: string, fn?: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = title;
    if (fn) b.addEventListener("click", fn);
    bar.append(b);
    return b;
  };
  function reset() {
    bar.hidden = true;
    bar.replaceChildren();
  }
  let positions = new WeakMap<Node, number>();
  let at = 0;
  function visit(node: Node) {
    positions.set(node, at);
    if (node instanceof Element && node.matches(".pdf-inline-controls")) return;
    if (node instanceof HTMLElement && node.dataset.placeholder) {
      // Count source characters even though Preview shows a different length.
      at = Number(node.dataset.placeholder);
      return;
    }
    if (node instanceof Text) at += node.length;
    else for (const child of node.childNodes) visit(child);
  }
  function reindex(
    nextState: PdfViewerSnapshot,
    nextSend: (c: PdfViewerCommand) => void,
  ) {
    currentState = nextState;
    currentSend = nextSend;
    if (frame) {
      cancelAnimationFrame(frame);
      frame = 0;
    }
    if (bar.nextSibling !== container && container.parentNode)
      container.before(bar);
    positions = new WeakMap<Node, number>();
    at = 0;
    visit(container);
    reset();
  }
  visit(container);
  bindings.set(container, { controller, update: reindex });
  function offset(n: Node, i: number): number {
    if (n instanceof Text) return (positions.get(n) ?? NaN) + i;
    if (i === 0) return positions.get(n) ?? NaN;
    if (i < n.childNodes.length) return positions.get(n.childNodes[i]) ?? NaN;
    const next = n.nextSibling;
    if (next) return positions.get(next) ?? NaN;
    return n === container
      ? at
      : offset(
          n.parentNode!,
          Array.from(n.parentNode!.childNodes).findIndex(
            (child) => child === n,
          ) + 1,
        );
  }
  function cancel() {
    window.getSelection()?.removeAllRanges();
    reset();
  }
  function capture() {
    const page = currentState.pages[currentState.pageIndex];
    if (!page) return;
    const selection = window.getSelection();
    if (bar.contains(document.activeElement)) return;
    reset();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) return;
    const rect = range.getBoundingClientRect();
    const bounds = container.getBoundingClientRect();
    if (
      rect.bottom < bounds.top ||
      rect.top > bounds.bottom ||
      rect.top > innerHeight ||
      rect.bottom < 0
    )
      return;
    const start = offset(range.startContainer, range.startOffset);
    const end = offset(range.endContainer, range.endOffset);
    try {
      if (
        !Number.isFinite(start) ||
        !Number.isFinite(end) ||
        range.toString() !== page.text.slice(start, end)
      )
        throw new Error("Select text outside placeholders and controls.");
      const r = snapRange(page.text, { start, end }, page.findings);
      if (
        currentState.mode === "as-sent" &&
        page.findings.some((f) => f.action !== "keep" && overlaps(f, r))
      )
        throw new Error("Select text outside placeholders.");
      validateRange(
        page.text,
        r,
        page.findings.filter((f) => !f.manual),
        page.findings.filter((f) => f.manual && !covers(r, f)),
      );
      const reason = selectionDisabledReason(
        currentState.reversibleManual,
        currentState.maskOnly,
      );
      const mask = button("Mask", () => {
        if (reason) return;
        cancel();
        currentSend({
          type: "manual",
          pageIndex: currentState.pageIndex,
          ...r,
          choice: "replace",
        });
      });
      if (reason) {
        mask.disabled = true;
        mask.title = reason;
        mask.setAttribute("aria-description", reason);
      } else {
        mask.title = "Save this selection locally for restoration";
      }
      const redact = button("Redact", () => {
        cancel();
        currentSend({
          type: "manual",
          pageIndex: currentState.pageIndex,
          ...r,
        });
      });
      (reason ? redact : mask).className = "primary";
      const phrase = page.text.slice(r.start, r.end).trim();
      redact.title = "Redact " + page.text.slice(r.start, r.end);
      const count = countMatches(currentState.pages, phrase);
      // Matches are whole words, so make sure they include the selection itself
      if (
        count > 1 &&
        phraseMatches(page.text, phrase).some((match) => covers(r, match))
      ) {
        const all = button(`Redact all ${count}`, () => {
          cancel();
          currentSend({ type: "phrase", phrase });
        });
        all.title = `Redact all ${count} matches in this PDF`;
      }
    } catch (error) {
      bar.textContent =
        error instanceof Error ? error.message : "Invalid selection";
    }
    const close = button("×", cancel);
    close.setAttribute("aria-label", "Cancel");
    close.title = "Cancel";
    bar.hidden = false;
    bar.style.left =
      Math.max(4, Math.min(rect.left, innerWidth - bar.offsetWidth - 4)) + "px";
    bar.style.top =
      Math.max(
        4,
        rect.bottom + bar.offsetHeight + 12 < innerHeight
          ? rect.bottom + 8
          : rect.top - bar.offsetHeight - 8,
      ) + "px";
  }
  function scheduleCapture() {
    if (frame || controller.signal.aborted) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      if (!controller.signal.aborted) capture();
    });
  }
  window.addEventListener("scroll", scheduleCapture, {
    ...options,
    capture: true,
  });
  window.addEventListener("resize", scheduleCapture, options);
  let dragging = false;
  container.addEventListener(
    "pointerdown",
    () => {
      dragging = true;
    },
    options,
  );
  document.addEventListener(
    "pointerup",
    () => {
      if (dragging) {
        dragging = false;
        if (window.getSelection()?.isCollapsed) reset();
        else capture();
      }
    },
    options,
  );
  document.addEventListener(
    "pointercancel",
    () => {
      dragging = false;
    },
    options,
  );
  document.addEventListener(
    "selectionchange",
    () => {
      if (!dragging) capture();
    },
    options,
  );
  document.addEventListener(
    "keydown",
    (e) => {
      if (e.key === "Escape" && !bar.hidden) {
        e.preventDefault();
        cancel();
      }
    },
    options,
  );
}
