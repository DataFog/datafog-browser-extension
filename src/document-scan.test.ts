import { expect, test, vi } from "vitest";
import type { Finding } from "@datafog/wasm";
import {
  documentParts,
  documentScanner,
  projectDocumentFinding,
} from "./document-scan";
vi.mock("./detect", () => ({ scanRules: async () => [] }));
const finding = (text: string, value: string, type = "ADDRESS"): Finding => ({
  entityType: type,
  matchedText: value,
  utf16Range: {
    start: text.indexOf(value),
    end: text.indexOf(value) + value.length,
  },
  byteRange: { start: 0, end: 0 },
  codepointRange: { start: 0, end: 0 },
  detectorName: "test",
});
const page =
  "CONTACT                  BALANCE\nZoë García               Previous $7,182.42\n73 Oak Road              Payment -$7,182.42\nBoston, MA 02110         Total $3,212.20\n\n\nEnd of document.";

test("isolates independent columns while retaining the original for table context", () => {
  const parts = documentParts(page);
  expect(parts[0].text).toBe(page);
  expect(parts[1].text).toBe(
    "CONTACT\nZoë García\n73 Oak Road\nBoston, MA 02110",
  );
  expect(parts[2].text).toBe(
    "BALANCE\nPrevious $7,182.42\nPayment -$7,182.42\nTotal $3,212.20",
  );
  expect(parts[0].excluded).toHaveLength(1);
});

test("projects a multiline address into separate exact source ranges around the other column", () => {
  const part = documentParts(page)[1];
  const result = projectDocumentFinding(
    page,
    part,
    finding(part.text, "73 Oak Road\nBoston, MA 02110"),
  );
  expect(result.map((f) => f.matchedText)).toEqual([
    "73 Oak Road",
    "Boston, MA 02110",
  ]);
  for (const f of result) {
    expect(page.slice(f.utf16Range.start, f.utf16Range.end)).toBe(
      f.matchedText,
    );
    expect(
      new TextDecoder().decode(
        new TextEncoder()
          .encode(page)
          .slice(f.byteRange.start, f.byteRange.end),
      ),
    ).toBe(f.matchedText);
    expect(
      Array.from(page)
        .slice(f.codepointRange.start, f.codepointRange.end)
        .join(""),
    ).toBe(f.matchedText);
  }
});

test("retains numeric tables and isolated spaced headings in their full page context", () => {
  const text =
    "Report                 December\n\nDATE      VENDOR           AMOUNT\nDec 01    Studio Supply    $72.90\nDec 02    Garden Shop      $28.40\nDec 03    Office Supply    $19.42\n\nTotal                     $120.72";
  expect(documentParts(text)).toEqual([
    { text, spans: [{ start: 0, end: text.length, source: 0 }], excluded: [] },
  ]);
});

test("does not duplicate cell findings or use cross-column model findings in a separated region", async () => {
  const scanner = vi.fn(async (text: string) =>
    text === page
      ? [finding(text, "Previous $7,182.42")]
      : text.includes("73 Oak Road")
        ? [finding(text, "73 Oak Road")]
        : [],
  );
  const result = await documentScanner(scanner)(page, ["ADDRESS"]);
  expect(result.map((f) => f.matchedText)).toEqual(["73 Oak Road"]);
});

test("preserves Unicode and rejects malformed projected coordinates", () => {
  const text = "😀 A\u0301nne O’Neill\n73 Oak Road";
  const part = documentParts(text)[0];
  expect(
    projectDocumentFinding(
      text,
      part,
      finding(text, "A\u0301nne O’Neill", "PERSON"),
    )[0].byteRange,
  ).toEqual({ start: 5, end: 21 });
  expect(() =>
    projectDocumentFinding(text, part, {
      ...finding(text, "73 Oak Road"),
      matchedText: "wrong",
    }),
  ).toThrow("document_invalid_span");
});

test("every non-whitespace source character has an unchanged mapped view", () => {
  for (const text of [
    page,
    "Name\t\tBalance\nAnne Lee\t\t$12.00\n8 Elm Road\t\t$48.00\nYork\t\t$60.00",
    "line\r\n\r\nother",
  ]) {
    const parts = documentParts(text);
    const covered = new Set<number>();
    for (const part of parts)
      for (const span of part.spans) {
        expect(part.text.slice(span.start, span.end)).toBe(
          text.slice(span.source, span.source + span.end - span.start),
        );
        for (let i = span.source; i < span.source + span.end - span.start; i++)
          if (!part.excluded?.some((r) => i >= r.start && i < r.end))
            covered.add(i);
      }
    for (let i = 0; i < text.length; i++)
      if (/\S/.test(text[i])) expect(covered.has(i), `source ${i}`).toBe(true);
  }
});
