import { afterEach, describe, it, expect, vi } from "vitest";
import {
  openPdfViewer,
  closePdfViewer,
  copyPdfViewerText,
  rejectPdfViewerCopy,
  updatePdfViewer,
} from "./pdf-viewer-client";
import type { PdfViewerSnapshot } from "./pdf-view";
class Channel {
  static latest: Channel;
  listener?: (event: { data: unknown }) => void;
  postMessage = vi.fn();
  close = vi.fn();
  constructor() {
    Channel.latest = this;
  }
  addEventListener(
    _type: string,
    listener: (event: { data: unknown }) => void,
  ) {
    this.listener = listener;
  }
}
const snapshot: PdfViewerSnapshot = {
  fileName: "private.pdf",
  pages: [{ pageNumber: 1, text: "Private text", warnings: [], findings: [] }],
  pageIndex: 0,
  working: false,
  status: "Ready",
};
function setup(activeTab = 5) {
  const update = vi.fn(async () => ({}));
  const remove = vi.fn(async () => {});
  const onRemovedListeners = new Set<(windowId: number) => void>();
  const addRemoved = vi.fn((listener: (windowId: number) => void) => {
    onRemovedListeners.add(listener);
  });
  const removeRemoved = vi.fn((listener: (windowId: number) => void) => {
    onRemovedListeners.delete(listener);
  });
  vi.stubGlobal("BroadcastChannel", Channel);
  vi.stubGlobal("chrome", {
    runtime: { getURL: (path: string) => `chrome-extension://test/${path}` },
    windows: {
      get: vi.fn(async () => ({
        left: 100,
        top: 100,
        width: 1400,
        height: 900,
      })),
      create: vi.fn(async () => ({ id: 42 })),
      update,
      remove,
      onRemoved: {
        addListener: addRemoved,
        removeListener: removeRemoved,
      },
    },
    tabs: { query: vi.fn(async () => [{ id: activeTab }]) },
  });
  return {
    update,
    remove,
    addRemoved,
    removeRemoved,
    fireRemoved: (windowId: number) => {
      for (const listener of onRemovedListeners) listener(windowId);
    },
  };
}
afterEach(() => {
  closePdfViewer();
  vi.unstubAllGlobals();
});
describe("extension-owned PDF viewer bridge", () => {
  it("declines insertion when original browser window changed its active tab", async () => {
    const { update } = setup(8);
    const callback = vi.fn();
    await openPdfViewer(snapshot, callback, { windowId: 3, tabId: 5 });
    Channel.latest.listener?.({
      data: { type: "command", command: { type: "insert" } },
    });
    await vi.waitFor(() =>
      expect(Channel.latest.postMessage).toHaveBeenCalled(),
    );
    expect(callback).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
    expect(
      Channel.latest.postMessage.mock.calls.at(-1)?.[0].snapshot.status,
    ).toContain("active chat changed");
  });
  it("focuses only the existing origin window before dispatching insertion", async () => {
    const { update } = setup();
    const callback = vi.fn();
    await openPdfViewer(snapshot, callback, { windowId: 3, tabId: 5 });
    Channel.latest.listener?.({
      data: { type: "command", command: { type: "insert" } },
    });
    await vi.waitFor(() =>
      expect(callback).toHaveBeenCalledWith({ type: "insert" }),
    );
    expect(update).toHaveBeenCalledWith(3, { focused: true });

    update.mockClear();
    Channel.latest.listener?.({
      data: { type: "command", command: { type: "insert-anyway" } },
    });
    await vi.waitFor(() =>
      expect(callback).toHaveBeenCalledWith({ type: "insert-anyway" }),
    );
    expect(update).toHaveBeenCalledWith(3, { focused: true });
  });
  it("ignores unrecognized finding IDs and closes channel on cancellation", async () => {
    setup();
    const callback = vi.fn();
    await openPdfViewer(snapshot, callback, { windowId: 3, tabId: 5 });
    Channel.latest.listener?.({
      data: {
        type: "command",
        command: { type: "action", id: "unknown", action: "keep" },
      },
    });
    expect(callback).not.toHaveBeenCalled();
    closePdfViewer();
    expect(Channel.latest.close).toHaveBeenCalledOnce();
  });
  it("copies only approved text and resolves after viewer confirmation", async () => {
    const { update } = setup();
    const callback = vi.fn();
    await openPdfViewer(snapshot, callback, { windowId: 3, tabId: 5 });
    Channel.latest.listener?.({
      data: { type: "command", command: { type: "copy" } },
    });
    expect(callback).toHaveBeenCalledWith({ type: "copy" });
    expect(update).not.toHaveBeenCalled();
    const copied = copyPdfViewerText("Approved [[EMAIL_TOKEN]]");
    const message = Channel.latest.postMessage.mock.calls.at(-1)?.[0];
    expect(message.text).toBe("Approved [[EMAIL_TOKEN]]");
    Channel.latest.listener?.({
      data: { type: "copy-result", requestId: message.requestId, ok: true },
    });
    await copied;
  });
  it("rejects pending copy promptly when the viewer closes", async () => {
    setup();
    await openPdfViewer(snapshot, () => {}, { windowId: 3, tabId: 5 });
    const copied = copyPdfViewerText("Approved");
    rejectPdfViewerCopy();
    expect(Channel.latest.postMessage).toHaveBeenLastCalledWith({
      type: "copy-rejected",
    });
    closePdfViewer();
    await expect(copied).rejects.toThrow("closed");
  });
  it("closes the channel and stops broadcasting when the viewer window is removed", async () => {
    const { remove, addRemoved, removeRemoved, fireRemoved } = setup();
    await openPdfViewer(snapshot, () => {}, { windowId: 3, tabId: 5 });
    expect(addRemoved).toHaveBeenCalledOnce();
    const pending = copyPdfViewerText("Approved");

    // An unrelated window closing leaves the viewer open
    fireRemoved(99);
    expect(Channel.latest.close).not.toHaveBeenCalled();

    // Removing the viewer window closes the channel without calling windows.remove again
    fireRemoved(42);
    expect(Channel.latest.close).toHaveBeenCalledOnce();
    expect(remove).not.toHaveBeenCalled();
    expect(removeRemoved).toHaveBeenCalledWith(addRemoved.mock.calls[0][0]);
    await expect(pending).rejects.toThrow("closed");

    // Further snapshot updates do not post to the closed channel
    Channel.latest.postMessage.mockClear();
    updatePdfViewer({ ...snapshot, status: "After close" });
    expect(Channel.latest.postMessage).not.toHaveBeenCalled();
  });
});

it("drops stale selection, undo and release commands even with the same filename", async () => {
  setup();
  const callback = vi.fn();
  await openPdfViewer({ ...snapshot, reviewId: "new", revision: 3 }, callback, {
    windowId: 3,
    tabId: 5,
  });
  for (const command of [
    { type: "manual", pageIndex: 0, start: 0, end: 3 },
    { type: "undo-mask" },
    { type: "insert" },
    { type: "copy" },
  ]) {
    for (const [reviewId, revision] of [
      ["old", 3],
      ["new", 2],
    ]) {
      Channel.latest.listener?.({
        data: { type: "command", reviewId, revision, command },
      });
    }
  }
  expect(callback).not.toHaveBeenCalled();
  Channel.latest.listener?.({
    data: {
      type: "command",
      reviewId: "new",
      revision: 3,
      command: { type: "manual", pageIndex: 0, start: 0, end: 3 },
    },
  });
  expect(callback).toHaveBeenCalledOnce();
});
