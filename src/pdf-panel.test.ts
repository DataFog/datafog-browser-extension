// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PdfPreviewResponse, PdfRequest } from "./messages";
import { MODEL_DOWN, VAULT_DOWN, VAULT_DOWN_REASON } from "./notices";
const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));
const extraction = vi.hoisted(() => vi.fn());
const viewerCopy = vi.hoisted(() => vi.fn());
const storageChanged = vi.hoisted(() => vi.fn());
const viewerOpen = vi.hoisted(() => vi.fn());
const viewerUpdate = vi.hoisted(() => vi.fn());
const viewerReject = vi.hoisted(() => vi.fn());
vi.mock("./pdf", () => ({ extractPdf: extraction, MAX_PDF_MB: 50 }));
vi.mock("./pdf-viewer-client", () => ({
  closePdfViewer: vi.fn(),
  updatePdfViewer: viewerUpdate,
  openPdfViewer: viewerOpen,
  copyPdfViewerText: viewerCopy,
  rejectPdfViewerCopy: viewerReject,
}));
const BODY = readFileSync("panel.html", "utf8")
  .split("<body>")[1]
  .split("<script")[0];
const original = "jane@example.org";
let send: ReturnType<typeof vi.fn>;
let exact: PdfPreviewResponse;
let previewCount = 0;
/**
 * Answer the panel's requests as the service worker would.
 *
 * @param request The request.
 * @returns The answer.
 */
