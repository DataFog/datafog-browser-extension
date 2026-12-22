/** Layout views for detection only. The canonical extracted text never changes. */
import type { Finding } from "@datafog/wasm";
import { scanRules, type Scanner } from "./detect";

export interface DocumentPart {
  text: string;
  excluded?: { start: number; end: number }[];
  spans: { start: number; end: number; source: number }[];
}

/** Split blank-line sections and aligned whitespace columns, keeping every cell.
 * LiteParse encodes gutters with repeated spaces. A small alignment tolerance
 * accommodates proportional text and right-aligned values. Ordinary prose stays
 * together; this is deliberately used only for document reviews.
 */
export function documentParts(text: string): DocumentPart[] {
  const excluded: { start: number; end: number }[] = [];
  const parts: DocumentPart[] = [
    { text, spans: [{ start: 0, end: text.length, source: 0 }], excluded },
  ];
  for (const section of text.matchAll(
    /[^\r\n]+(?:(?:\r?\n){1,2}(?![ \t]*\r?\n)[^\r\n]+)*/g,
  )) {
    const lanes: {
      column: number;
      row: number;
      cells: { text: string; source: number; row: number }[];
    }[] = [];
    let row = 0;
    let multiRows = 0;
    let numericRows = 0;
    for (const line of section[0].matchAll(/[^\r\n]+/g)) {
      const cells = [
        ...line[0].matchAll(/\S(?:[^\t\r\n]*?\S)?(?=[ \t]{2,}|\t|$)/g),
      ];
      if (cells.length > 1) multiRows++;
      if (cells.length >= 3 && /\p{N}/u.test(cells[0][0])) numericRows++;
      for (const cell of cells) {
        const column = cell.index;
        const lane = lanes
          .filter((l) => l.row !== row && Math.abs(l.column - column) <= 4)
          .toSorted(
            (a, b) => Math.abs(a.column - column) - Math.abs(b.column - column),
          )[0];
        const value = {
          text: cell[0],
          source: section.index + line.index + column,
          row,
        };
        if (lane) {
          lane.cells.push(value);
          lane.row = row;
        } else lanes.push({ column, row, cells: [value] });
      }
      row++;
    }
    // Repeated numeric records are tables: the row provides the entity's
    // context. Pulling out a merchant column can turn businesses into people.
    // One-off spacing (headings, totals, footers) is not evidence of columns.
    if (
      lanes.length <= 1 ||
      multiRows < 3 ||
      (numericRows >= 3 && numericRows >= row / 2)
    ) {
      continue;
    }
    excluded.push({
      start: section.index,
      end: section.index + section[0].length,
    });
    lanes.sort((a, b) => a.column - b.column);
    for (let i = lanes.length - 1; i > 0; i--) {
      const lane = lanes[i];
      // Amount columns belong with their labels, keeping financial context.
      if (
        lane.cells.filter((c) => /^[\s\p{Sc}\p{N}.,()+/%-]+$/u.test(c.text))
          .length >
        lane.cells.length * 0.6
      ) {
        lanes[i - 1].cells.push(...lane.cells);
        lanes.splice(i, 1);
      }
    }
    for (const lane of lanes) {
      const part: DocumentPart = { text: "", spans: [] };
      let previousRow = -1;
      for (const cell of lane.cells.toSorted((a, b) => a.source - b.source)) {
        if (part.text) part.text += cell.row === previousRow ? " " : "\n";
        previousRow = cell.row;
        const start = part.text.length;
        part.text += cell.text;
        part.spans.push({ start, end: part.text.length, source: cell.source });
      }
      parts.push(part);
    }
  }
  return parts;
}

/** Project a finding into exact source slices; never bridge another column. */
export function projectDocumentFinding(
  text: string,
  part: DocumentPart,
  finding: Finding,
): Finding[] {
  const { start, end } = finding.utf16Range;
  if (
    !Number.isInteger(start) ||
    !Number.isInteger(end) ||
    start < 0 ||
    end > part.text.length ||
    end <= start ||
    part.text.slice(start, end) !== finding.matchedText
  )
    throw new Error("document_invalid_span");
  const ranges: { start: number; end: number }[] = [];
  for (const span of part.spans) {
    const left = Math.max(start, span.start),
      right = Math.min(end, span.end);
    if (left >= right) continue;
    const range = {
      start: span.source + left - span.start,
      end: span.source + right - span.start,
    };
    const previous = ranges.at(-1);
    if (previous && /^\s*$/.test(text.slice(previous.end, range.start)))
      previous.end = range.end;
    else ranges.push(range);
  }
  return ranges.map((range) => sourceFinding(text, finding, range));
}

