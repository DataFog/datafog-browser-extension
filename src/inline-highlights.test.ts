// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import {
  InlineHighlights,
  composerSelection,
  captureCaret,
} from "./inline-highlights";

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function textarea() {
  const editor = document.createElement("textarea");
  document.body.append(editor);
  editor.value = "Maya and Maya";
  editor.focus();
  return editor;
}

test("manual selection trims whitespace and rejects stale and unfocused textareas", () => {
  const editor = textarea();
  editor.setSelectionRange(8, 13);
  expect(composerSelection(editor, editor.value)).toEqual({
    start: 9,
    end: 13,
  });
  expect(composerSelection(editor, "an older draft")).toBeNull();
  editor.blur();
  expect(composerSelection(editor, editor.value)).toBeNull();
});

test("selects the second occurrence across text nodes after a paragraph break", () => {
  const editor = document.createElement("div");
  document.body.append(editor);
  editor.innerHTML = "<p>🍊 Maya</p><p>  Ma<em>ya </em></p>";
  const paragraph = editor.lastChild!;
  const range = document.createRange();
  range.setStart(paragraph.firstChild!, 0);
  range.setEnd(paragraph.lastChild!.firstChild!, 3);
  window.getSelection()!.addRange(range);
  const text = "🍊 Maya\n\n  Maya ";
  expect(composerSelection(editor, text)).toEqual({
    start: text.lastIndexOf("Maya"),
    end: text.length - 1,
  });
  expect(composerSelection(editor, "🍊 Ma\n\n  Maya ")).toBeNull();
  expect(composerSelection(document.createElement("div"), text)).toBeNull();
});

test("returns to the prior range and scroll position or maps them through mixed edits", () => {
  const editor = textarea();
  editor.setSelectionRange(5, 11, "backward");
  editor.scrollTop = 15;
  const restore = captureCaret(editor, editor.value);
  editor.setSelectionRange(0, 0);
  editor.scrollTop = 0;
  restore([]);
  expect(editor.selectionStart).toBe(5);
  expect(editor.selectionEnd).toBe(11);
  expect(editor.scrollTop).toBe(15);
  editor.value = "[[PERSON_ID]] and [PERSON]";
  restore([
    { start: 0, end: 4, replacement: "[[PERSON_ID]]" },
    { start: 9, end: 13, replacement: "[PERSON]" },
  ]);
  expect(editor.selectionStart).toBe(editor.value.indexOf("and"));
  expect(editor.selectionEnd).toBe(editor.value.length);
  expect(editor.selectionDirection).toBe("backward");
  editor.value = "newer draft";
  editor.setSelectionRange(1, 1);
  restore([]);
  expect(editor.selectionEnd).toBe(1);
});

test("restores a collapsed caret in an edited contenteditable after node replacement", () => {
  const editor = document.createElement("div");
  document.body.append(editor);
  editor.textContent = "Maya is here";
  const range = document.createRange();
  range.setStart(editor.firstChild!, 2);
  range.collapse(true);
  window.getSelection()!.addRange(range);
  const restore = captureCaret(editor, editor.innerText);
  editor.textContent = "[PERSON] is here";
  restore([{ start: 0, end: 4, replacement: "[PERSON]" }]);
  expect(window.getSelection()!.anchorNode).toBe(editor.firstChild);
  expect(window.getSelection()!.anchorOffset).toBe("[PERSON]".length);
});

