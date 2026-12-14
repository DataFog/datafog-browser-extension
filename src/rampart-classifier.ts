import type { TokenClassifier } from "@nationaldesignstudio/rampart";

/** Transformers 4's aggregated rows have neither offsets nor token indices.
 * Rampart then searches repeated text and can select the wrong occurrence.
 * Its BIO decoder already accepts indexed token rows: keep those coordinates.
 */
export function indexedClassifier(
  classifier: TokenClassifier,
): TokenClassifier {
  return Object.assign((text: string) => classifier(text), {
    countTokens: classifier.countTokens,
    tokenize: classifier.tokenize,
  });
}
