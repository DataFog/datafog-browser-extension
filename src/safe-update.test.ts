// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { applyPendingUpdate, guardUpdates } from "./safe-update";

const sendMessage = vi.fn<() => Promise<unknown>>();
const reload = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  window.history.replaceState({}, "", "/panel.html");
  sendMessage.mockReset().mockResolvedValue(true);
  reload.mockReset();
  vi.stubGlobal("chrome", {
    runtime: { reload, sendMessage, getManifest: () => ({ version: "1.3.0" }) },
    extension: { getViews: () => [window] },
    storage: { local: { get: async () => ({ pendingUpdate: "1.4.0" }) } },
  });
  guardUpdates(() => true);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("checks live view state after waiting for other tabs", async () => {
  const request = applyPendingUpdate();
  guardUpdates(() => false);
  expect(await request).toBe(false);
  expect(reload).not.toHaveBeenCalled();
  guardUpdates(() => true);
  expect(await applyPendingUpdate()).toBe(true);
  expect(reload).toHaveBeenCalledOnce();
});

test("a timed-out reply cannot restart an extension later", async () => {
  let finish!: (result: boolean) => void;
  sendMessage.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const request = applyPendingUpdate();
  await vi.advanceTimersByTimeAsync(2001);
  expect(await request).toBe(false);
  finish(true);
  await vi.runAllTimersAsync();
  expect(reload).not.toHaveBeenCalled();
});

test("missing or unverified status never triggers a restart", async () => {
  sendMessage
    .mockResolvedValueOnce({ error: "not_allowed" })
    .mockRejectedValueOnce(new Error());
  expect(await applyPendingUpdate()).toBe(false);
  expect(await applyPendingUpdate()).toBe(false);
  chrome.storage.local.get = vi.fn(async () => ({}));
  expect(await applyPendingUpdate()).toBe(false);
  expect(reload).not.toHaveBeenCalled();
});