test("review draws tokens and clickable marks in isolation without editing or submitting", () => {
  const editor = textarea();
  editor.setSelectionRange(0, 0);
  const click = vi.fn();
  // Inspect the private root through the constructor call only.
  const roots = vi.spyOn(Element.prototype, "attachShadow");
  const view = new InlineHighlights(click);
  const root: ShadowRoot = roots.mock.results[0].value;
  const items = [
    { start: 0, end: 4, preview: "[[PERSON_ID]]" },
    { start: 9, end: 13, preview: "Maya" },
  ];
  view.render(editor, editor.value, items, 0, true);
  expect(editor.value).toBe("Maya and Maya");
  expect(root.host.shadowRoot).toBeNull();
  expect(root.querySelector(".draft")!.textContent).toBe(
    "[[PERSON_ID]] and Maya",
  );
  expect(root.querySelector(".token[aria-current=true]")).not.toBeNull();
  const kept = root.querySelector(".kept.blur")!;
  vi.spyOn(kept, "getClientRects").mockReturnValue(
    Object.assign([new DOMRect(2, 3, 10, 4)], { item: () => null }),
  );
  const hit = new MouseEvent("click", { clientX: 5, clientY: 4 });
  editor.dispatchEvent(hit);
  expect(click).toHaveBeenCalledWith(1);
  editor.setSelectionRange(0, 3);
  editor.dispatchEvent(hit);
  view.destroy();
  editor.setSelectionRange(0, 0);
  editor.dispatchEvent(hit);
  expect(click).toHaveBeenCalledTimes(1);
  expect(root.host.isConnected).toBe(false);
  expect(root.querySelector(".draft")!.textContent).toBe("");
});

test("a decision reuses review marks until the draft or ranges change", () => {
  const editor = textarea();
  const roots = vi.spyOn(Element.prototype, "attachShadow");
  const view = new InlineHighlights(vi.fn());
  const root: ShadowRoot = roots.mock.results[0].value;
  const first = { start: 0, end: 4 };
  const last = { start: 9, end: 13 };
  view.render(editor, editor.value, [first, last], 0, true);
  const draft = root.querySelector(".draft")!;
  const current = draft.querySelector("[aria-current=true]")!;
  const next = draft.querySelector(".blur")!;
  const original = next.firstChild;
  view.render(
    editor,
    editor.value,
    [{ ...first, preview: "[PERSON]" }, last],
    1,
    true,
  );
  expect(draft.querySelector(".token")).toBe(current);
  expect(draft.querySelector("[aria-current=true]")).toBe(next);
  expect(next.firstChild).toBe(original);
  expect(draft.querySelector(".blur")).toBeNull();
  expect(draft.textContent).toBe("[PERSON] and Maya");
  const revised = [{ start: 5, end: 8 }, last];
  view.render(editor, editor.value, revised, 0, true);
  expect(draft.querySelector("[aria-current=true]")?.textContent).toBe("and");
  expect(draft.querySelector(".blur")?.textContent).toBe("Maya");
  editor.value = "Alex and Maya";
  view.render(editor, editor.value, revised, 1, false);
  expect(draft.textContent).toBe(editor.value);
  expect(draft.querySelector(".blur")).toBeNull();
  view.destroy();
});

test("idle marks use the editor's actual line boxes and stay aligned on scroll", () => {
  const editor = document.createElement("div");
  document.body.append(editor);
  editor.innerHTML = "<p>Maya</p><p>Maya</p>";
  const roots = vi.spyOn(Element.prototype, "attachShadow");
  const view = new InlineHighlights(vi.fn());
  const root: ShadowRoot = roots.mock.results[0].value;
  vi.spyOn(Range.prototype, "getClientRects").mockImplementation(function (
    this: Range,
  ) {
    expect(this.startContainer).toBe(editor.lastChild!.firstChild);
    return Object.assign([new DOMRect(2, 43, 20, 16)], { item: () => null });
  });
  view.render(editor, "Maya\n\nMaya", [{ start: 6, end: 10 }], null, true);
  const span = root.querySelector<HTMLElement>(".blur")!;
  expect(span.style.top).toBe("43px");
  expect(span.style.width).toBe("20px");
  expect(editor.innerHTML).toBe("<p>Maya</p><p>Maya</p>");
  editor.scrollTop = 20;
  editor.dispatchEvent(new Event("scroll"));
  expect(root.querySelector(".viewport")!.scrollTop).toBe(20);
  editor.remove();
  view.reposition();
  expect(root.host.isConnected).toBe(false);
});
