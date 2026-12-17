/** Keep format-owned values out of contextual NER without shifting UTF-16 spans. */
export function rampartModelInput(text: string): string {
  return (
    text
      // Core alone owns UUID detection, including the user's explicit opt-in.
      .replace(
        /\b[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\b/gi,
        (uuid) => " ".repeat(uuid.length),
      )
      // DataFog's own markers and labels aren't words; keep them out of context
      .replace(/\[\[[A-Z][A-Z_]*_[A-Z0-9]+\]\]|\[[A-Z][A-Z_]*\]/g, (marker) =>
        " ".repeat(marker.length),
      )
      // SDK 0.1.3 mixes codepoint and UTF-16 indexing after astral characters.
      .replace(/[\u{10000}-\u{10ffff}]/gu, "  ")
  );
}
