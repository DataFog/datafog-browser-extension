import type { TokenClassifier } from "@nationaldesignstudio/rampart";

/** Transformers 4's aggregated rows have neither offsets nor token indices.
 * Rampart then searches repeated text and can select the wrong occurrence.
 * Its BIO decoder already accepts indexed token rows: keep those coordinates.
 */
export function indexedClassifier(
  classifier: TokenClassifier,
  cancelled?: () => boolean,
): TokenClassifier {
  return Object.assign(
    async (text: string) => {
      // A running WASM call finishes, but skip subsequent token windows. The
      // Worker only receives a cancel message if it pauses between them.
      if (cancelled) await new Promise((resume) => setTimeout(resume));
      if (cancelled?.()) throw new Error("superseded");
      return classifier(text);
    },
    {
      countTokens: classifier.countTokens,
      tokenize: classifier.tokenize,
    },
  );
}

/** How many windows' answers the model's Worker keeps for each tab. */
export const CACHED_WINDOWS = 64;

/** How many tabs it keeps answers for. */
export const CACHED_TABS = 8;

type Answer = Awaited<ReturnType<TokenClassifier>>;

/**
 * Keep the model's answer for each window of text it reads. Rampart reads
 * long text in windows planned from the start, so after typing at the end
 * only the last window is new; the rest are answered from here. The model
 * gives the same answer for the same text, so nothing found changes.
 *
 * @param classifier The model.
 * @param answers Where to keep the answers, by a hash of the window's text.
 * @param size How many windows to keep, dropping the least recently used.
 * @returns The classifier.
 */
function cachedClassifier(
  classifier: TokenClassifier,
  answers: Map<string, Answer>,
  size: number,
): TokenClassifier {
  const classify = async (
    text: string,
    options?: Parameters<TokenClassifier>[1],
  ): Promise<Answer> => {
    const key = await hash(JSON.stringify([text, options ?? null]));
    const kept = answers.get(key);
    // Reinserted so the least recently used comes first
    answers.delete(key);
    const answer = kept ?? (await classifier(text, options));
    answers.set(key, answer);
    if (answers.size > size) answers.delete(answers.keys().next().value!);
    return answer;
  };
  return Object.assign(classify, {
    countTokens: classifier.countTokens,
    tokenize: classifier.tokenize,
  });
}

/**
 * The SHA-256 of some text, to recognize it without keeping it.
 *
 * @param text The text.
 * @returns The hash.
 */
async function hash(text: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(text),
  );
  return new Uint8Array(digest).join();
}

/** Keeps the model's answers for each tab apart, until told to forget them. */
export class TabAnswers {
  private readonly tabs = new Map<number, Map<string, Answer>>();

  /**
   * @param classifier The model.
   * @param windows How many windows to keep for each tab.
   * @param size How many tabs to keep, dropping the least recently used.
   */
  constructor(
    private readonly classifier: TokenClassifier,
    private readonly windows = CACHED_WINDOWS,
    private readonly size = CACHED_TABS,
  ) {}

  /**
   * The model, reusing its answers for a tab's draft.
   *
   * @param tab The tab, or undefined to keep nothing, as for a PDF.
   * @returns The classifier.
   */
  for(tab?: number): TokenClassifier {
    if (tab === undefined) return this.classifier;
    const answers = this.tabs.get(tab) ?? new Map<string, Answer>();
    // Reinserted so the least recently used comes first
    this.tabs.delete(tab);
    this.tabs.set(tab, answers);
    if (this.tabs.size > this.size)
      this.tabs.delete(this.tabs.keys().next().value!);
    return cachedClassifier(this.classifier, answers, this.windows);
  }

  /**
   * Forget a tab's answers.
   *
   * @param tab The tab, or undefined for every tab.
   */
  forget(tab?: number): void {
    if (tab === undefined) this.tabs.clear();
    else this.tabs.delete(tab);
  }
}