async function answer(request: PdfRequest): Promise<object> {
  if (request.type === "pdf-target")
    return {
      tabId: 7,
      url: "https://chatgpt.com/c/1",
      text: "My draft",
      revision: 1,
      documentId: "doc",
    };
  if (request.type === "pdf-scan") {
    const at = request.text.indexOf(original);
    return {
      policyVersion: "p1",
      findings:
        at < 0
          ? []
          : [
              {
                start: at,
                end: at + original.length,
                entityType: "EMAIL",
                original,
                action: "replace",
              },
            ],
    };
  }
  if (request.type === "pdf-preview") {
    exact = {
      previewId: String(++previewCount),
      policyVersion: "p1",
      chunks: request.chunks.map((chunk) => {
        const finding = chunk.findings[0];
        if (!finding) return { id: chunk.id, text: chunk.text, edits: [] };
        const replacement =
          finding.action === "redact" ? "[EMAIL]" : "[[EMAIL_A]]";
        if (finding.action === "keep")
          return { id: chunk.id, text: chunk.text, edits: [] };
        return {
          id: chunk.id,
          text:
            chunk.text.slice(0, finding.start) +
            replacement +
            chunk.text.slice(finding.end),
          edits: [{ start: finding.start, end: finding.end, replacement }],
        };
      }),
    };
    return exact;
  }
  if (request.type === "pdf-apply") return { ...exact, saved: true };
  return {};
}
const tick = async () => {
  await new Promise((resolve) => setTimeout(resolve, 0));
};
const get = (id: string) => document.getElementById(id)!;
beforeEach(async () => {
  recordUsage.mockClear();
  vi.resetModules();
  document.body.innerHTML = BODY;
  extraction.mockResolvedValue({
    pages: [
      { pageNumber: 1, text: `Hello ${original}.`, blocks: [], warnings: [] },
    ],
    warnings: [],
  });
  viewerCopy.mockReset().mockResolvedValue(undefined);
  viewerReject.mockReset();
  storageChanged.mockReset();
  viewerOpen.mockReset().mockResolvedValue(undefined);
  previewCount = 0;
  send = vi.fn(answer);
  vi.stubGlobal("chrome", {
    runtime: { sendMessage: send },
    storage: {
      local: { get: async () => ({}), set: async () => {} },
      onChanged: { addListener: storageChanged },
    },
    windows: { getCurrent: async () => ({ id: 1 }) },
  });
  await import("./pdf-panel");
  await tick();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
function choose(): void {
  const input = document.querySelector<HTMLInputElement>("#pdf-file")!;
  Object.defineProperty(input, "files", {
    value: [new File(["%PDF"], "contract.pdf", { type: "application/pdf" })],
  });
  input.dispatchEvent(new Event("change"));
}
async function load(): Promise<void> {
  choose();
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
}
test("docked review toggles exact output, changes an occurrence, and inserts only the committed preview", async () => {
  await load();
  expect(get("pdf-tools").dataset.state).toBe("review");
  expect(get("pdf-file-name").textContent).toBe("contract.pdf");
  expect(get("pdf-as-sent").getAttribute("aria-pressed")).toBe("true");
  get("pdf-original").click();
  expect(get("pdf-preview").textContent).toBe(`Hello ${original}.`);
  get("pdf-as-sent").click();
  expect(get("pdf-preview").textContent).toBe("Hello [[EMAIL_A]].");
  expect(send).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-insert" }),
  );
  document.querySelector<HTMLButtonElement>(".pdf-inline-value")!.click();
  const mask = document.querySelector<HTMLInputElement>(
    '.seg button[data-mode="redact"]',
  )!;
  mask.click();
  await vi.waitFor(() =>
    expect(get("pdf-preview").textContent).toContain("[EMAIL]"),
  );
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-apply", previewId: exact.previewId }),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-insert", text: "Hello [EMAIL]." }),
  );
  expect(recordUsage.mock.calls).toEqual([
    ["pdf_processed"],
    ["pdf_review_completed"],
    ["mask_applied"],
  ]);
});
test("previous and next move one page at a time and stop at the ends", async () => {
  extraction.mockResolvedValue({
    pages: [1, 2, 3].map((pageNumber) => ({
      pageNumber,
      text: `Page ${pageNumber} for ${original}.`,
      blocks: [],
      warnings: [],
    })),
    warnings: [],
  });
  await load();
  const previous = document.querySelector<HTMLButtonElement>("#pdf-previous")!;
  const next = document.querySelector<HTMLButtonElement>("#pdf-next")!;
  const select = document.querySelector<HTMLSelectElement>("#pdf-page")!;
  expect([previous.disabled, next.disabled]).toEqual([true, false]);
  next.click();
  expect(select.value).toBe("1");
  expect(get("pdf-preview").textContent).toContain("Page 2");
  expect([previous.disabled, next.disabled]).toEqual([false, false]);
  next.click();
  expect(get("pdf-preview").textContent).toContain("Page 3");
  expect([previous.disabled, next.disabled]).toEqual([false, true]);
  previous.click();
  expect(select.value).toBe("1");
  select.value = "0";
  select.dispatchEvent(new Event("change"));
  expect(get("pdf-preview").textContent).toContain("Page 1");
  expect([previous.disabled, next.disabled]).toEqual([true, false]);
});
test("a one-page PDF has no other page to move to", async () => {
  await load();
  expect(
    document.querySelector<HTMLButtonElement>("#pdf-previous")!.disabled,
  ).toBe(true);
  expect(document.querySelector<HTMLButtonElement>("#pdf-next")!.disabled).toBe(
    true,
  );
});
test("removing a file releases its exact reservation and clears raw document text", async () => {
  await load();
  const previewId = exact.previewId;
  get("pdf-cancel").click();
  await tick();
  expect(get("pdf-tools").dataset.state).toBe("empty");
  expect(get("pdf-preview").textContent).toBe("");
  expect(send).toHaveBeenCalledWith({ type: "pdf-preview-cancel", previewId });
  expect(recordUsage.mock.calls).toEqual([["pdf_processed"]]);
  expect(send).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-apply" }),
  );
});

test("larger-view Copy delivers only committed approved text to the viewer and supports retry", async () => {
  await load();
  const sideClipboard = vi
    .spyOn(navigator.clipboard, "writeText")
    .mockResolvedValue(undefined);
  get("pdf-larger").click();
  const onCommand = viewerOpen.mock.calls[0][1];
  viewerCopy.mockRejectedValueOnce(new Error("clipboard_denied"));
  onCommand({ type: "copy" });
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("Could not copy"),
  );
  expect(viewerCopy).toHaveBeenCalledWith("Hello [[EMAIL_A]].");
  expect(recordUsage.mock.calls).toEqual([["pdf_processed"]]);
  expect(sideClipboard).not.toHaveBeenCalled();
  expect(
    send.mock.calls.filter(([request]) => request.type === "pdf-apply"),
  ).toHaveLength(1);
  onCommand({ type: "copy" });
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("Copied to clipboard"),
  );
  expect(
    send.mock.calls.filter(([request]) => request.type === "pdf-apply"),
  ).toHaveLength(1);
  expect(send).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-insert" }),
  );
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(recordUsage.mock.calls).toEqual([
    ["pdf_processed"],
    ["pdf_review_completed"],
    ["mask_applied"],
    ["reversible_masking_used"],
  ]);
});

