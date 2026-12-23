import type { RedactEdit } from "./messages";

interface Span {
  start: number;
  end: number;
}

type Run = Span & { node: Text };

/** Part of a draft, with the whole draft it's in. */
export type SelectedText = Span & { text: string };

/** What a copy of an editor's text needs to wrap the same way. */
export const TEXT_STYLES = [
  "fontFamily",
  "fontSize",
  "fontWeight",
  "fontStyle",
  "lineHeight",
  "letterSpacing",
  "wordSpacing",
  "padding",
  "tabSize",
  "textAlign",
  "textIndent",
  "direction",
  "overflowWrap",
  "wordBreak",
] as const;

/**
 * innerText includes paragraph boundaries and BRs that Range.toString()
 * omits. Align each text node once, in order. Fail closed on a mismatch
 * rather than masking a different occurrence of a repeated phrase.
 */
export function textRuns(editor: HTMLElement, text: string) {
  const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
  const runs: Run[] = [];
  let start = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!(node instanceof Text) || !node.length) continue;
    while (!text.startsWith(node.data, start)) {
      if (!/\s/.test(text[start] ?? "")) return [];
      start++;
    }
    const end = start + node.length;
    runs.push({ node, start, end });
    start = end;
  }
  return text.slice(start).trim() ? [] : runs;
}

function readSelection(editor: HTMLElement, text: string) {
  if (editor instanceof HTMLTextAreaElement) {
    if (text !== editor.value) return null;
    return {
      start: editor.selectionStart,
      end: editor.selectionEnd,
      backward: editor.selectionDirection === "backward",
    };
  }
  const selection = window.getSelection();
  if (!selection?.rangeCount) return null;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return null;
  const runs = textRuns(editor, text);
  if (!runs.length) return null;
  function index(node: Node, offset: number) {
    if (node instanceof Text) {
      const run = runs.find((r) => r.node === node);
      if (run) return run.start + offset;
    }
    // A select-all range may end between elements instead of in a Text.
    const before = document.createRange();
    before.setStart(editor, 0);
    before.setEnd(node, offset);
    let remaining = before.toString().length;
    for (const run of runs) {
      if (remaining < run.node.length) return run.start + remaining;
      remaining -= run.node.length;
    }
    return text.length;
  }
  return {
    start: index(range.startContainer, range.startOffset),
    end: index(range.endContainer, range.endOffset),
    backward:
      selection.anchorNode === range.endContainer &&
      selection.anchorOffset === range.endOffset,
  };
}

export function composerSelection(
  editor: HTMLElement,
  text: string,
): Span | null {
  if (
    editor instanceof HTMLTextAreaElement
      ? document.activeElement !== editor ||
        editor.selectionStart === editor.selectionEnd
      : window.getSelection()?.isCollapsed
  )
    return null;
  const range = readSelection(editor, text);
  if (!range) return null;
  const selected = text.slice(range.start, range.end);
  return selected.trim()
    ? {
        start: range.start + selected.search(/\S/),
        end: range.start + selected.trimEnd().length,
      }
    : null;
}

/**
 * Where selected text is on screen, one box for each line or piece of it.
 *
 * @param editor The chat box.
 * @param selected The selected text.
 * @param root Where to briefly put a hidden copy of a textarea's text, since
 *   a textarea doesn't say where its text is.
 * @returns The boxes, in the text's order.
 */
export function selectionRects(
  editor: HTMLElement,
  { text, start, end }: SelectedText,
  root: ShadowRoot,
): DOMRect[] {
  if (!(editor instanceof HTMLTextAreaElement)) {
    const range = document.createRange();
    return textRuns(editor, text)
      .filter((run) => run.end > start && run.start < end)
      .flatMap((run) => {
        range.setStart(run.node, Math.max(0, start - run.start));
        range.setEnd(run.node, Math.min(run.node.length, end - run.start));
        return [...range.getClientRects()];
      });
  }
  const box = editor.getBoundingClientRect();
  const style = getComputedStyle(editor);
  const copy = document.createElement("div");
  for (const key of TEXT_STYLES) copy.style[key] = style[key];
  Object.assign(copy.style, {
    position: "fixed",
    visibility: "hidden",
    boxSizing: "border-box",
    overflow: "hidden",
    whiteSpace: style.whiteSpace,
    left: box.left + editor.clientLeft + "px",
    top: box.top + editor.clientTop + "px",
    width: editor.clientWidth + "px",
    height: editor.clientHeight + "px",
  });
  const mark = document.createElement("span");
  mark.textContent = text.slice(start, end);
  copy.append(text.slice(0, start), mark, text.slice(end));
  root.append(copy);
  copy.scrollTop = editor.scrollTop;
  const rects = [...mark.getClientRects()];
  copy.remove();
  return rects;
}

/** Positions inside a transformed value land after its replacement. */
function remap(offset: number, edits: readonly RedactEdit[]) {
  let shift = 0;
  for (const { start, end, replacement } of edits) {
    if (offset <= start) break;
    if (offset <= end) return start + shift + replacement.length;
    shift += replacement.length - (end - start);
  }
  return offset + shift;
}

function point(runs: Run[], offset: number): [Node, number] {
  const run = runs.find((item) => item.end >= offset) ?? runs[runs.length - 1];
  return [run.node, Math.max(0, Math.min(run.node.length, offset - run.start))];
}

export function captureCaret(editor: HTMLElement, text: string) {
  const selection = readSelection(editor, text);
  const { scrollLeft, scrollTop } = editor;
  return (edits: readonly RedactEdit[]) => {
    if (!editor.isConnected) return;
    let cursor = 0;
    let expected = "";
    for (const edit of edits) {
      expected += text.slice(cursor, edit.start) + edit.replacement;
      cursor = edit.end;
    }
    expected += text.slice(cursor);
    const textarea = editor instanceof HTMLTextAreaElement;
    if ((textarea ? editor.value : editor.innerText) !== expected) return;
    if (selection) {
      const start = remap(selection.start, edits);
      const end = remap(selection.end, edits);
      if (textarea)
        editor.setSelectionRange(
          start,
          end,
          selection.backward ? "backward" : "forward",
        );
      else {
        const runs = textRuns(editor, expected);
        if (runs.length) {
          const anchor = point(runs, selection.backward ? end : start);
          const focus = point(runs, selection.backward ? start : end);
          window.getSelection()?.setBaseAndExtent(...anchor, ...focus);
        }
      }
    }
    editor.scrollLeft = scrollLeft;
    editor.scrollTop = scrollTop;
  };
}
