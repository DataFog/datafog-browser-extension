/** Tests for checking PDF text in parts. */

import { expect, test, vi } from "vitest";

import type { PdfDraft, PdfFinding } from "./messages";
import { pdfChunks } from "./pdf-review";
import {
  MAX_SPLITS,
  carryActions,
  carryMasks,
  checkPart,
  type ChunkScan,
  type Overlay,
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

/**
 * A checked page.
 *
 * @param text The page's text.
 * @param found Each value found, with its type and action.
 * @returns The page.
 */
function checkedPage(
  text: string,
  ...found: [string, string, PdfFinding["action"]][]
): PageEntry {
  const [chunk] = pdfChunks(text);
  chunk.findings = found.map(([original, entityType, action]) => {
    const start = text.indexOf(original);
    const end = start + original.length;
    return { start, end, original, entityType, action };
  });
  return {
    page: { pageNumber: 1, text, blocks: [], warnings: [] },
    chunks: [chunk],
    unchecked: [],
    setAside: [],
  };
}

test("a new scan keeps choices, except Keep for a value a new rule flags", () => {
  const text = "Ann Bob Cat Dan Eve";
  const from = checkedPage(
    text,
    ["Ann", "PERSON", "redact"],
    ["Bob", "PERSON", "keep"],
    ["Cat", "PERSON", "keep"],
    ["Dan", "PERSON", "redact"],
  );
  const to = checkedPage(
    text,
    ["Ann", "PERSON", "replace"],
    ["Bob", "PERSON", "replace"],
    ["Cat", "DENYLIST", "replace"],
    ["Dan", "DENYLIST", "replace"],
    ["Eve", "DENYLIST", "replace"],
  );

  carryActions([from], [to]);

  expect(to.chunks[0].findings.map((finding) => finding.action)).toEqual([
    "redact",
    "keep",
    "replace",
    "redact",
    "replace",
  ]);
});

/**
 * Text the user added on the first page.
 *
 * @param text The page's text.
 * @param original The added text.
 * @param action What to do with it.
 * @returns The mask.
 */
function added(
  text: string,
  original: string,
  action: Overlay["action"] = "redact",
): Overlay {
  const start = text.indexOf(original);
  return {
    id: original,
    pageIndex: 0,
    start,
    end: start + original.length,
    original,
    action,
    selection: true,
  };
}

test("added text grows over a new value it partly overlaps, and joins its neighbors", () => {
  const text = "Visit Project Atlas Labs today with Ann and Bob";
  const page = checkedPage(
    text,
    ["Project Atlas Labs", "DENYLIST", "replace"],
    ["Bob", "PERSON", "replace"],
  );
  const masks = [
    added(text, "Visit Project"),
    added(text, "Labs today"),
    added(text, "Ann"),
    added(text, "Bob", "keep"),
  ];

  const carried = carryMasks([page], masks, false);

  // Bob was added and then kept, so the new match for it isn't hidden
  expect(carried.map((mask) => mask.original)).toEqual([
    "Visit Project Atlas Labs today",
    "Ann",
  ]);
  expect(masks[0].original).toBe("Visit Project");
});

test("added text falls back to Redact without Mask, and must have been checked", () => {
  const text = "Meet Ann";
  const page = checkedPage(text);
  const mask = added(text, "Ann", "replace");
  expect(carryMasks([page], [mask], true)[0].action).toBe("replace");
  expect(carryMasks([page], [mask], false)[0].action).toBe("redact");
  page.unchecked.push({ start: 0, end: text.length });
  expect(() => carryMasks([page], [mask], true)).toThrow(/couldn't be checked/);
});
