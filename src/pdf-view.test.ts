// @vitest-environment happy-dom
import { describe, it, expect, vi } from "vitest";
import {
  findingModes,
  renderAllControls,
  renderPdfView,
  validViewFindings,
  type PdfViewerSnapshot,
} from "./pdf-view";
import { isViewerCommand } from "./pdf-viewer-client";
const state = (): PdfViewerSnapshot => ({
  fileName: "example.pdf",
  pages: [
    {
      pageNumber: 1,
      text: "Email jane@example.com. Again jane@example.com.",
      warnings: [],
      findings: [
        {
          id: "first",
          start: 6,
          end: 22,
          original: "jane@example.com",
          entityType: "EMAIL",
          action: "replace",
          replacement: "[[EMAIL_TEST]]",
        },
        {
          id: "second",
          start: 30,
          end: 46,
          original: "jane@example.com",
          entityType: "EMAIL",
          action: "keep",
        },
      ],
    },
  ],
  pageIndex: 0,
  working: false,
  status: "Ready",
});
describe("PDF shared document rendering", () => {
  it("preserves complete original text and distinct repeated findings", () => {
    const container = document.createElement("article");
    renderPdfView(container, state(), () => {});
    expect(container.textContent).toBe(state().pages[0].text);
    expect(container.querySelectorAll(".pdf-inline-value")).toHaveLength(2);
  });
  it("shows reserved replacements as sent while retaining kept occurrences", () => {
    const container = document.createElement("article");
    renderPdfView(container, { ...state(), mode: "as-sent" }, () => {});
    expect(container.textContent).toBe(
      "Email [[EMAIL_TEST]]. Again jane@example.com.",
    );
  });
  it("anchors per-occurrence controls and dispatches exact action IDs", () => {
    const container = document.createElement("article");
    document.body.append(container);
    const command = vi.fn();
    renderPdfView(container, { ...state(), selectedId: "second" }, command);
    const buttons = container.querySelectorAll<HTMLButtonElement>(
      ".pdf-inline-controls button",
    );
    buttons[0].click();
    expect(Array.from(buttons, (button) => button.textContent)).toEqual([
      "Mask",
      "Redact",
      "Keep",
    ]);
    const updated = state();
    updated.pages[0].findings[1].action = "replace";
    renderPdfView(container, { ...updated, selectedId: "second" }, command);
    container
      .querySelector<HTMLInputElement>('button[data-mode="redact"]')!
      .click();
    container.remove();
    expect(command.mock.calls).toEqual([
      [{ type: "action", id: "second", action: "replace" }],
      [{ type: "action", id: "second", action: "redact" }],
    ]);
  });
  it("keeps Mask disabled and allows Redact without the vault or for manual phrases", () => {
    const finding = state().pages[0].findings[1];
    const command = vi.fn();
    for (const manual of [false, true]) {
      const controls = findingModes(
        { ...finding, manual },
        false,
        command,
        !manual,
      );
      controls
        .querySelector<HTMLButtonElement>('[data-mode="redact"]')!
        .click();
      expect(command).toHaveBeenCalledWith({
        type: "action",
        id: finding.id,
        action: "redact",
      });
      const reversible = controls.querySelector<HTMLInputElement>(
        'button[data-mode="replace"]',
      )!;
      expect(reversible.disabled).toBe(true);
      expect(reversible.title).toBeTruthy();
      expect(reversible.getAttribute("aria-description")).toBe(
        reversible.title,
      );
      expect(
        controls.querySelector<HTMLInputElement>('button[data-mode="redact"]')!
          .disabled,
      ).toBe(false);
    }
  });
  it("never interprets document text as HTML", () => {
    const container = document.createElement("article");
    const snapshot = state();
    snapshot.pages[0] = {
      pageNumber: 1,
      text: "<script>alert(1)</script>",
      warnings: [],
      findings: [],
    };
    renderPdfView(container, snapshot, () => {});
    expect(container.querySelector("script")).toBeNull();
    expect(container.textContent).toBe("<script>alert(1)</script>");
  });
  it("omits invalid or overlapping findings without dropping original content", () => {
    const snapshot = state();
    snapshot.pages[0].findings[1].start = 7;
    expect(validViewFindings(snapshot.pages[0])).toHaveLength(1);
  });
  it("rejects malformed viewer commands", () => {
    expect(
      isViewerCommand({ type: "action", id: "first", action: "send" }),
    ).toBe(false);
    const selection = { type: "manual", pageIndex: 0, start: 1, end: 5 };
    expect(isViewerCommand({ ...selection, choice: "replace" })).toBe(true);
    expect(isViewerCommand({ ...selection, choice: "unknown" })).toBe(false);
    expect(isViewerCommand({ type: "page", pageIndex: 1.5 })).toBe(false);
    expect(
      isViewerCommand({ type: "action", id: "first", action: "redact" }),
    ).toBe(true);
    expect(isViewerCommand({ type: "all", action: "include" })).toBe(false);
    expect(isViewerCommand({ type: "all", action: "send" })).toBe(false);
    expect(
      isViewerCommand({ type: "action", id: "first", action: "include" }),
    ).toBe(false);
  });
  it("shows controls for every value on all pages, and only with two or more", () => {
    const snapshot = state();
    const container = document.createElement("div");
    const onCommand = vi.fn();
    renderAllControls(container, snapshot.pages, false, onCommand);
    expect(container.hidden).toBe(false);
    expect(container.textContent).toContain(
      "Mask saves originals in your vault. Redact doesn’t.",
    );
    const mode = (action: string) =>
      container.querySelector<HTMLButtonElement>(`[data-mode="${action}"]`)!;
    expect(mode("replace").textContent).toBe("Mask");
    expect(mode("redact").textContent).toBe("Redact");
    expect(mode("keep").textContent).toBe("Keep");
    expect(mode("replace").getAttribute("aria-pressed")).toBe("false");
    expect(mode("redact").getAttribute("aria-pressed")).toBe("false");
    mode("keep").click();
    mode("redact").click();
    expect(onCommand.mock.calls).toEqual([
      [{ type: "all", action: "keep" }],
      [{ type: "all", action: "redact" }],
    ]);
    renderAllControls(
      container,
      [{ ...snapshot.pages[0], findings: [snapshot.pages[0].findings[0]] }],
      false,
      onCommand,
    );
    expect(container.hidden).toBe(true);
    expect(container.childElementCount).toBe(0);
  });
});

