/**
 * Names and mailing addresses, found by Core's bundled model in its own
 * Worker. Runs in the offscreen document; every other type uses Core's rules.
 */

import type { Finding, ScanConfig } from "@datafog/wasm";

import { scanConfig, scanRules, type Scanner } from "./detect";
import { MODEL_ENTITIES } from "./settings";

/** A newer draft superseded this scan. No inference result is valid for it. */
export class ScanSuperseded extends Error {
  readonly code = "scan_superseded";
}

/** What the scanner needs from Core's CnnSession. */
export interface ModelSession {
  readonly status: string;
  scan(text: string, config: ScanConfig): Promise<{ findings: Finding[] }>;
  /** Forget any drafts it keeps, if it keeps any. */
  forget?(): void;
  close(): void;
}

/**
 * Whether any of these types needs the model.
 *
 * @param entities The selected types.
 * @returns True if the model must run.
 */
export function needsModel(entities: string[]): boolean {
  return entities.some((type) => MODEL_ENTITIES.includes(type));
}

/** How long to use the rules alone after the model fails, before retrying. */
export const MODEL_RETRY_MS = 30_000;

/**
 * Finds values with the model when names or addresses are selected. If the
 * model fails, every other type is still found with the rules, and
 * `unavailable` says names and addresses weren't checked.
 */
export class ModelScanner {
  private session: Promise<ModelSession> | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** When to try the model again after it failed. */
  private retryAt = 0;
  private down = false;

  /**
   * @param open Starts a session with the model loaded.
   * @param now The current time, in milliseconds.
   */
  constructor(
    private open: () => Promise<ModelSession>,
    private now: () => number = Date.now,
  ) {}

  /**
   * Whether the latest scan that needed the model couldn't use it, so names
   * and addresses weren't checked.
   *
   * @returns True while the model is down.
   */
  get unavailable(): boolean {
    return this.down;
  }

  /** Switch the lazy session factory after all previously queued scans finish. */
  selectModel(open: () => Promise<ModelSession>): Promise<void> {
    const next = this.queue.then(async () => {
      if (this.open === open) return;
      await this.close();
      this.open = open;
      // A different model gets its own chance
      this.retryAt = 0;
      this.down = false;
    });
    this.queue = next.catch(() => {});
    return next;
  }

  /**
   * Find values, one scan at a time: a session takes one request at once.
   *
   * @param text The prompt.
   * @param entities The types to find.
   * @param deny Phrases to always find.
   * @returns What Core found.
   */
  readonly scan: Scanner = (text, entities, deny = []) => {
    const next = this.queue.then(() => this.run(text, entities, deny));
    this.queue = next.catch(() => {});
    return next;
  };

  /**
   * Find values with the model, or with the rules when it isn't needed or
   * isn't working.
   *
   * @param text The prompt.
   * @param entities The types to find.
   * @param deny Phrases to always find.
   * @returns What Core found.
   */
  private async run(
    text: string,
    entities: string[],
    deny: string[],
  ): Promise<Finding[]> {
    if (!needsModel(entities)) {
      // Free the model's Worker while names and addresses are off
      await this.close();
      this.down = false;
      return scanRules(text, entities, deny);
    }
    // Don't reload a failed model on every keystroke
    if (this.now() < this.retryAt) {
      this.down = true;
      return scanRules(text, entities, deny);
    }
    try {
      const session = await this.ready();
      const result = await session.scan(text, scanConfig(entities, deny));
      this.down = false;
      return result.findings;
    } catch (error) {
      // Cancellation must neither fall back to rules nor disable the model.
      if (error instanceof ScanSuperseded) throw error;
      this.down = true;
      this.retryAt = this.now() + MODEL_RETRY_MS;
      await this.close();
      // The rules leave out names and addresses
      return scanRules(text, entities, deny);
    }
  }

  /**
   * The open session, starting one if there's none or the last one failed.
   *
   * @returns The session.
   */
  private async ready(): Promise<ModelSession> {
    const current = await this.session?.catch(() => null);
    if (current && current.status !== "error" && current.status !== "closed") {
      return current;
    }
    current?.close();
    this.session = this.open();
    return this.session;
  }

  /** Have the session forget any drafts it keeps. */
  forget(): void {
    void this.session?.then(
      (session) => session.forget?.(),
      () => {},
    );
  }

  /** Close the session, if there is one. */
  private async close(): Promise<void> {
    const current = await this.session?.catch(() => null);
    current?.close();
    this.session = null;
  }
}