test("larger-view Copy rejects pending clipboard data when saving fails", async () => {
  await load();
  get("pdf-larger").click();
  const onCommand = viewerOpen.mock.calls[0][1];
  send
    .mockImplementationOnce(async () => ({}))
    .mockImplementationOnce(async () => ({ error: "vault_write_failed" }));
  onCommand({ type: "copy" });
  await vi.waitFor(() => expect(viewerReject).toHaveBeenCalled());
  expect(viewerCopy).not.toHaveBeenCalled();
  expect(get("pdf-status").textContent).toContain("vault_write_failed");
  expect(recordUsage.mock.calls).toEqual([["pdf_processed"], ["vault_error"]]);
});

test("an extraction failure reports only its category", async () => {
  extraction.mockRejectedValueOnce(new Error("Cannot open contract.pdf"));
  choose();
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("Cannot open"),
  );
  expect(recordUsage.mock.calls).toEqual([["pdf_error"]]);
});

test("a rejected file size does not count as a processing failure", async () => {
  extraction.mockRejectedValueOnce(new Error("Choose a PDF of 50 MB or less."));
  choose();
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("50 MB"),
  );
  expect(recordUsage).not.toHaveBeenCalled();
});

test("a cancelled extraction cannot report a late result", async () => {
  let fail!: (error: Error) => void;
  extraction.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  choose();
  await vi.waitFor(() => expect(fail).toBeDefined());
  get("pdf-cancel").click();
  fail(new Error("late failure"));
  await tick();
  expect(recordUsage).not.toHaveBeenCalled();
});

test("shows the size limit before a PDF is chosen", () => {
  expect(get("pdf-size-limit").textContent).toBe("Up to 50 MB");
  expect(get("pdf-drop").getAttribute("aria-describedby")).toBe(
    "pdf-size-limit",
  );
});
test("new users can drop a PDF without accepting terms", async () => {
  expect(document.querySelector<HTMLInputElement>("#pdf-file")!.disabled).toBe(
    false,
  );
  const event = new DragEvent("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      files: [new File(["%PDF"], "dropped.pdf", { type: "application/pdf" })],
    },
  });
  get("pdf-drop").dispatchEvent(event);
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
  expect(get("pdf-file-name").textContent).toBe("dropped.pdf");
  expect(extraction).toHaveBeenCalled();
});

/**
 * The requests the panel sent.
 *
 * @returns Each request, in order.
 */
function requests(): PdfRequest[] {
  return send.mock.calls.flatMap(([request]: unknown[]) =>
    isRequest(request) ? [request] : [],
  );
}

/**
 * Whether a value is a request the panel sends.
 *
 * @param value The value.
 * @returns True for a request.
 */
function isRequest(value: unknown): value is PdfRequest {
  return typeof value === "object" && value !== null && "type" in value;
}

const LONG = `Hello ${original}.${"a".repeat(9000)} end`;

/**
 * Answer PDF scans with a function of each chunk's text, and give the file
 * one long page.
 *
 * @param scan The answer for a chunk.
 */
function scanWith(scan: (text: string, usual: object) => unknown): void {
  extraction.mockResolvedValue({
    pages: [{ pageNumber: 1, text: LONG, blocks: [], warnings: [] }],
    warnings: [],
  });
  send.mockImplementation(async (request: PdfRequest) =>
    request.type === "pdf-scan"
      ? scan(request.text, await answer(request))
      : answer(request),
  );
}

