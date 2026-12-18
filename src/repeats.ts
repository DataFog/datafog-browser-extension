/** Other places a found value is written, as the vault recalls it once saved. */
import type { Finding } from "@datafog/wasm";

import { sourceFinding } from "./document-scan";

interface Range {
  start: number;
  end: number;
}

/**
 * A pattern for a value as the vault recalls it: ignoring case and the
 * amount of space between words, and only as a whole word.
 *
 * @param value The value.
 * @returns The pattern.
 */
function recallPattern(value: string): RegExp {
  const words = value
    .trim()
    .split(/\s+/)
    .map((word) => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  return new RegExp(
    `(?<![\\p{L}\\p{N}])${words.join("\\s+")}(?![\\p{L}\\p{N}])`,
    "giu",
  );
}

/**
 * Find each value again wherever else the text holds it.
 *
 * @param text The text.
 * @param findings The values found.
 * @param taken Ranges already found or hidden, which a repeat can't overlap.
 * @returns A finding for each other place, of its value's type.
 */
export function repeatsOf(
  text: string,
  findings: readonly Finding[],
  taken: readonly Range[],
): Finding[] {
  const claimed: Range[] = [
    ...taken,
    ...findings.map((finding) => finding.utf16Range),
  ];
  const repeats: Finding[] = [];
  for (const finding of findings) {
    // A bare number, such as a house number, also turns up in amounts and dates
    if (!/\p{L}/u.test(finding.matchedText)) continue;
    for (const match of text.matchAll(recallPattern(finding.matchedText))) {
      const start = match.index;
      const end = start + match[0].length;
      if (claimed.some((range) => start < range.end && end > range.start))
        continue;
      claimed.push({ start, end });
      repeats.push(sourceFinding(text, finding, { start, end }));
    }
  }
  return repeats;
}
