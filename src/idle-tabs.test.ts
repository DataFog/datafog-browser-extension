import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { IDLE_TAB_MS, IdleTabs } from "./idle-tabs";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

test("each tab expires on its own, a minute after its last check", () => {
  const expired = vi.fn();
  const idle = new IdleTabs(expired);
  idle.start(1);
  idle.start(2);
  vi.advanceTimersByTime(IDLE_TAB_MS - 1);
  idle.start(1);
  vi.advanceTimersByTime(1);
  expect(expired.mock.calls).toEqual([[2]]);

  vi.advanceTimersByTime(IDLE_TAB_MS - 1);
  expect(expired.mock.calls).toEqual([[2], [1]]);
  vi.advanceTimersByTime(IDLE_TAB_MS * 2);
  expect(expired).toHaveBeenCalledTimes(2);
});

test("a stopped tab doesn't expire", () => {
  const expired = vi.fn();
  const idle = new IdleTabs(expired);
  idle.start(1);
  idle.stop(1);
  vi.advanceTimersByTime(IDLE_TAB_MS);
  expect(expired).not.toHaveBeenCalled();
});
