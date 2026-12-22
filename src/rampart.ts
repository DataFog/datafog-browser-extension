/** Rampart's model findings adapted to Core's ranges and transformation policy. */
import type { Finding, ScanConfig } from "@datafog/wasm";
import type { Span } from "@nationaldesignstudio/rampart";
import { scanRules } from "./detect";
import { ScanSuperseded, type ModelSession } from "./model";
import { repeatsOf } from "./repeats";

export function rampartFindings(
  text: string,
  spans: Span[],
  entities: readonly string[],
): Finding[] {
  const encoder = new TextEncoder();
  const mapped: Finding[] = [];
  for (const span of spans) {
    const entityType = ["GIVEN_NAME", "SURNAME"].includes(span.label)
      ? "PERSON"
      : [
            "BUILDING_NUMBER",
            "STREET_NAME",
            "SECONDARY_ADDRESS",
            "CITY",
            "STATE",
            "ZIP_CODE",
          ].includes(span.label)
        ? "ADDRESS"
        : null;
    if (!entityType || !entities.includes(entityType)) continue;
    let { start } = span;
    let { end } = span;
    // Never send malformed model coordinates into Core's byte-based transforms.
    if (
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length ||
      text.slice(start, end) !== span.text
    )
      throw new Error("rampart_invalid_span");
    for (const boundary of [start, end]) {
      const code = text.charCodeAt(boundary);
      if (code >= 0xdc00 && code <= 0xdfff)
        throw new Error("rampart_invalid_span");
    }
    // SDK particle rescue can prepend the tail of an uppercase heading across
    // a newline. A word fragment is not a name particle.
    if (
      entityType === "PERSON" &&
      start > 0 &&
      /[\p{L}\p{M}]/u.test(text[start - 1])
    ) {
      const newline = text.indexOf("\n", start);
      if (newline >= start && newline < end) {
        start = newline + 1;
        while (start < end && /\s/.test(text[start])) start++;
      }
    }
    // Include trailing combining marks omitted by the SDK normalization.
    while (end < text.length && /\p{M}/u.test(text[end])) end++;
    mapped.push({
      entityType,
      matchedText: text.slice(start, end),
      utf16Range: { start, end },
      byteRange: {
        start: encoder.encode(text.slice(0, start)).length,
        end: encoder.encode(text.slice(0, end)).length,
      },
      codepointRange: {
        start: Array.from(text.slice(0, start)).length,
        end: Array.from(text.slice(0, end)).length,
      },
      confidence: span.score,
      detectorName: "nationaldesignstudio/rampart",
      detectorVersion: "0.1.3",
    });
  }
  // Group adjacent components into Core's coarse types, including multiline addresses.
  const merged: Finding[] = [];
  for (const finding of mapped.toSorted(
    (a, b) => a.utf16Range.start - b.utf16Range.start,
  )) {
    const previous = merged.at(-1);
    if (
      previous &&
      previous.entityType === finding.entityType &&
      previous.utf16Range.end <= finding.utf16Range.start &&
      (/^[\s,.'’-]*$/.test(
        text.slice(previous.utf16Range.end, finding.utf16Range.start),
      ) ||
        // Building-number and street-name anchors delimit a street line.
        // Include unclassified words without crossing a gutter or other field.
        (previous.entityType === "ADDRESS" &&
          spans.some(
            (s) =>
              s.label === "BUILDING_NUMBER" &&
              s.start === previous.utf16Range.start &&
              s.end === previous.utf16Range.end,
          ) &&
          spans.some(
            (s) =>
              s.label === "STREET_NAME" && s.start === finding.utf16Range.start,
          ) &&
          /^ [\p{L}\p{M}'’-]+(?: [\p{L}\p{M}'’-]+){0,5} $/u.test(
            text.slice(previous.utf16Range.end, finding.utf16Range.start),
          )))
    ) {
      merged[merged.length - 1] = {
        ...previous,
        matchedText: text.slice(
          previous.utf16Range.start,
          finding.utf16Range.end,
        ),
        utf16Range: {
          start: previous.utf16Range.start,
          end: finding.utf16Range.end,
        },
        byteRange: {
          start: previous.byteRange.start,
          end: finding.byteRange.end,
        },
        codepointRange: {
          start: previous.codepointRange.start,
          end: finding.codepointRange.end,
        },
        confidence: Math.min(previous.confidence ?? 0, finding.confidence ?? 0),
      };
    } else merged.push(finding);
  }
  return merged;
}

/** The most times one check reads the text, hiding what it found before. */
const MAX_PASSES = 2;

/**
 * The text with each range replaced by spaces, so places don't move.
 *
 * @param text The text.
 * @param ranges The ranges to hide.
 * @returns The text with those ranges blank.
 */