it("keeps original offsets for reverse keyboard selections and releases the selection on Escape", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const send = vi.fn();
  const text = "🙂 Jose\u0301\nRua Nova";
  const source = {
    fileName: "one.pdf",
    reviewId: "r",
    revision: 1,
    working: false,
    status: "",
    pageIndex: 0,
    mode: "original" as const,
    pages: [{ pageNumber: 1, text, warnings: [], findings: [] }],
  };
  renderPdfView(container, source, send);
  const node = container.firstChild!;
  const select = () => {
    window.getSelection()!.setBaseAndExtent(node, text.length, node, 3);
    document.dispatchEvent(new Event("selectionchange"));
  };
  select();
  const bar = document.querySelector<HTMLElement>(".manual-bar")!;
  expect(bar.querySelector("button.primary")?.getAttribute("title")).toBe(
    "Redact " + text.slice(3),
  );
  document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(bar.querySelector("button")).toBeNull();
  select();
  bar.querySelector<HTMLButtonElement>("button.primary")!.click();
  expect(send).toHaveBeenCalledWith({
    type: "manual",
    pageIndex: 0,
    start: 3,
    end: text.length,
  });
  renderPdfView(container, { ...source, sealed: true }, send);
  container.remove();
});

it("reuses selection listeners across renders and throttles scroll/resize to one frame", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const send = vi.fn();
  const base: PdfViewerSnapshot = {
    fileName: "one.pdf",
    reviewId: "r",
    revision: 1,
    working: false,
    status: "",
    pageIndex: 0,
    mode: "original",
    pages: [
      { pageNumber: 1, text: "First page text", warnings: [], findings: [] },
      { pageNumber: 2, text: "Second page text", warnings: [], findings: [] },
    ],
  };
  const addDoc = vi.spyOn(document, "addEventListener");
  const addWin = vi.spyOn(window, "addEventListener");
  const callbacks: FrameRequestCallback[] = [];
  const raf = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
  const cancel = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation(() => {});
  try {
    renderPdfView(container, base, send);
    const bar = document.querySelector<HTMLElement>(".manual-bar")!;
    const docAdds = addDoc.mock.calls.length;
    const winAdds = addWin.mock.calls.length;

    // Switching pages reuses the existing bar and listeners without rebinding
    renderPdfView(container, { ...base, pageIndex: 1 }, send);
    expect(document.querySelector<HTMLElement>(".manual-bar")).toBe(bar);
    expect(addDoc).toHaveBeenCalledTimes(docAdds);
    expect(addWin).toHaveBeenCalledTimes(winAdds);

    // Selection against the re-rendered page still computes fresh offsets
    const node = container.firstChild!;
    window.getSelection()!.setBaseAndExtent(node, 0, node, 6);
    for (let i = 0; i < 4; i++) {
      window.dispatchEvent(new Event("scroll"));
      window.dispatchEvent(new Event("resize"));
    }
    expect(raf).toHaveBeenCalledOnce();
    callbacks[0](16);
    expect(bar.hidden).toBe(false);
    bar.querySelector<HTMLButtonElement>("button.primary")!.click();
    expect(send).toHaveBeenCalledWith({
      type: "manual",
      pageIndex: 1,
      start: 0,
      end: 6,
    });

    // Sealing cancels any pending frame and tears down the bar
    window.dispatchEvent(new Event("scroll"));
    expect(raf).toHaveBeenCalledTimes(2);
    renderPdfView(container, { ...base, pageIndex: 1, sealed: true }, send);
    expect(cancel).toHaveBeenCalledWith(2);
    expect(document.querySelector(".manual-bar")).toBeNull();
  } finally {
    addDoc.mockRestore();
    addWin.mockRestore();
    raf.mockRestore();
    cancel.mockRestore();
    container.remove();
  }
});

