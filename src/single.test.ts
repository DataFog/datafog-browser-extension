// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";

type Single = typeof import("./single");

async function load(): Promise<Single> {
  vi.resetModules();
  return import("./single");
}

afterEach(() => {
  vi.stubGlobal("chrome", { runtime: {} });
  document.dispatchEvent(new Event("datafog-content-hello"));
  vi.unstubAllGlobals();
});

test("one live copy per page: a duplicate stops, an orphan hands over", async () => {
  vi.stubGlobal("chrome", { runtime: { id: "datafog" } });
  const first = await load();
  expect(first.claimPage()).toBe(true);

  // A second live copy, such as an injection racing the page's own load
  const duplicate = await load();
  expect(duplicate.claimPage()).toBe(false);
  expect(first.isRetired()).toBe(false);

  // After an update the first copy is orphaned: its context is gone
  const undo = vi.fn();
  first.onRetire(undo);
  vi.stubGlobal("chrome", { runtime: {} });
  const fresh = await load();
  expect(fresh.claimPage()).toBe(true);
  expect(first.isRetired()).toBe(true);
  expect(undo).toHaveBeenCalledOnce();

  // Subsequent handoffs do not wake the retired copy or re-run its callbacks
  const late = vi.fn();
  first.onRetire(late);
  expect(late).toHaveBeenCalledOnce();
  document.dispatchEvent(new Event("datafog-content-hello"));
  expect(undo).toHaveBeenCalledOnce();
  vi.unstubAllGlobals();
});

test("retiring aborts the HELLO listener on document", async () => {
  const signals: AbortSignal[] = [];
  const add = document.addEventListener.bind(document);
  const spy = vi
    .spyOn(document, "addEventListener")
    .mockImplementation((type, listener, options) => {
      if (
        type === "datafog-content-hello" &&
        typeof options === "object" &&
        options?.signal
      )
        signals.push(options.signal);
      add(type, listener, options);
    });
  try {
    vi.stubGlobal("chrome", { runtime: { id: "datafog" } });
    const first = await load();
    expect(first.claimPage()).toBe(true);
    expect(signals).toHaveLength(1);
    expect(signals[0].aborted).toBe(false);

    vi.stubGlobal("chrome", { runtime: {} });
    const fresh = await load();
    expect(fresh.claimPage()).toBe(true);
    expect(signals[0].aborted).toBe(true);
  } finally {
    spy.mockRestore();
    vi.unstubAllGlobals();
  }
});
