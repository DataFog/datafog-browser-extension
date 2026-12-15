import type { PdfViewerSnapshot, PdfViewerCommand } from "./pdf-view";
import {
  covers,
  overlaps,
  validateRange,
  snapRange,
  selectionDisabledReason,
} from "./pdf-manual";
const listeners = new WeakMap<HTMLElement, AbortController>();
export function clearSelectionBar(container: HTMLElement) {
  listeners.get(container)?.abort();
}
export function selectionBar(
  container: HTMLElement,
  state: PdfViewerSnapshot,
  send: (c: PdfViewerCommand) => void,
) {
  clearSelectionBar(container);
  if (!state.reviewId || state.sealed || state.working) return;
  const controller = new AbortController();
  listeners.set(container, controller);
  const options = { signal: controller.signal };
  const bar = document.createElement("div");
  bar.className = "manual-bar";
  bar.setAttribute("aria-live", "polite");
  bar.hidden = true;
  container.before(bar);
  controller.signal.addEventListener("abort", () => bar.remove());
  bar.addEventListener("mousedown", (e) => e.preventDefault());
  const page = state.pages[state.pageIndex];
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
  const positions = new WeakMap<Node, number>();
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
        state.mode === "as-sent" &&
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
        state.reversibleManual,
        state.maskOnly,
      );
      const reversible = button("Reversible mask", () => {
        if (reason) return;
        cancel();
        send({
          type: "manual",
          pageIndex: state.pageIndex,
          ...r,
          choice: "replace",
        });
      });
      if (reason) {
        reversible.disabled = true;
        reversible.title = reason;
        reversible.setAttribute("aria-description", reason);
      } else {
        reversible.title = "Save this selection locally for restoration";
      }
      const mask = button("Mask", () => {
        cancel();
        send({ type: "manual", pageIndex: state.pageIndex, ...r });
      });
      (reason ? mask : reversible).className = "primary";
      mask.title = "Mask " + page.text.slice(r.start, r.end);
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
  window.addEventListener("scroll", capture, { ...options, capture: true });
  window.addEventListener("resize", capture, options);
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