test("only the text that fails stays unchecked, even on a short page", async () => {
  const filler = "word ".repeat(300);
  const text = `Hello ${original}. ${filler}BROKEN ${filler}`;
  scanWith((scanned, usual) =>
    scanned.includes("BROKEN") ? { error: "model_failed" } : usual,
  );
  extraction.mockResolvedValue({
    pages: [{ pageNumber: 1, text, blocks: [], warnings: [] }],
    warnings: [],
  });

  await load();

  expect(get("pdf-page-warning").textContent).toContain(
    "Part of this page couldn't be checked",
  );
  const previewed = requests().find(
    (request) => request.type === "pdf-preview",
  );
  const checked =
    previewed?.type === "pdf-preview"
      ? previewed.chunks.reduce((sum, chunk) => sum + chunk.text.length, 0)
      : 0;
  // Only a few hundred characters around the failing word stay unchecked
  expect(checked).toBeGreaterThan(text.length - 400);
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "pdf-insert",
      text: text.replace(original, "[[EMAIL_A]]"),
    }),
  );
});

test("a part that can't be checked on a long page is flagged, and the rest is still reviewed", async () => {
  scanWith((text, usual) =>
    text.endsWith(" end") ? { error: "model_failed" } : usual,
  );

  await load();

  expect(get("pdf-status").textContent).toContain(
    "1 page has text that couldn't be checked",
  );
  expect(send).not.toHaveBeenCalledWith(
    expect.objectContaining({
      type: "pdf-preview",
      chunks: expect.arrayContaining([
        expect.objectContaining({ text: expect.stringMatching(/ end$/) }),
      ]),
    }),
  );
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "pdf-insert",
      text: LONG.replace(original, "[[EMAIL_A]]"),
    }),
  );
});

test("stops splitting once the file's extra checks run out", async () => {
  scanWith((text, usual) => (text ? { error: "model_failed" } : usual));
  extraction.mockResolvedValue({
    pages: [
      { pageNumber: 1, text: `Hello ${original}.`, blocks: [], warnings: [] },
      { pageNumber: 2, text: "word ".repeat(20_000), blocks: [], warnings: [] },
    ],
    warnings: [],
  });

  choose();

  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain(
      "PDF could not be reviewed",
    ),
  );
  const scans = requests().filter(
    (request) => request.type === "pdf-scan",
  ).length;
  // Each failed check also checks no text; splits cost at most 64 checks
  expect(scans).toBeLessThan(2 * (64 + 20));
});

test("stops the review when even no text can be checked", async () => {
  scanWith(() => ({ error: "vault_unavailable" }));

  choose();

  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain(
      "PDF could not be reviewed (vault_unavailable)",
    ),
  );
  expect(recordUsage.mock.calls).toEqual([["vault_error"]]);
  expect(send).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-preview" }),
  );
});

test("with sends held, unchecked values wait for Insert anyway", async () => {
  scanWith((text, usual) => ({
    ...usual,
    blockSends: true,
    unresolved: text.startsWith("Hello")
      ? [{ start: 0, end: 5, entityType: "PERSON" }]
      : [],
  }));

  choose();

  await vi.waitFor(() => expect(get("pdf-hold").hidden).toBe(false));
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("1 page has"),
  );
  expect(get("pdf-page-warning").textContent).toContain("“Hello”");
  expect(
    document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
  ).toBe(true);
  expect(document.querySelector<HTMLButtonElement>("#pdf-copy")!.disabled).toBe(
    true,
  );
  // Larger viewer snapshot reflects hold and preview readiness
  get("pdf-larger").click();
  expect(viewerOpen.mock.calls.at(-1)?.[0]).toMatchObject({
    holding: true,
    previewReady: true,
  });
  get("pdf-insert-anyway").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ type: "pdf-insert" }),
  );
});

