/**
 * A draft DataFog just masked holds nothing new to find: each change only
 * swapped a value for a placeholder. Its check reuses the model's findings
 * from before the change, moved to where they now are, instead of running the
 * model on text it would read differently.
 */

import type { Finding } from "@datafog/wasm";

import { scanRules, type Scanner } from "./detect";
import { sourceFinding } from "./document-scan";
import type { DraftScanner } from "./model";
import { PLACEHOLDER } from "./placeholders";
import { MODEL_ENTITIES } from "./settings";

/** A piece of the new text copied unchanged from the old one. */
interface Piece {
  from: number;
  to: number;
  length: number;
}

/**
 * The pieces of `after` copied from `before`, if `after` is `before` with
 * values replaced by placeholders and nothing else changed.
 *
 * @param before The text before the change.
 * @param after The text after it.
 * @returns Each unchanged piece's place in both texts, or null.
 */
export function maskedPieces(before: string, after: string): Piece[] | null {
  const pieces: Piece[] = [];
  const kept: { text: string; at: number }[] = [];
  let at = 0;
  for (const marker of after.matchAll(PLACEHOLDER)) {
    kept.push({ text: after.slice(at, marker.index), at });
    at = marker.index + marker[0].length;
  }
  kept.push({ text: after.slice(at), at });
  // No placeholder means the text was edited, not masked
  if (kept.length === 1)
    return before === after
      ? [{ from: 0, to: 0, length: before.length }]
      : null;
  let cursor = 0;
  for (const [index, piece] of kept.entries()) {
    let from: number;
    if (index === 0) {
      if (!before.startsWith(piece.text)) return null;
      from = 0;
    } else if (index === kept.length - 1) {
      // Each placeholder replaced at least one character
      from = before.length - piece.text.length;
      if (from <= cursor || !before.endsWith(piece.text)) return null;
    } else {
      // The earliest match leaves the most room for the pieces after it
      from = before.indexOf(piece.text, cursor + 1);
      if (from < 0) return null;
    }
    pieces.push({ from, to: piece.at, length: piece.text.length });
    cursor = from + piece.text.length;
  }
  return pieces;
}

/**
 * Move findings to their place in the new text, dropping any that were
 * masked or cut by the change.
 *
 * @param after The text after the change.
 * @param pieces The unchanged pieces.
 * @param findings The findings in the text before.
 * @returns The findings still in the text, at their new places.
 */
function carry(after: string, pieces: Piece[], findings: Finding[]): Finding[] {
  const moved: Finding[] = [];
  for (const finding of findings) {
    const { start, end } = finding.utf16Range;
    const piece = pieces.find(
      ({ from, length }) => start >= from && end <= from + length,
    );
    if (piece)
      moved.push(
        sourceFinding(after, finding, {
          start: start - piece.from + piece.to,
          end: end - piece.from + piece.to,
        }),
      );
  }
  return moved;
}

/** Reuses the model's findings for a draft DataFog just masked. */
export class MaskedEdits {
  private last: {
    text: string;
    key: string;
    model: Finding[];
    tab: number | undefined;
  } | null = null;

  /** The tab whose draft is being checked, set for each request. */
  tab: number | undefined;

  /**
   * @param scanner Finds values with the model and the rules.
   * @param usable Whether the model answered the last scan.
   */
  constructor(
    private readonly scanner: DraftScanner,
    private readonly usable: () => boolean,
  ) {}

  /**
   * Find values, reusing the model's findings when the draft was only masked
   * since the last scan.
   *
   * @param text The prompt.
   * @param entities The types to find.
   * @param deny Phrases to always find.
   * @returns What was found.
   */
  readonly scan: Scanner = async (text, entities, deny = []) => {
    const key = JSON.stringify(entities);
    const last = this.last;
    const pieces =
      last && last.key === key && last.tab === this.tab
        ? maskedPieces(last.text, text)
        : null;
    if (last && pieces) {
      const model = carry(text, pieces, last.model);
      this.remember(text, key, model);
      return [...(await scanRules(text, entities, deny)), ...model];
    }
    const found = await this.scanner(text, entities, deny, this.tab);
    if (this.usable())
      this.remember(
        text,
        key,
        found.filter((finding) => MODEL_ENTITIES.includes(finding.entityType)),
      );
    else this.last = null;
    return found;
  };

  /**
   * Forget the last draft, once it's sent, emptied or left, or the vault
   * locks.
   *
   * @param tab The tab it was in, or undefined for any tab.
   */
  forget(tab?: number): void {
    if (tab === undefined || this.last?.tab === tab) this.last = null;
  }

  /**
   * Keep a draft and the model's findings in it.
   *
   * @param text The draft.
   * @param key The types it was checked for.
   * @param model The model's findings.
   */
  private remember(text: string, key: string, model: Finding[]): void {
    this.last = { text, key, model, tab: this.tab };
  }
}
