// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { PdfViewerSnapshot } from "./pdf-view";

const BODY = readFileSync("pdf-viewer.html", "utf8")
  .split("<body>")[1]
  .split("<script")[0];

class FakeChannel {
  static latest: FakeChannel | undefined;
  listener?: (event: { data: unknown }) => void;
  postMessage = vi.fn();
  close = vi.fn();
  constructor() {
    FakeChannel.latest = this;
  }
  addEventListener(
    _type: string,
    listener: (event: { data: unknown }) => void,
  ) {
    this.listener = listener;
  }
}

function baseSnapshot(
  overrides: Partial<PdfViewerSnapshot> = {},
): PdfViewerSnapshot {
  return {
    fileName: "report.pdf",
    reviewId: "review-1",
    revision: 1,
    pages: [
      {
        pageNumber: 1,
        text: "Hello jane@example.com",
        warnings: [],
        findings: [],
      },
    ],
    pageIndex: 0,
    working: false,
    status: "Ready",
    holding: false,
    previewReady: true,
    modelDown: false,
    maskOnly: false,
    ...overrides,
  };
}

async function mountViewer(): Promise<FakeChannel> {
  vi.resetModules();
  document.body.innerHTML = BODY;
  location.hash = "#00000000-0000-4000-8000-000000000000";
  await import("./pdf-viewer");
  return FakeChannel.latest!;
}

beforeEach(() => {
  FakeChannel.latest = undefined;
  vi.stubGlobal("BroadcastChannel", FakeChannel);
});

afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.unstubAllGlobals();
  document.documentElement.replaceChildren(
    document.createElement("head"),
    document.createElement("body"),
  );
});

test("disables Insert and Copy while held or unready, shows notices, and re-enables them after insert anyway", async () => {
  const channel = await mountViewer();
  const insert = document.querySelector<HTMLButtonElement>("#insert")!;
  const copy = document.querySelector<HTMLButtonElement>("#copy")!;
  const hold = document.querySelector<HTMLElement>("#hold")!;
  const insertAnyway =
    document.querySelector<HTMLButtonElement>("#insert-anyway")!;
  const vaultDown = document.querySelector<HTMLElement>("#vault-down")!;
  const modelDown = document.querySelector<HTMLElement>("#model-down")!;

  // Held with notices active: Insert and Copy are disabled, Insert anyway is enabled
  channel.listener?.({
    data: {
      type: "snapshot",
      snapshot: baseSnapshot({
        holding: true,
        previewReady: true,
        modelDown: true,
        maskOnly: true,
      }),
    },
  });
  expect(insert.disabled).toBe(true);
  expect(copy.disabled).toBe(true);
  expect(hold.hidden).toBe(false);
  expect(insertAnyway.disabled).toBe(false);
  expect(vaultDown.hidden).toBe(false);
  expect(modelDown.hidden).toBe(false);

  // Clicking Insert anyway notifies the sidebar
  insertAnyway.click();
  expect(channel.postMessage).toHaveBeenCalledWith(
    expect.objectContaining({
      type: "command",
      command: { type: "insert-anyway" },
      reviewId: "review-1",
      revision: 1,
    }),
  );

  // Once the hold clears and preview is ready, Insert and Copy are enabled again
  channel.listener?.({
    data: {
      type: "snapshot",
      snapshot: baseSnapshot({
        holding: false,
        previewReady: true,
        working: false,
      }),
    },
  });
  expect(hold.hidden).toBe(true);
  expect(insert.disabled).toBe(false);
  expect(copy.disabled).toBe(false);
  expect(vaultDown.hidden).toBe(true);
  expect(modelDown.hidden).toBe(true);

  // An unavailable preview also disables Insert and Copy
  channel.listener?.({
    data: {
      type: "snapshot",
      snapshot: baseSnapshot({ holding: false, previewReady: false }),
    },
  });
  expect(insert.disabled).toBe(true);
  expect(copy.disabled).toBe(true);
});

test("pagehide clears the selection bar and closes the BroadcastChannel", async () => {
  const channel = await mountViewer();
  channel.listener?.({
    data: { type: "snapshot", snapshot: baseSnapshot() },
  });
  expect(document.querySelector(".manual-bar")).not.toBeNull();

  window.dispatchEvent(new Event("pagehide"));
  expect(document.querySelector(".manual-bar")).toBeNull();
  expect(channel.close).toHaveBeenCalledOnce();
});

test("offers to scan again after settings change, and to cancel while scanning", async () => {
  const channel = await mountViewer();
  const notice = document.querySelector<HTMLElement>("#rescan")!;
  const show = (changes: Partial<PdfViewerSnapshot>) =>
    channel.listener?.({
      data: { type: "snapshot", snapshot: baseSnapshot(changes) },
    });
  const commands = () =>
    channel.postMessage.mock.calls
      .map(([message]) => message.command?.type)
      .filter(Boolean);

  show({ previewReady: true });
  expect(notice.hidden).toBe(true);
  show({ stale: true, previewReady: false });
  expect(notice.hidden).toBe(false);
  expect(document.querySelector<HTMLButtonElement>("#insert")!.disabled).toBe(
    true,
  );
  notice.querySelector("button")!.click();
  show({ rescanning: true, working: true });
  const button = notice.querySelector("button")!;
  expect(button.textContent).toBe("Cancel");
  button.click();
  expect(commands()).toEqual(["rescan", "rescan-cancel"]);
});
