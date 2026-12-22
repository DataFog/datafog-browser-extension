/** Prepare Core changes for text holding placeholders the vault can't read. */

interface Range {
  start: number;
  end: number;
}

/** DataFog's own markers, such as [[EMAIL_7KQ4ZM]], and labels, such as [EMAIL]. */
export const PLACEHOLDER = /\[\[[A-Z][A-Z_]*_[A-Z0-9]+\]\]|\[[A-Z][A-Z_]*\]/g;

/** Not a word character, so it ends a neighboring value as a bracket would. */
const FILLER = "~";

/**
 * Where Core found placeholders it won't accept.
 *
 * @param error What Core threw.
 * @returns The input's place and each placeholder's range, or null when the
 *   failure is about something else.
 */
function rejected(error: unknown): { input: number; ranges: Range[] } | null {
  if (
    typeof error !== "object" ||
    error === null ||
    !("code" in error) ||
    error.code !== "placeholder.invalid" ||
    !("markerIssues" in error) ||
    !Array.isArray(error.markerIssues) ||
    !error.markerIssues.length
  )
    return null;
  const issues: { utf16Range: Range }[] = error.markerIssues;
  return {
    input:
      "inputIndex" in error && typeof error.inputIndex === "number"
        ? error.inputIndex
        : 0,
    ranges: issues.map((issue) => issue.utf16Range),
  };
}

/**
 * Prepare a change, hiding placeholders Core rejects, such as a forgotten
 * one. Core refuses the whole text over one of them, which would leave every
 * other value unchecked. Placeholders are ASCII, so filler of the same length
 * keeps every range valid for the original text.
 *
 * Read only the replacements from the result: its text holds the filler.
 *
 * @param texts The texts to prepare.
 * @param prepare Prepares the change for the texts it's given.
 * @returns The prepared change.
 * @throws Any failure that isn't about a placeholder.
 */
export function prepareAround<T>(
  texts: readonly string[],
  prepare: (texts: string[]) => T,
): T {
  const safe = [...texts];
  for (;;) {
    try {
      return prepare([...safe]);
    } catch (error) {
      const found = rejected(error);
      const text = found ? safe[found.input] : undefined;
      if (!found || text === undefined) throw error;
      let next = text;
      for (const { start, end } of found.ranges)
        next =
          next.slice(0, start) + FILLER.repeat(end - start) + next.slice(end);
      // No progress means Core objects to something else
      if (next === text) throw error;
      safe[found.input] = next;
    }
  }
}