test("Insert and Copy are enabled again after choosing to insert anyway when review continues", async () => {
  scanWith((text, usual) => ({
    ...usual,
    blockSends: true,
    modelUnavailable: true,
    unresolved: text.startsWith("Hello")
      ? [{ start: 0, end: 5, entityType: "PERSON" }]
      : [],
  }));

  choose();

  await vi.waitFor(() => expect(get("pdf-hold").hidden).toBe(false));
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("1 page has"),
  );
  get("pdf-larger").click();
  const onCommand = viewerOpen.mock.calls.at(-1)?.[1];
  expect(viewerOpen.mock.calls.at(-1)?.[0]).toMatchObject({
    holding: true,
    previewReady: true,
    modelDown: true,
  });

  // Fail the first insert attempt so review stays open, then re-toggle a finding to rebuild preview
  send.mockImplementationOnce(async () => ({ error: "pdf_target_changed" }));
  onCommand({ type: "insert-anyway" });
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("pdf_target_changed"),
  );
  expect(get("pdf-hold").hidden).toBe(true);

  // Trigger a fresh preview: Insert and Copy are enabled again in sidebar and viewer snapshot
  onCommand({ type: "action", id: "0:6:22", action: "keep" });
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
  expect(document.querySelector<HTMLButtonElement>("#pdf-copy")!.disabled).toBe(
    false,
  );
  expect(viewerUpdate.mock.calls.at(-1)?.[0]).toMatchObject({
    holding: false,
    previewReady: true,
  });
});

test("with sends held, a file with nothing unchecked inserts as usual", async () => {
  scanWith((_text, usual) => ({ ...usual, blockSends: true }));

  await load();

  expect(get("pdf-hold").hidden).toBe(true);
});

/**
 * One of the controls for every value on all pages.
 *
 * @param action The control's action.
 * @returns The control.
 */
function allControl(action: string): HTMLButtonElement {
  return document.querySelector<HTMLButtonElement>(
    `#pdf-all [data-mode="${action}"]`,
  )!;
}
/** Wait until a refreshed preview can be inserted. */
async function settled(): Promise<void> {
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
}
test("keeping all automatic findings counts a dismissal and no masking on successful copy", async () => {
  const write = vi.spyOn(navigator.clipboard, "writeText").mockResolvedValue();
  extraction.mockResolvedValue({
    pages: [1, 2].map((pageNumber) => ({
      pageNumber,
      text: original,
      blocks: [],
      warnings: [],
    })),
    warnings: [],
  });
  await load();
  allControl("keep").click();
  await settled();
  expect(recordUsage.mock.calls).toEqual([["pdf_processed"]]);
  get("pdf-copy").click();
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toContain("Copied"),
  );
  expect(write).toHaveBeenCalledWith(`${original}\n\n${original}`);
  expect(recordUsage.mock.calls).toEqual([
    ["pdf_processed"],
    ["pdf_review_completed"],
    ["automatic_finding_dismissed"],
  ]);
});

test("controls for all pages change every value at once", async () => {
  extraction.mockResolvedValue({
    pages: [
      { pageNumber: 1, text: `Hello ${original}.`, blocks: [], warnings: [] },
      { pageNumber: 2, text: `Bye ${original}.`, blocks: [], warnings: [] },
    ],
    warnings: [],
  });
  await load();
  expect(get("pdf-all").hidden).toBe(false);
  expect(allControl("replace").getAttribute("aria-pressed")).toBe("true");
  allControl("keep").click();
  await settled();
  expect(allControl("keep").getAttribute("aria-pressed")).toBe("true");
  allControl("replace").click();
  await settled();
  expect(allControl("replace").getAttribute("aria-pressed")).toBe("true");
  allControl("redact").click();
  await settled();
  expect(allControl("redact").getAttribute("aria-pressed")).toBe("true");
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  const inserted = JSON.stringify(
    requests().find((request) => request.type === "pdf-insert"),
  );
  expect(inserted.match(/\[EMAIL\]/g)).toHaveLength(2);
  expect(inserted).not.toContain(original);
});

