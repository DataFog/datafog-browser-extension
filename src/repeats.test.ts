import type { Finding } from "@datafog/wasm";
import { expect, test } from "vitest";
import { repeatsOf } from "./repeats";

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

test("finds a value again as a whole word, in any case", () => {
  const text = "Kenneth Miller. Miller's and MILLER, Millers, xMiller.";
  const repeats = repeatsOf(text, [found(text, "Miller")], []);
  expect(repeats.map((item) => [item.matchedText, item.entityType])).toEqual([
    ["Miller", "PERSON"],
    ["MILLER", "PERSON"],
  ]);
  expect(repeats[0].utf16Range).toEqual({ start: 16, end: 22 });
});

test("allows other spacing between a value's words", () => {
  const text = "New York, new\nyork, and New  York.";
  const repeats = repeatsOf(text, [found(text, "New York", "ADDRESS")], []);
  expect(repeats.map((item) => item.matchedText)).toEqual([
    "new\nyork",
    "New  York",
  ]);
});

test("skips places already found and keeps every range in step", () => {
  const text = "😀 Zoë met Zoë and Zoë.";
  const taken = { start: text.lastIndexOf("Zoë"), end: text.length - 1 };
  const [repeat, ...rest] = repeatsOf(text, [found(text, "Zoë")], [taken]);
  expect(rest).toEqual([]);
  expect(repeat.matchedText).toBe("Zoë");
  expect(repeat.utf16Range).toEqual({ start: 11, end: 14 });
  expect(repeat.codepointRange).toEqual({ start: 10, end: 13 });
  expect(repeat.byteRange).toEqual({ start: 14, end: 18 });
});

test("doesn't repeat a value that's only a number", () => {
  const text = "Unit 48, paid $48.35 on May 48.";
  expect(repeatsOf(text, [found(text, "48", "ADDRESS")], [])).toEqual([]);
});