it("offers Redact all with the number of matches on every page", () => {
  const container = document.createElement("div");
  document.body.append(container);
  const send = vi.fn();
  const source: PdfViewerSnapshot = {
    fileName: "one.pdf",
    reviewId: "r",
    revision: 1,
    working: false,
    status: "",
    pageIndex: 0,
    mode: "original",
    pages: ["orchid delta", "Orchid, orchids"].map((text, i) => ({
      pageNumber: i + 1,
      text,
      warnings: [],
      findings: [],
    })),
  };
  renderPdfView(container, source, send);
  const select = (start: number, end: number) => {
    const node = container.firstChild!;
    window.getSelection()!.setBaseAndExtent(node, start, node, end);
    document.dispatchEvent(new Event("selectionchange"));
    return Array.from(
      document.querySelectorAll<HTMLButtonElement>(".manual-bar button"),
    );
  };

  // "delta" appears once, so there's nothing more to redact
  expect(select(7, 12).map((button) => button.textContent)).toEqual([
    "Mask",
    "Redact",
    "×",
  ]);
  const buttons = select(0, 6);
  expect(buttons.map((button) => button.textContent)).toEqual([
    "Mask",
    "Redact",
    "Redact all 2",
    "×",
  ]);
  buttons[2].click();
  expect(send.mock.calls).toEqual([[{ type: "phrase", phrase: "orchid" }]]);
  renderPdfView(container, { ...source, sealed: true }, send);
  container.remove();
});
