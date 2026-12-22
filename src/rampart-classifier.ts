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

/** How many windows' answers the model's Worker keeps. */
export const CACHED_WINDOWS = 64;

/** A classifier that keeps its answers until told to forget them. */
export type CachedClassifier = TokenClassifier & { clear(): void };

/**
 * Keep the model's answer for each window of text it reads. Rampart reads
 * long text in windows planned from the start, so after typing at the end
 * only the last window is new; the rest are answered from here. The model
 * gives the same answer for the same text, so nothing found changes.
 *
 * @param classifier The model.
 * @param size How many windows to keep, dropping the least recently used.
 * @returns The classifier, with `clear` to forget every answer.
 */
export function cachedClassifier(
  classifier: TokenClassifier,
  size = CACHED_WINDOWS,
): CachedClassifier {
  type Answer = Awaited<ReturnType<TokenClassifier>>;
  const answers = new Map<string, Answer>();
  const classify = async (
    text: string,
    options?: Parameters<TokenClassifier>[1],
  ): Promise<Answer> => {
    const key = JSON.stringify([text, options ?? null]);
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
    clear: () => answers.clear(),
  });
}
