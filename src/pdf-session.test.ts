/** Tests for checking PDF text in parts. */

import { expect, test, vi } from "vitest";

import type { PdfDraft } from "./messages";
import { pdfChunks } from "./pdf-review";
import {
  MAX_SPLITS,
  checkPart,
  type ChunkScan,
  type PageEntry,
} from "./pdf-session";

const DRAFT: PdfDraft = {
  tabId: 7,
  url: "https://chatgpt.com/c/test",
  text: "",
  revision: 1,
  documentId: "document",
};
const WARNED: Partial<ChunkScan> = {
  blockSends: true,
  modelUnavailable: true,
  reversibleManual: true,
  maskOnly: true,
};

/**
 * Check a page whose first check fails, so it's split in two.
 *
 * @param halves What the scan reports for each half, in order.
 * @param isCurrent Whether the review is still active.
 * @returns The combined result, and how many times text was checked.
 */
async function checkSplit(
  halves: Partial<ChunkScan>[],
  isCurrent = () => true,
) {
  const text = "word ".repeat(400);
  const entry: PageEntry = {
    page: { pageNumber: 1, text, blocks: [], warnings: [] },
    chunks: pdfChunks(text),
    unchecked: [],
    setAside: [],
  };
  let checks = 0;
  const ask = vi.fn().mockImplementation(async (request: { text: string }) => {
    const clean = { findings: [], policyVersion: "p1", blockSends: false };
    if (!request.text) return clean;
    if (!checks++) throw new Error("model_failed");
    return { ...clean, ...halves[checks - 2] };
  });
  const result = await checkPart(
    entry,
    entry.chunks[0],
    DRAFT,
    { left: MAX_SPLITS },
    ask,
    isCurrent,
  );
  return { result, checks };
}

test("a split part keeps a warning from either half, and the latest settings", async () => {
  const first = await checkSplit([WARNED, {}]);
  expect(first.result.chunks).toHaveLength(2);
  expect(first.result).toMatchObject({
    holdUnchecked: false,
    modelDown: true,
    reversibleManual: false,
    maskOnly: true,
  });
  const second = await checkSplit([{}, WARNED]);
  expect(second.result).toMatchObject({
    holdUnchecked: true,
    modelDown: true,
    reversibleManual: true,
    maskOnly: true,
  });
});

test("a cancelled review isn't split after a failed check", async () => {
  const { result, checks } = await checkSplit([], () => false);
  expect(result.chunks).toEqual([]);
  expect(checks).toBe(1);
});
