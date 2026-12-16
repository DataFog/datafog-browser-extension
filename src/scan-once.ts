/**
 * Shares a scan between the steps of one request, so a draft's review and its
 * counts don't each run the model on the same text.
 */

import type { Finding } from "@datafog/wasm";

import type { Scanner } from "./detect";

/** Remembers the latest scan until it's cleared. */
export class ScanOnce {
  private latest: { key: string; found: Promise<Finding[]> } | null = null;

  /**
   * @param scanner Finds the values.
   */
  constructor(private readonly scanner: Scanner) {}

  /**
   * Find values, reusing the latest scan if it was for the same text, types
   * and phrases.
   *
   * @param text The prompt.
   * @param entities The types to find.
   * @param deny Phrases to always find.
   * @returns What the scanner found.
   */
  readonly scan: Scanner = (text, entities, deny = []) => {
    const key = JSON.stringify([text, entities, deny]);
    if (this.latest?.key !== key)
      this.latest = { key, found: this.scanner(text, entities, deny) };
    return this.latest.found;
  };

  /** Forget the latest scan, so a prompt isn't kept after its request. */
  clear(): void {
    this.latest = null;
  }
}