test("without the vault, a PDF review warns up front and only masks", async () => {
  extraction.mockResolvedValue({
    pages: [
      { pageNumber: 1, text: `Hello ${original}.`, blocks: [], warnings: [] },
      { pageNumber: 2, text: `Bye ${original}.`, blocks: [], warnings: [] },
    ],
    warnings: [],
  });
  send.mockImplementation(async (request: PdfRequest) => {
    const usual = await answer(request);
    if (request.type === "pdf-apply") return { ...usual, saved: false };
    if (request.type !== "pdf-scan") return usual;
    const at = request.text.indexOf(original);
    return {
      ...usual,
      maskOnly: true,
      findings:
        at < 0
          ? []
          : [
              {
                start: at,
                end: at + original.length,
                entityType: "EMAIL",
                original,
                action: "redact",
              },
            ],
    };
  });
  await load();
  expect(get("pdf-vault-down").hidden).toBe(false);
  expect(get("pdf-vault-down").textContent).toBe(
    VAULT_DOWN.title + VAULT_DOWN.body,
  );
  expect(allControl("replace").disabled).toBe(true);
  expect(allControl("replace").title).toBe(VAULT_DOWN_REASON);
  expect(allControl("replace").getAttribute("aria-description")).toBe(
    VAULT_DOWN_REASON,
  );
  expect(allControl("redact").getAttribute("aria-pressed")).toBe("true");
  document.querySelector<HTMLButtonElement>(".pdf-inline-value")!.click();
  const reversible = document.querySelector<HTMLInputElement>(
    '.pdf-value-controls button[data-mode="replace"]',
  )!;
  expect(reversible.disabled).toBe(true);
  expect(reversible.title).toBe(VAULT_DOWN_REASON);

  // Values brought back are masked, since nothing can be reversibly masked
  allControl("keep").click();
  await settled();
  allControl("redact").click();
  await settled();
  expect(allControl("redact").getAttribute("aria-pressed")).toBe("true");
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(get("pdf-inserted").textContent).toContain("Inserted into chat");
  expect(get("pdf-vault").hidden).toBe(true);
  const inserted = JSON.stringify(
    requests().find((request) => request.type === "pdf-insert"),
  );
  expect(inserted.match(/\[EMAIL\]/g)).toHaveLength(2);
  expect(inserted).not.toContain(original);
});

test("says up front when names and addresses weren't checked in a PDF", async () => {
  scanWith((_text, usual) => ({ ...usual, modelUnavailable: true }));
  await load();
  expect(get("pdf-model-down").hidden).toBe(false);
  expect(get("pdf-model-down").textContent).toBe(
    MODEL_DOWN.title + MODEL_DOWN.body,
  );
  // Nothing is held for it: every other type was checked
  expect(
    document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
  ).toBe(false);
});

test("shows no model warning when the model checked the PDF", async () => {
  await load();
  expect(get("pdf-model-down").hidden).toBe(true);
});

test("an unavailable Mask choice never silently becomes Redact", async () => {
  await load();
  get("pdf-larger").click();
  const command = viewerOpen.mock.calls[0][1];
  const before = previewCount;
  command({
    type: "manual",
    choice: "replace",
    pageIndex: 0,
    start: 0,
    end: 5,
  });
  await tick();
  expect(previewCount).toBe(before);
  expect(get("pdf-preview").textContent).toBe("Hello [[EMAIL_A]].");
  expect(get("pdf-status").textContent).toContain("Mask is unavailable");
  expect(recordUsage.mock.calls).toEqual([["pdf_processed"]]);
});

test("a scoped selection preserves its exact approved marker through Keep, Undo and insertion", async () => {
  // Simulate an eligible scan and an approved marker without authorizing a provider.
  vi.spyOn(
    await import("./scoped-restoration"),
    "SCOPED_RESTORATION",
    "get",
  ).mockReturnValue(true);
  const marker = "[[CUSTOM_AB12]]";
  extraction.mockResolvedValue({
    pages: [{ pageNumber: 1, text: "orchid orchid", blocks: [], warnings: [] }],
    warnings: [],
  });
  send.mockImplementation(async (request: PdfRequest) => {
    if (request.type === "pdf-scan")
      return { ...(await answer(request)), reversibleManual: true };
    if (request.type === "pdf-preview" && request.chunks[0].manual?.length) {
      const chunk = request.chunks[0];
      const manual = chunk.manual![0];
      const { start, end } = manual;
      const replacement = manual.action === "replace" ? marker : "[CUSTOM]";
      exact = {
        previewId: String(++previewCount),
        policyVersion: "p1",
        chunks: [
          {
            id: chunk.id,
            text:
              chunk.text.slice(0, start) + replacement + chunk.text.slice(end),
            edits: [{ start, end, replacement }],
          },
        ],
      };
      return exact;
    }
    return answer(request);
  });
  await load();
  get("pdf-larger").click();
  const command = viewerOpen.mock.calls[0][1];
  command({
    type: "manual",
    choice: "replace",
    pageIndex: 0,
    start: 7,
    end: 13,
  });
  await settled();
  expect(get("pdf-preview").textContent).toBe("orchid " + marker);
  const id =
    get("pdf-preview").querySelector<HTMLElement>(".manual")!.dataset.findingId;
  command({ type: "action", id, action: "keep" });
  await settled();
  expect(get("pdf-preview").textContent).toBe("orchid orchid");
  command({ type: "undo-mask" });
  await settled();
  expect(get("pdf-preview").textContent).toBe("orchid " + marker);
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(get("pdf-saved").textContent).toBe("1 original saved to Vault");
  expect(recordUsage.mock.calls).toEqual([
    ["pdf_processed"],
    ["pdf_review_completed"],
    ["mask_applied"],
    ["manual_mask_applied"],
    ["reversible_masking_used"],
  ]);
  expect(requests()).toContainEqual(
    expect.objectContaining({ type: "pdf-insert", text: "orchid " + marker }),
  );
});

