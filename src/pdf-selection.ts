import { SCOPED_RESTORATION } from "./scoped-restoration";
import type { PdfViewerSnapshot, PdfViewerCommand } from "./pdf-view";
import { overlaps, validateRange } from "./pdf-manual";
const listeners = new WeakMap<HTMLElement, AbortController>();
export function clearSelectionBar(container: HTMLElement) {
  listeners.get(container)?.abort();
  if (container.previousElementSibling?.matches(".manual-bar"))
    container.previousElementSibling.remove();
}
export function selectionBar(
  container: HTMLElement,
  state: PdfViewerSnapshot,
  send: (c: PdfViewerCommand) => void,
) {
  clearSelectionBar(container);
  if (!state.reviewId || state.sealed) return;
  const controller = new AbortController();
  listeners.set(container, controller);
  const options = { signal: controller.signal };
  const bar = document.createElement("div");
  bar.className = "manual-bar";
  bar.setAttribute("aria-live", "polite");
  container.before(bar);
  const page = state.pages[state.pageIndex];
  const button = (title: string, fn: () => void) => {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = title;
    b.disabled = state.working;
    b.addEventListener("click", fn);
    bar.append(b);
  };
  const reset = () => {
    bar.textContent =
      state.mode === "original"
        ? "Select text to mask anything DataFog missed. "
        : "";
    if (state.canUndo)
      button("Undo manual change", () => send({ type: "undo-mask" }));
  };
  reset();
  if (state.working || state.mode !== "original") return;
  const positions = new WeakMap<Node, number>();
  let at = 0;
  function visit(node: Node) {
    positions.set(node, at);
    if (node instanceof Element && node.matches(".pdf-inline-controls")) return;
    if (node instanceof Text) at += node.length;
    else for (const child of node.childNodes) visit(child);
  }
  visit(container);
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
    const selection = window.getSelection();
    if (!selection?.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!container.contains(range.commonAncestorContainer)) {
      if (
        container.contains(range.startContainer) ||
        container.contains(range.endContainer)
      )
        bar.textContent = "Select a shorter section in one column.";
      return;
    }
    const start = offset(range.startContainer, range.startOffset),
      end = offset(range.endContainer, range.endOffset);
    const r = { start, end };
    try {
      validateRange(
        page.text,
        r,
        page.findings.filter((f) => !f.manual),
        page.findings.filter((f) => f.manual),
      );
      if (range.toString() !== page.text.slice(start, end))
        throw new Error("Close the controls and select the text again.");
    } catch (error) {
      bar.textContent =
        error instanceof Error ? error.message : "Invalid selection";
      button("Cancel", cancel);
      return;
    }
    const covered = page.findings.filter((f) => overlaps(f, r));
    bar.textContent = "";
    const quote = document.createElement("div");
    quote.textContent = page.text.slice(start, end);
    bar.append(quote);
    if (covered.length)
      bar.append(
        "Replaces " +
          covered.map((f) => f.original + " (" + f.action + ")").join(", ") +
          ". ",
      );
    if (SCOPED_RESTORATION && state.reversibleManual)
      bar.append(
        "Mask saves no original. Reversible mask saves the selection locally. ",
      );
    else if (covered.some((f) => f.action === "replace"))
      bar.append(
        "This selection will be masked without saving new originals. ",
      );
    button(SCOPED_RESTORATION ? "Mask" : "Mask selected text", () =>
      send({ type: "manual", pageIndex: state.pageIndex, start, end }),
    );
    if (SCOPED_RESTORATION) {
      if (state.reversibleManual && !state.maskOnly)
        button("Reversible mask", () =>
          send({
            type: "manual",
            choice: "replace",
            pageIndex: state.pageIndex,
            start,
            end,
          }),
        );
      else
        bar.append(
          state.maskOnly
            ? " Reversible mask requires an unlocked vault. "
            : " Reversible mask is unavailable because delivery to this conversation cannot be verified. ",
        );
    }
    button("Cancel", cancel);
  }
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
      if (e.key === "Escape" && bar.querySelector("div")) cancel();
    },
    options,
  );
}
