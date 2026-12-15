import { expect, test, vi } from "vitest";
import { recognitionWriter } from "./recognition";

test("released and partially upgraded adapters never silently write recall mappings on opt in", () => {
  const released = {
    prepare: vi.fn(),
    prepareBatch: vi.fn(),
    prepareReview: vi.fn(),
  };
  expect(recognitionWriter(released, false, false)).toBe(released);
  expect(() => recognitionWriter(released, true, true)).toThrow();
  const candidate = {
    ...released,
    prepareRestoreOnly: vi.fn(),
    prepareRestoreOnlyBatch: vi.fn(),
    prepareRestoreOnlyReview: vi.fn(),
  };
  expect(() => recognitionWriter(candidate, true, false)).toThrow();
  const writer = recognitionWriter(candidate, true, true);
  const op = new Uint8Array(16);
  writer.prepare("test", [], op);
  writer.prepareBatch([], op);
  writer.prepareReview([], op);
  for (const fn of Object.values(released)) expect(fn).not.toHaveBeenCalled();
  expect(candidate.prepareRestoreOnly).toHaveBeenCalledOnce();
  expect(candidate.prepareRestoreOnlyBatch).toHaveBeenCalledOnce();
  expect(candidate.prepareRestoreOnlyReview).toHaveBeenCalledOnce();
});