/**
 * A finding moved to another range of the text, with every range in step.
 *
 * @param text The text.
 * @param finding The finding.
 * @param range Its new UTF-16 range.
 * @returns The finding at that range.
 */
export function sourceFinding(
  text: string,
  finding: Finding,
  range: Finding["utf16Range"],
): Finding {
  const encoder = new TextEncoder();
  return {
    ...finding,
    matchedText: text.slice(range.start, range.end),
    utf16Range: range,
    byteRange: {
      start: encoder.encode(text.slice(0, range.start)).length,
      end: encoder.encode(text.slice(0, range.end)).length,
    },
    codepointRange: {
      start: Array.from(text.slice(0, range.start)).length,
      end: Array.from(text.slice(0, range.end)).length,
    },
  };
}

// A model can find the street and state/ZIP but miss the intervening city.
// Require two address findings on aligned, consecutive source lines. Checking
// the original page prevents a reconstructed column from bridging other rows.
function includeCities(text: string, findings: Finding[]): Finding[] {
  const streets = new Set(
    findings
      .filter(
        (f) =>
          f.entityType === "ADDRESS" &&
          /^\d+[a-zA-Z]? \p{L}[^\r\n\t]*$/u.test(f.matchedText),
      )
      .map((f) => f.utf16Range.start),
  );
  if (!streets.size) return findings;
  const expanded = new Set<number>();
  return findings.flatMap((f) => {
    if (
      f.entityType !== "ADDRESS" ||
      !/^(?:[A-Z]{2} )?\d{5}(?:-\d{4})?$/.test(f.matchedText)
    )
      return f;
    const { start, end } = f.utf16Range;
    if (!/^(?:$|\r?\n|\t| {2})/.test(text.slice(end))) return f;
    const line = text.lastIndexOf("\n", start) + 1;
    if (!line) return f;
    const previous = text.lastIndexOf("\n", line - 2) + 1;
    const city =
      /^( *)\p{Lu}[\p{L}\p{M}.'’-]*(?: \p{Lu}[\p{L}\p{M}.'’-]*){0,4}, [A-Z]{2} \d{5}(?:-\d{4})?$/u.exec(
        text.slice(line, end),
      );
    if (
      !city ||
      !text.startsWith(city[1], previous) ||
      !streets.has(previous + city[1].length)
    )
      return f;
    const cityStart = line + city[1].length;
    if (expanded.has(cityStart)) return [];
    // Avoid replacing another detector's decision or adding a second mask
    // when a different view of the page already found this address.
    const overlaps = findings.filter(
      ({ utf16Range }) =>
        utf16Range.start < start && utf16Range.end > cityStart,
    );
    if (
      overlaps.some(
        (other) =>
          other.entityType === "ADDRESS" && other.utf16Range.end === end,
      )
    )
      return [];
    if (overlaps.length) return f;
    expanded.add(cityStart);
    return sourceFinding(text, f, { start: cityStart, end });
  });
}

export function documentScanner(scanner: Scanner): Scanner {
  return async (text, entities, deny = []) => {
    const parts = documentParts(text);
    if (parts.length === 1 && parts[0].text === text)
      return includeCities(text, await scanner(text, entities, deny));
    // Keep Core's cross-line rules and deny-list phrases on the original too.
    const findings = await scanRules(text, entities, deny);
    for (const part of parts)
      for (const finding of await scanner(part.text, entities, deny)) {
        if (
          part.excluded?.some(
            (range) =>
              finding.utf16Range.start < range.end &&
              finding.utf16Range.end > range.start,
          )
        )
          continue;
        findings.push(...projectDocumentFinding(text, part, finding));
      }
    const seen = new Set<string>();
    const unique = findings.filter((f) => {
      const key = `${f.entityType}:${f.utf16Range.start}:${f.utf16Range.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    return includeCities(text, unique);
  };
}
