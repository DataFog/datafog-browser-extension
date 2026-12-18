/** Rampart's model findings adapted to Core's ranges and transformation policy. */
import type { Finding, ScanConfig } from "@datafog/wasm";
import type { Span } from "@nationaldesignstudio/rampart";
import { scanRules } from "./detect";
import { ScanSuperseded, type ModelSession } from "./model";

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

// Reuse only validated model coordinates for the current and previous draft.
// Never retain the prompt, matched text, rule results or a send decision.
type DraftScope = () =>
  { tabId: number; controller: AbortController } | undefined;

type Inference = {
  key: string;
  expires: number;
  ranges: Omit<Finding, "matchedText">[];
};

async function draftKey(
  tab: number,
  text: string,
  entities: readonly string[],
) {
  // Hash exact UTF-16 code units, including any unpaired surrogates.
  const units = new Uint16Array(text.length);
  for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
  const digest = await crypto.subtle.digest("SHA-256", units);
  return JSON.stringify([tab, entities, ...new Uint8Array(digest)]);
}

export class RampartSession implements ModelSession {
  private recent: Inference[] = [];
  private expiry?: ReturnType<typeof setTimeout>;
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
    private readonly scope?: DraftScope,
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
  static async open(scope?: DraftScope): Promise<RampartSession> {
    const session = new RampartSession(
      new Worker(chrome.runtime.getURL("rampart/worker.js"), {
        type: "module",
      }),
      scope,
    );
    try {
      await session.request("");
      return session;
    } catch (error) {
      session.close();
      throw error;
    }
  }
  private request(text: string, signal?: AbortSignal): Promise<Span[]> {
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
      this.worker.postMessage({ id, text }, []);
    }).finally(() => signal?.removeEventListener("abort", cancel));
  }
  private prune() {
    clearTimeout(this.expiry);
    const now = performance.now();
    this.recent = this.recent.filter((entry) => entry.expires > now);
    if (this.recent.length)
      this.expiry = setTimeout(
        () => this.prune(),
        this.recent[0].expires - now,
      );
  }
  private async infer(text: string, entities: readonly string[]) {
    const draft = this.scope?.();
    if (!draft || !crypto.subtle)
      return rampartFindings(text, await this.request(text), entities);

    // A fingerprint is only an optimization. If unavailable, run the model.
    const key = await draftKey(draft.tabId, text, entities).catch(() => null);
    if (!key)
      return rampartFindings(
        text,
        await this.request(text, draft.controller.signal),
        entities,
      );
    if (draft.controller.signal.aborted) throw new ScanSuperseded();
    const hit = this.recent.find(
      (entry) => entry.key === key && entry.expires > performance.now(),
    );
    if (hit)
      return hit.ranges.map((range) => ({
        ...range,
        matchedText: text.slice(range.utf16Range.start, range.utf16Range.end),
      }));

    const findings = rampartFindings(
      text,
      await this.request(text, draft.controller.signal),
      entities,
    );
    this.recent = this.recent.slice(-1);
    this.recent.push({
      key,
      expires: performance.now() + 30_000,
      ranges: findings.map(
        ({
          entityType,
          utf16Range,
          byteRange,
          codepointRange,
          confidence,
          detectorName,
          detectorVersion,
        }) => ({
          entityType,
          utf16Range,
          byteRange,
          codepointRange,
          confidence,
          detectorName,
          detectorVersion,
        }),
      ),
    });
    this.prune();
    return findings;
  }
  async scan(
    text: string,
    config: ScanConfig,
  ): Promise<{ findings: Finding[] }> {
    const entities = config.entities ?? ["PERSON", "ADDRESS"];
    const rules = await scanRules(
      text,
      [...entities],
      config.deny?.map((entry) => entry.phrase),
    );
    return {
      findings: [...rules, ...(await this.infer(text, entities))],
    };
  }
  private fail(): void {
    this.recent = [];
    clearTimeout(this.expiry);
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