test("a phrase covers every page, skips matches already hidden, and takes in shorter additions", async () => {
  extraction.mockResolvedValue({
    pages: [`jane doe and ${original}`, "jane doe, jane"].map((text, i) => ({
      pageNumber: i + 1,
      text,
      blocks: [],
      warnings: [],
    })),
    warnings: [],
  });
  send.mockImplementation(async (request: PdfRequest) => {
    if (request.type !== "pdf-preview") return answer(request);
    exact = {
      previewId: String(++previewCount),
      policyVersion: "p1",
      chunks: request.chunks.map((chunk) => {
        const edits = [
          ...(chunk.manual ?? []).map(({ start, end }) => ({
            start,
            end,
            replacement: "[CUSTOM]",
          })),
          ...chunk.findings.map(({ start, end }) => ({
            start,
            end,
            replacement: "[[EMAIL_A]]",
          })),
        ].toSorted((a, b) => a.start - b.start);
        let text = chunk.text;
        for (const edit of edits.toReversed())
          text =
            text.slice(0, edit.start) + edit.replacement + text.slice(edit.end);
        return { id: chunk.id, text, edits };
      }),
    };
    return exact;
  });
  await load();
  get("pdf-larger").click();
  const command = viewerOpen.mock.calls[0][1];
  const texts = async () => {
    await settled();
    const result = [];
    for (const pageIndex of [1, 0]) {
      command({ type: "page", pageIndex });
      result.unshift(get("pdf-preview").textContent);
    }
    return result;
  };

  // The "jane" inside the masked email is already hidden
  command({ type: "phrase", phrase: "jane" });
  expect(await texts()).toEqual([
    "[CUSTOM] doe and [[EMAIL_A]]",
    "[CUSTOM] doe, [CUSTOM]",
  ]);
  command({ type: "phrase", phrase: "jane doe" });
  expect(await texts()).toEqual([
    "[CUSTOM] and [[EMAIL_A]]",
    "[CUSTOM], [CUSTOM]",
  ]);
  command({ type: "phrase", phrase: "jane" });
  expect(get("pdf-status").textContent).toBe(
    "Every match is already masked or redacted.",
  );
  command({ type: "undo-mask" });
  expect(await texts()).toEqual([
    "[CUSTOM] doe and [[EMAIL_A]]",
    "[CUSTOM] doe, [CUSTOM]",
  ]);
});

test("a late result from a cancelled PDF doesn't affect the next one", async () => {
  let finishFirst!: () => void;
  let scans = 0;
  send.mockImplementation((request: PdfRequest) => {
    if (request.type !== "pdf-scan" || scans++) return answer(request);
    return new Promise((resolve) => {
      finishFirst = () =>
        void answer(request).then((usual) =>
          resolve({ ...usual, modelUnavailable: true, maskOnly: true }),
        );
    });
  });
  choose();
  await vi.waitFor(() => expect(finishFirst).toBeDefined());
  get("pdf-cancel").click();

  const event = new DragEvent("drop", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      files: [new File(["%PDF"], "next.pdf", { type: "application/pdf" })],
    },
  });
  get("pdf-drop").dispatchEvent(event);
  finishFirst();
  await vi.waitFor(() =>
    expect(
      document.querySelector<HTMLButtonElement>("#pdf-insert")!.disabled,
    ).toBe(false),
  );
  expect(get("pdf-file-name").textContent).toBe("next.pdf");
  expect(get("pdf-model-down").hidden).toBe(true);
  expect(get("pdf-vault-down").hidden).toBe(true);
});

