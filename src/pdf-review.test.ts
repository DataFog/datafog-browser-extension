import { expect, test } from "vitest";
import {
  applyPdfEdits,
  owned,
  pdfChunks,
  pdfPieces,
  setAsideOverlaps,
  splitChunk,
} from "./pdf-review";

test("overlapping chunks own each exact original span once without dropping source text", () => {
  const text =
    "A".repeat(7995) + "Zoë Smith\n12 Maple Street\nUnit 4" + "B".repeat(8500);
  const chunks = pdfChunks(text);
  expect(chunks.every((chunk) => chunk.text.length <= 9024)).toBe(true);
  const start = 7995;
  const end = start + "Zoë Smith\n12 Maple Street\nUnit 4".length;
  const matches = chunks
    .filter(
      (chunk) => chunk.start <= start && chunk.start + chunk.text.length >= end,
    )
    .map((chunk) => ({
      chunk,
      finding: {
        start: start - chunk.start,
        end: end - chunk.start,
        entityType: "ADDRESS",
        original: text.slice(start, end),
        action: "redact" as const,
      },
    }));
  expect(matches).toHaveLength(2);
  expect(
    matches.filter(({ chunk, finding }) => owned(chunk, finding)),
  ).toHaveLength(1);
  expect(applyPdfEdits(text, [{ start, end, replacement: "[ADDRESS]" }])).toBe(
    "A".repeat(7995) + "[ADDRESS]" + "B".repeat(8500),
  );
});

test("conflicting spans fail instead of partially exposing or corrupting approved output", () => {
  expect(() =>
    applyPdfEdits("123 Main St", [
      { start: 0, end: 8, replacement: "x" },
      { start: 4, end: 11, replacement: "y" },
    ]),
  ).toThrow("pdf_overlapping_findings");
});

const span = (start: number, end: number) => ({ start, end });

test("keeps the earlier of two overlapping findings and sets the other aside", () => {
  const { kept, setAside } = setAsideOverlaps([
    span(20, 30),
    span(0, 10),
    span(5, 15),
  ]);

  expect(kept).toEqual([span(0, 10), span(20, 30)]);
  expect(setAside).toEqual([span(5, 15)]);
});

test("keeps the longer of two findings that start together", () => {
  expect(setAsideOverlaps([span(0, 4), span(0, 9)])).toEqual({
    kept: [span(0, 9)],
    setAside: [span(0, 4)],
  });
});

test("splits a checked page into pieces no finding crosses", () => {
  const pieces = pdfPieces(20_000, [span(7990, 8010)], []);

  expect(pieces).toEqual([
    { start: 0, end: 7990, checked: true },
    { start: 7990, end: 15_990, checked: true },
    { start: 15_990, end: 20_000, checked: true },
  ]);
});

test("keeps unchecked text in pieces of its own", () => {
  expect(pdfPieces(30, [], [span(10, 20)])).toEqual([
    { start: 0, end: 10, checked: true },
    { start: 10, end: 20, checked: false },
    { start: 20, end: 30, checked: true },
  ]);
});

test("joins unchecked ranges that meet", () => {
  expect(pdfPieces(30, [], [span(10, 20), span(20, 25)])).toEqual([
    { start: 0, end: 10, checked: true },
    { start: 10, end: 25, checked: false },
    { start: 25, end: 30, checked: true },
  ]);
});

test("a finding running into unchecked text stays whole in the checked piece", () => {
  expect(pdfPieces(30, [span(8, 12)], [span(10, 20)])).toEqual([
    { start: 0, end: 12, checked: true },
    { start: 12, end: 20, checked: false },
    { start: 20, end: 30, checked: true },
  ]);
});

test("a whole unchecked page is one unchecked piece", () => {
  expect(pdfPieces(30, [], [span(0, 30)])).toEqual([
    { start: 0, end: 30, checked: false },
  ]);
});

test("pieces cover the page in order with no gaps", () => {
  const pieces = pdfPieces(
    25_000,
    [span(100, 120), span(9000, 9050)],
    [span(8000, 9010), span(16_000, 17_000)],
  );

  expect(pieces[0].start).toBe(0);
  expect(pieces.at(-1)?.end).toBe(25_000);
  for (const [i, piece] of pieces.entries()) {
    expect(piece.end).toBeGreaterThan(piece.start);
    if (i) expect(piece.start).toBe(pieces[i - 1].end);
  }
});

test("splits a failed part at a space near its middle", () => {
  const text = `${"a".repeat(499)} ${"b".repeat(500)}`;
  const [chunk] = pdfChunks(text);

  const halves = splitChunk(text, chunk)!;

  expect(halves.map(({ coreStart, coreEnd }) => [coreStart, coreEnd])).toEqual([
    [0, 499],
    [499, 1000],
  ]);
});

test("the halves cover the part, each with less context from its sides", () => {
  const text = "word ".repeat(4000);
  const chunk = pdfChunks(text)[1];

  const [left, right] = splitChunk(text, chunk)!;

  expect(left.coreStart).toBe(chunk.coreStart);
  expect(left.coreEnd).toBe(right.coreStart);
  expect(right.coreEnd).toBe(chunk.coreEnd);
  for (const half of [left, right]) {
    expect(half.text).toBe(
      text.slice(half.start, half.start + half.text.length),
    );
    expect(half.coreStart - half.start).toBeLessThanOrEqual(512);
    expect(half.start + half.text.length - half.coreEnd).toBeLessThanOrEqual(
      512,
    );
  }
});

test("splits text with no spaces at its middle", () => {
  const text = "x".repeat(1000);

  const [left] = splitChunk(text, pdfChunks(text)[0])!;

  expect(left.coreEnd).toBe(500);
});

test("doesn't split a part that's already small", () => {
  const text = "x".repeat(199);

  expect(splitChunk(text, pdfChunks(text)[0])).toBeUndefined();
});
