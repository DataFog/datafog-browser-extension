import type { Finding } from "@datafog/wasm";
import { beforeEach, expect, test, vi } from "vitest";

import { MaskedEdits, maskedPieces } from "./masked-edit";
import type { DraftScanner } from "./model";

vi.mock("./detect", () => ({
  scanRules: vi.fn(async () => []),
}));

/**
 * A finding for the first place a value is written.
 *
 * @param text The text.
 * @param value The value.
 * @param entityType Its type.
 * @returns The finding.
 */
function found(text: string, value: string, entityType = "PERSON"): Finding {
  const start = text.indexOf(value);
  const range = { start, end: start + value.length };
  return {
    entityType,
    matchedText: value,
    detectorName: "test",
    utf16Range: range,
    byteRange: range,
    codepointRange: range,
  };
}

const before = "Ann Lee met Bob Kim at ann@example.com.";
const scanner = vi.fn<DraftScanner>();
let edits: MaskedEdits;

beforeEach(() => {
  scanner.mockReset();
  scanner.mockImplementation(async (text) =>
    text === before
      ? [
          found(text, "Ann Lee"),
          found(text, "Bob Kim"),
          found(text, "ann@example.com", "EMAIL"),
        ]
      : [],
  );
  edits = new MaskedEdits(scanner, () => true);
});

test("accepts only values swapped for placeholders", () => {
  const masked = "[[PERSON_AB12CD]] met Bob Kim at [EMAIL].";
  expect(maskedPieces(before, masked)).toEqual([
    { from: 0, to: 0, length: 0 },
    { from: 7, to: 17, length: 16 },
    { from: 38, to: 40, length: 1 },
  ]);
  expect(maskedPieces(before, before)).not.toBeNull();
  // New words, or a placeholder that replaced nothing
  expect(
    maskedPieces(before, "[[PERSON_AB12CD]] met Bob Kim at home."),
  ).toBeNull();
  expect(maskedPieces(before, "Ann Lee met Bob Kim at [EMAIL]. Hi")).toBeNull();
  expect(
    maskedPieces(before, "Ann Lee [EMAIL]met Bob Kim at ann@example.com."),
  ).toBeNull();
  expect(
    maskedPieces(before, "Ann Lee met Bob Kim at ann@example.com. Eve"),
  ).toBeNull();
});

test("reuses the model's findings after masking, without running it", async () => {
  await edits.scan(before, ["PERSON", "EMAIL"]);
  const masked = "[[PERSON_AB12CD]] met Bob Kim at [EMAIL].";
  const result = await edits.scan(masked, ["PERSON", "EMAIL"]);
  expect(scanner).toHaveBeenCalledOnce();
  // The rules run again; only the model's findings carry over
  expect(result.map((item) => [item.matchedText, item.utf16Range])).toEqual([
    ["Bob Kim", { start: 22, end: 29 }],
  ]);
  // And again after the next mask
  await edits.scan("[[PERSON_AB12CD]] met [[PERSON_EF34GH]] at [EMAIL].", [
    "PERSON",
    "EMAIL",
  ]);
  expect(scanner).toHaveBeenCalledOnce();
});

test("runs the model for edits, other types, another tab and a down model", async () => {
  const masked = "[[PERSON_AB12CD]] met Bob Kim at [EMAIL].";
  await edits.scan(before, ["PERSON"]);
  await edits.scan("Ann Lee met Bob Kim.", ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(2);

  await edits.scan(before, ["PERSON"]);
  await edits.scan(masked, ["PERSON", "EMAIL"]);
  expect(scanner).toHaveBeenCalledTimes(4);

  edits.tab = 1;
  await edits.scan(before, ["PERSON"]);
  edits.tab = 2;
  await edits.scan(masked, ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(6);
  expect(scanner.mock.calls.slice(-2).map((call) => call[3])).toEqual([1, 2]);

  const down = new MaskedEdits(scanner, () => false);
  await down.scan(before, ["PERSON"]);
  await down.scan(masked, ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(8);
});

test("forgets the draft for its own tab, or for any", async () => {
  const masked = "[[PERSON_AB12CD]] met Bob Kim at [EMAIL].";
  edits.tab = 1;
  await edits.scan(before, ["PERSON"]);
  // Another tab's draft going away leaves this one
  edits.forget(2);
  await edits.scan(masked, ["PERSON"]);
  expect(scanner).toHaveBeenCalledOnce();

  edits.forget(1);
  await edits.scan(masked, ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(2);

  edits.forget();
  await edits.scan(masked, ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(3);
});