/** Tell the panel that settings changed. */
function changeSettings(): void {
  for (const [listener] of storageChanged.mock.calls)
    listener({ policyVersion: { newValue: crypto.randomUUID() } }, "local");
}
/**
 * The notice that offers another scan.
 *
 * @returns Its button.
 */
function rescanButton(): HTMLButtonElement {
  return get("pdf-rescan").querySelector("button")!;
}

test("after settings change, Scan again checks the same file and keeps choices", async () => {
  await load();
  document.querySelector<HTMLButtonElement>(".pdf-inline-value")!.click();
  document
    .querySelector<HTMLButtonElement>('.seg button[data-mode="redact"]')!
    .click();
  await settled();
  expect(get("pdf-rescan").hidden).toBe(true);

  changeSettings();
  expect(get("pdf-rescan").hidden).toBe(false);
  expect(get("pdf-insert")).toHaveProperty("disabled", true);
  expect(get("pdf-copy")).toHaveProperty("disabled", true);
  expect(document.querySelector(".pdf-inline-value")!.textContent).toBe(
    "[EMAIL]",
  );

  const extractions = extraction.mock.calls.length;
  rescanButton().click();
  await settled();
  expect(extraction.mock.calls).toHaveLength(extractions);
  expect(get("pdf-rescan").hidden).toBe(true);
  expect(get("pdf-preview").textContent).toBe("Hello [EMAIL].");
  get("pdf-insert").click();
  await vi.waitFor(() =>
    expect(get("pdf-tools").dataset.state).toBe("inserted"),
  );
  expect(recordUsage.mock.calls.flat()).toEqual([
    "pdf_processed",
    "pdf_review_completed",
    "mask_applied",
  ]);
});

test("a rescan that's canceled or fails leaves the review as it was", async () => {
  await load();
  changeSettings();
  let finish!: () => void;
  send.mockImplementation((request: PdfRequest) =>
    request.type === "pdf-scan"
      ? new Promise((resolve) => {
          finish = () => resolve({ policyVersion: "p2", findings: [] });
        })
      : answer(request),
  );
  rescanButton().click();
  expect(rescanButton().textContent).toBe("Cancel");
  rescanButton().click();
  finish();
  await tick();
  expect(rescanButton().textContent).toBe("Scan again");
  expect(get("pdf-preview").textContent).toBe("Hello [[EMAIL_A]].");

  send.mockImplementation(async (request: PdfRequest) =>
    request.type === "pdf-scan"
      ? { error: "vault_unavailable" }
      : answer(request),
  );
  rescanButton().click();
  await vi.waitFor(() =>
    expect(get("pdf-status").textContent).toBe(
      "Couldn't scan again (vault_unavailable). Your review is unchanged.",
    ),
  );
  expect(get("pdf-preview").textContent).toBe("Hello [[EMAIL_A]].");
  expect(get("pdf-insert")).toHaveProperty("disabled", true);

  send.mockImplementation(answer);
  rescanButton().click();
  await settled();
});

test("a settings change during a scan asks for another", async () => {
  let scans = 0;
  send.mockImplementation((request: PdfRequest) => {
    if (request.type === "pdf-scan" && ++scans <= 2) changeSettings();
    return answer(request);
  });
  choose();
  await vi.waitFor(() => expect(get("pdf-rescan").hidden).toBe(false));
  await vi.waitFor(() => expect(rescanButton().textContent).toBe("Scan again"));
  rescanButton().click();
  await vi.waitFor(() => expect(scans).toBe(2));
  await vi.waitFor(() => expect(rescanButton().textContent).toBe("Scan again"));
  expect(get("pdf-insert")).toHaveProperty("disabled", true);
  rescanButton().click();
  await settled();
  expect(get("pdf-rescan").hidden).toBe(true);
});
