/**
 * One bad item sets aside only itself, whatever made it fail.
 */

import { expect, test, vi } from "vitest";

import { isolateFailures } from "./isolate";

/**
 * An attempt that fails whenever it's given a bad item, or two items that
 * can't go together, as conflicting findings can't.
 *
 * @param bad Items that fail on their own.
 * @param clashes Pairs that fail only together.
 * @returns The attempt, recording each set it was given.
 */
function attemptFailingOn(
  bad: number[] = [],
  clashes: [number, number][] = [],
) {
  const calls: number[][] = [];
  const attempt = vi.fn(async (items: number[]) => {
    calls.push(items);
    if (items.some((item) => bad.includes(item)))
      throw new Error("review_failed");
    if (clashes.some(([a, b]) => items.includes(a) && items.includes(b)))
      throw new Error("review_conflict");
    return items.reduce((sum, item) => sum + item, 0);
  });
  return { attempt, calls };
}

const range = (count: number) => Array.from({ length: count }, (_, i) => i);

test("processes everything in one attempt when nothing fails", async () => {
  const { attempt } = attemptFailingOn();

  expect(await isolateFailures([1, 2, 3], attempt)).toEqual({
    result: 6,
    accepted: [1, 2, 3],
    failed: [],
  });
  expect(attempt).toHaveBeenCalledOnce();
});

test("sets aside only the item that fails", async () => {
  const { attempt } = attemptFailingOn([7]);

  const { result, accepted, failed } = await isolateFailures(
    range(10),
    attempt,
  );

  expect(failed).toEqual([7]);
  expect(accepted).toEqual([0, 1, 2, 3, 4, 5, 6, 8, 9]);
  expect(result).toBe(45 - 7);
});

test("sets aside several failing items, keeping their order", async () => {
  const { attempt } = attemptFailingOn([9, 2, 30]);

  const { accepted, failed } = await isolateFailures(range(40), attempt);

  expect(failed).toEqual([2, 9, 30]);
  expect(accepted).toHaveLength(37);
});

test("keeps the earlier of two items that only fail together", async () => {
  const { attempt } = attemptFailingOn([], [[3, 6]]);

  const { accepted, failed } = await isolateFailures(range(8), attempt);

  expect(failed).toEqual([6]);
  expect(accepted).toEqual([0, 1, 2, 3, 4, 5, 7]);
});

test("finds a clash even when halving puts the pair in different halves", async () => {
  const { attempt } = attemptFailingOn([], [[0, 7]]);

  const { failed } = await isolateFailures(range(8), attempt);

  expect(failed).toEqual([7]);
});

test("the result covers exactly the accepted items", async () => {
  const { attempt, calls } = attemptFailingOn([4], [[1, 5]]);

  const { result, accepted } = await isolateFailures(range(6), attempt);

  expect(accepted).toEqual([0, 1, 2, 3]);
  expect(result).toBe(0 + 1 + 2 + 3);
  // The result returned is from the last attempt that worked
  const worked = calls.filter(
    (items) => !items.includes(4) && !(items.includes(1) && items.includes(5)),
  );
  expect(worked.at(-1)).toEqual(accepted);
});

test("needs few attempts to find one bad item among many", async () => {
  const { attempt } = attemptFailingOn([123]);

  await isolateFailures(range(200), attempt);

  expect(attempt.mock.calls.length).toBeLessThanOrEqual(20);
});

test("sets aside every item when each one fails", async () => {
  const { attempt } = attemptFailingOn([0, 1, 2]);

  expect(await isolateFailures([0, 1, 2], attempt)).toEqual({
    result: 0,
    accepted: [],
    failed: [0, 1, 2],
  });
});

test("reports the failure when even no items fail, as no item is to blame", async () => {
  const attempt = vi.fn(async (_items: number[]) => {
    throw new Error("vault_unavailable");
  });

  await expect(isolateFailures([1, 2], attempt)).rejects.toThrow(
    "vault_unavailable",
  );
  expect(attempt).toHaveBeenCalledTimes(2);
});

test("sets aside what's left once out of attempts, never letting it through", async () => {
  const { attempt } = attemptFailingOn(range(50));

  const { accepted, failed } = await isolateFailures(range(50), attempt, {
    maxAttempts: 10,
  });

  expect(accepted).toEqual([]);
  expect(failed).toEqual(range(50));
  expect(attempt.mock.calls.length).toBeLessThanOrEqual(10);
});

test("releases each result a later attempt replaced, but not the last", async () => {
  const { attempt } = attemptFailingOn([5]);
  const discard = vi.fn();

  const { result } = await isolateFailures(range(8), attempt, { discard });

  expect(discard).toHaveBeenCalled();
  expect(discard).not.toHaveBeenCalledWith(result);
});

test("handles no items", async () => {
  const { attempt } = attemptFailingOn();

  expect(await isolateFailures([], attempt)).toEqual({
    result: 0,
    accepted: [],
    failed: [],
  });
});