function blank(
  text: string,
  ranges: readonly { start: number; end: number }[],
): string {
  let result = text;
  for (const { start, end } of ranges)
    result =
      result.slice(0, start) + " ".repeat(end - start) + result.slice(end);
  return result;
}

export class RampartSession implements ModelSession {
  status = "ready";
  private sequence = 0;
  private pending = new Map<
    number,
    {
      resolve: (spans: Span[]) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private constructor(
    private readonly worker: Worker,
    private readonly activeSignal?: () => AbortSignal | undefined,
  ) {
    worker.addEventListener("message", ({ data }) => {
      const pending = this.pending.get(data.id);
      if (!pending) return;
      if (data.error) {
        this.fail();
        return;
      }
      this.pending.delete(data.id);
      clearTimeout(pending.timer);
      pending.resolve(data.spans);
    });
    worker.addEventListener("error", () => this.fail());
    worker.addEventListener("messageerror", () => this.fail());
  }
  /**
   * Start a session with the model loaded.
   *
   * @param activeSignal Gives the signal that stops the check running now, if
   *   it can be stopped.
   * @returns The session.
   */
  static async open(
    activeSignal?: () => AbortSignal | undefined,
  ): Promise<RampartSession> {
    const session = new RampartSession(
      new Worker(chrome.runtime.getURL("rampart/worker.js"), {
        type: "module",
      }),
      activeSignal,
    );
    try {
      await session.request("");
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }
  /**
   * Have the Worker read some text.
   *
   * @param text The text.
   * @param signal Stops the read.
   * @param tab The tab whose draft it's from, if its answers can be reused.
   * @returns What the model found.
   */
  private request(
    text: string,
    signal?: AbortSignal,
    tab?: number,
  ): Promise<Span[]> {
    if (this.status !== "ready")
      return Promise.reject(new Error("rampart_failed"));
    const id = this.sequence++;
    if (signal?.aborted) return Promise.reject(new ScanSuperseded());
    const cancel = () => {
      const pending = this.pending.get(id);
      if (!pending) return;
      this.pending.delete(id);
      clearTimeout(pending.timer);
      pending.reject(new ScanSuperseded());
      this.worker.postMessage({ cancel: id }, []);
    };
    return new Promise<Span[]>((resolve, reject) => {
      const timer = setTimeout(() => this.fail(), 120_000);
      this.pending.set(id, { resolve, reject, timer });
      signal?.addEventListener("abort", cancel);
      this.worker.postMessage({ id, text, tab }, []);
    }).finally(() => signal?.removeEventListener("abort", cancel));
  }
  async scan(
    text: string,
    config: ScanConfig,
    tab?: number,
  ): Promise<{ findings: Finding[] }> {
    // Both reads stop with the check they're for
    const signal = this.activeSignal?.();
    const entities = config.entities ?? ["PERSON", "ADDRESS"];
    const rules = await scanRules(
      text,
      [...entities],
      config.deny?.map((entry) => entry.phrase),
    );
    // Masking swaps values for placeholders, which the model doesn't see, so
    // the next check reads the text with those values gone. Read it that way
    // now, hiding each value found, then read once more. The first
    // read sees the rules' values, as an address needs its ZIP code.
    const ruled = rules.map((finding) => finding.utf16Range);
    const hidden: Finding["utf16Range"][] = [];
    const found: Finding[] = [];
    for (let pass = 0; pass < MAX_PASSES; pass++) {
      const spans = (
        await this.request(blank(text, hidden), signal, tab)
      ).filter(
        (span) =>
          !hidden.some(
            (range) => span.start < range.end && span.end > range.start,
          ),
      );
      const named = rampartFindings(text, spans, entities);
      // Once saved, a value is recalled wherever else it's written
      const more = [...named, ...repeatsOf(text, named, [...ruled, ...hidden])];
      found.push(...more);
      const newly = [
        ...(pass === 0 ? ruled : []),
        ...more.map((finding) => finding.utf16Range),
      ];
      if (!newly.length) break;
      hidden.push(...newly);
    }
    return { findings: [...rules, ...found] };
  }
  /**
   * Forget what the Worker keeps to read a tab's draft faster.
   *
   * @param tab The tab, or undefined for every tab.
   */
  forget(tab?: number): void {
    if (this.status === "ready")
      this.worker.postMessage({ forget: true, tab }, []);
  }
  private fail(): void {
    this.status = "error";
    this.worker.terminate();
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(new Error("rampart_failed"));
    }
    this.pending.clear();
  }
  close(): void {
    this.fail();
    this.status = "closed";
  }
}
