/**
 * Stateless DOM text reading and rich-text editor replacement helpers for the
 * content script.
 */

import type { RedactResponse } from "./messages";

/**
 * Read the chat box's text.
 *
 * @param element The chat box.
 * @returns Its current text.
 */
export function readText(element: HTMLElement): string {
  return element instanceof HTMLTextAreaElement
    ? element.value
    : element.innerText;
}

/**
 * Whether two readings of the chat box hold the same text. innerText follows
 * layout, so it gains or loses line breaks as an editor redraws, as ChatGPT's
 * does around a link; whitespace alone doesn't count as a change.
 *
 * @param text One reading.
 * @param other The other, if there is one.
 * @returns Whether they match, ignoring whitespace.
 */
export function sameText(text: string, other: string | undefined): boolean {
  return (
    other !== undefined &&
    text.replace(/\s+/g, "") === other.replace(/\s+/g, "")
  );
}

/**
 * Replace the chat box's contents through real edits, so the editor keeps them.
 *
 * Setting innerText directly is undone by ChatGPT's editor. Each line is
 * inserted as typed text, with a paragraph break between lines.
 *
 * @param element The chat box.
 * @param text The new contents.
 */
export function replaceText(element: HTMLElement, text: string): void {
  element.focus();

  if (element instanceof HTMLTextAreaElement) {
    // The native setter, bypassing any the page's framework put on the element
    Reflect.set(HTMLTextAreaElement.prototype, "value", text, element);
    element.dispatchEvent(new Event("input", { bubbles: true }));
    return;
  }

  document.execCommand("selectAll");
  typeLines(element, text);
}

/**
 * Type text over the selection, with the chat box's kind of line break.
 *
 * ChatGPT's editor keeps every line in one paragraph, split by <br>s, and
 * innerText reads each as one newline. Editors with a paragraph per line put
 * two newlines between paragraphs and three more for each blank one, so there
 * n newlines are (n + 1) / 3 paragraph breaks.
 *
 * @param element The chat box.
 * @param text The text, with lines as innerText reads them.
 */
function typeLines(element: HTMLElement, text: string): void {
  if (!text) document.execCommand("delete");
  const oneParagraph = element.children.length <= 1;
  for (const part of text.split(/(\n+)/)) {
    if (part.startsWith("\n")) {
      const breaks = oneParagraph
        ? part.length
        : Math.max(1, Math.round((part.length + 1) / 3));
      const command = oneParagraph ? "insertLineBreak" : "insertParagraph";
      for (let count = 0; count < breaks; count++) {
        document.execCommand(command);
      }
    } else if (part) {
      document.execCommand("insertText", false, part);
    }
  }
}

/**
 * Count a value's occurrences in text that start before a position.
 *
 * @param text The text.
 * @param value The value.
 * @param end Count occurrences starting before this offset.
 * @returns How many there are.
 */
function countBefore(text: string, value: string, end: number): number {
  let count = 0;
  for (
    let at = text.indexOf(value);
    at !== -1 && at < end;
    at = text.indexOf(value, at + value.length)
  ) {
    count++;
  }
  return count;
}

/**
 * Find a value's nth occurrence within a single text node of the chat box.
 *
 * @param root The chat box.
 * @param value The value.
 * @param nth Which occurrence, from 0.
 * @returns A range covering it, or null if it isn't in one text node.
 */
function locate(root: HTMLElement, value: string, nth: number): Range | null {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  let seen = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const data = node.nodeValue ?? "";
    for (
      let at = data.indexOf(value);
      at !== -1;
      at = data.indexOf(value, at + value.length)
    ) {
      if (seen++ < nth) continue;
      const range = document.createRange();
      range.setStart(node, at);
      range.setEnd(node, at + value.length);
      return range;
    }
  }
  return null;
}

/**
 * Find a value in the chat box, even across lines: one range from its first
 * line's start to its last line's end, each line in a single text node.
 *
 * @param root The chat box.
 * @param text The chat box's text.
 * @param start Where the value starts in the text.
 * @param end Where it ends.
 * @returns A range covering it, or null if a line isn't in one text node.
 */
function locateSpan(
  root: HTMLElement,
  text: string,
  start: number,
  end: number,
): Range | null {
  const lines = text.slice(start, end).split("\n");
  const first = lines[0];
  const last = lines.at(-1) ?? "";
  if (!first || !last) return null;
  const head = locate(root, first, countBefore(text, first, start));
  if (lines.length === 1 || !head) return head;
  const tail = locate(root, last, countBefore(text, last, end - last.length));
  if (!tail) return null;
  head.setEnd(tail.endContainer, tail.endOffset);
  return head;
}

/** Links that keep their target apart from their text, as ChatGPT's chips do. */
const LINK = "[text-link-href], a[href]";

/**
 * Widen a value's range to the whole link it's in, so the link and the target
 * it holds are replaced with plain text, not just its visible text.
 *
 * @param range The value's range, changed in place.
 * @param replacement What replaces the value.
 * @returns What replaces the range: the link's text with the value replaced,
 *   or null if the value isn't in a link.
 */
function wholeLink(range: Range, replacement: string): string | null {
  const link =
    range.startContainer.parentElement?.closest(LINK) ??
    range.endContainer.parentElement?.closest(LINK);
  if (!link) return null;
  const before = document.createRange();
  before.setStartBefore(link);
  before.setEnd(range.startContainer, range.startOffset);
  const after = document.createRange();
  after.setStart(range.endContainer, range.endOffset);
  after.setEndAfter(link);
  range.setStartBefore(link);
  range.setEndAfter(link);
  return before.toString() + replacement + after.toString();
}

/**
 * Swap each found value for its label with one small edit apiece, so a long
 * prompt with a few values isn't retyped line by line.
 *
 * @param element The chat box.
 * @param text The text that was redacted.
 * @param response The redacted text and where each label goes.
 * @returns Whether every value was found and the chat box now matches.
 */
export function replaceValues(
  element: HTMLElement,
  text: string,
  response: RedactResponse,
): boolean {
  const selection = window.getSelection();
  if (!selection) return false;
  element.focus();
  // Last first, so the values before each edit keep their places
  for (let index = response.edits.length - 1; index >= 0; index--) {
    const edit = response.edits[index];
    const range = locateSpan(element, text, edit.start, edit.end);
    if (!range) return false;
    const linked = wholeLink(range, edit.replacement);
    selection.removeAllRanges();
    selection.addRange(range);
    // Typing over a link keeps it, so remove it first
    if (linked !== null) document.execCommand("delete");
    typeLines(element, linked ?? edit.replacement);
  }
  return sameText(readText(element), response.text);
}

/**
 * Work out the edits that take redacted text back to the original.
 *
 * @param text The original text.
 * @param response The redacted text and the edits that made it.
 * @returns The original text and the edits that restore it.
 */
export function restoring(
  text: string,
  response: RedactResponse,
): RedactResponse {
  let shift = 0;
  const restored = response.edits.map(({ start, end, replacement }) => {
    const edit = {
      start: start + shift,
      end: start + shift + replacement.length,
      replacement: text.slice(start, end),
    };
    shift += replacement.length - (end - start);
    return edit;
  });
  return { text, edits: restored };
}
