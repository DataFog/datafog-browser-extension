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
    (text: string) => {
      // A running WASM call finishes, but skip subsequent token windows.
      if (cancelled?.()) throw new Error("superseded");
      return classifier(text);
    },
    {
      countTokens: classifier.countTokens,
      tokenize: classifier.tokenize,
    },
  );
}
