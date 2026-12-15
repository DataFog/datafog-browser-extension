import { test, expect } from "vitest";
import { validateRange, validateManual } from "./pdf-manual";
import { pdfPieces } from "./pdf-review";

test("exact Unicode, wrapped lines and complete automatic coverage", () => {
  const text = "🙂 Jose\u0301\nRua Nova";
  const range = { start: 0, end: text.length };
  const partial = [
    { start: 3, end: 8 },
    { start: 9, end: 12 },
  ];
  validateRange(text, range, partial, []);
  for (const start of [1, 7])
    expect(() => validateRange(text, { ...range, start }, [], [])).toThrow(
      /characters/,
    );
  expect(() =>
    validateRange(text, { ...range, start: 4 }, partial, []),
  ).toThrow(/whole/);
  expect(() => validateRange(text, range, [], partial)).toThrow(/overlapping/);
  expect(
    pdfPieces(16000, [{ start: 7990, end: 8010 }], []).filter(
      (p) => p.start <= 7990 && p.end >= 8010,
    ),
  ).toHaveLength(1);
});
test("unsafe regions cannot be masked", () => {
  for (const text of [
    "left    $16.22",
    "left\tright",
    "x".repeat(4001),
    " ",
    "a\nb     amount",
  ]) {
    expect(() =>
      validateRange(text, { start: 0, end: text.length }, [], []),
    ).toThrow();
  }
});
test("piece validation rejects forged records while adjacent edits stay separate", () => {
  const a = { id: "p0:0/a", start: 0, end: 2, original: "16" };
  const b = { ...a, id: "p0:0/b", start: 2, end: 4 };
  const chunk = { text: "1616", policyVersion: "p", findings: [], id: "p0:0" };
  validateManual([{ ...chunk, manual: [a, b] }]);
  for (const manual of [
    [a, a],
    [b, a],
    [{ ...a, original: "17" }],
    [{ ...a, id: "p1:0/a" }],
    [Object.assign({}, a, { action: "invalid" }) as typeof a],
    [{ ...a, start: 0.1 }],
    [a, { ...b, start: 1, end: 3 }],
  ]) {
    expect(() => validateManual([{ ...chunk, manual }])).toThrow();
  }
});
