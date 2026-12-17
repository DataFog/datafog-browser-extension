// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { createPractice } from "./welcome-practice";

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

const find = (selector: string) =>
  document.querySelector<HTMLElement>(selector)!;

function mount() {
  const review = document.createElement("div");
  document.body.append(review);
  const demo = createPractice(review);
  demo.show("practice");
  const click = (action: string) => find(`[data-act="${action}"]`).click();
  return {
    show: (step: string) => demo.show(step),
    click,
    draft: find(".practice-draft"),
  };
}

function press(key: string, options: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    key,
    ...options,
  });
  document.activeElement!.dispatchEvent(event);
  return event.defaultPrevented;
}

test("practice navigation stays in the sample and Escape discards the preview", () => {
  const { show, draft } = mount();
  const original = draft.textContent;
  expect(press("Enter")).toBe(false);
  expect(press(" ", { ctrlKey: true, shiftKey: true })).toBe(true);
  expect(press("Tab", { shiftKey: true })).toBe(true);
  expect(find('[aria-current="true"]').textContent).toBe("415-555-0123");
  press("r");
  expect(draft.textContent).toContain("[PHONE]");
  press("Tab");
  expect(find('[aria-current="true"]').textContent).toBe("Sarah Chen");
  expect(press("Enter", { isComposing: true })).toBe(false);
  show("pdf");
  expect(press("Enter")).toBe(false);
  show("practice");
  expect(press("Escape")).toBe(true);
  expect(draft.textContent).toBe(original);
  expect(document.activeElement).toBe(find('[data-act="start"]'));
});

test("apply keeps each decision in the draft and Undo works after returning", () => {
  const { click, show, draft } = mount();
  const original = draft.textContent;
  click("start");
  press("m");
  press("r");
  press(" ");
  expect(press("Enter")).toBe(true);
  expect(press("Enter", { repeat: true })).toBe(true);
  expect(draft.textContent).toContain("[[PERSON_");
  expect(draft.textContent).toContain("[EMAIL]");
  expect(draft.textContent).toContain("415-555-0123");
  show("pdf");
  show("practice");
  click("undo");
  expect(draft.textContent).toBe(original);
});

test("clicking a highlight starts review at the selected detail", () => {
  const { click, draft } = mount();
  find('[data-detail="1"]').click();
  const redact = find('[data-choice="redact"]');
  redact.click();
  expect(draft.textContent).toContain("[EMAIL]");
  redact.click();
  click("next");
  redact.click();
  click("apply");
  expect(draft.textContent).toContain("[PERSON]");
  expect(draft.textContent).toContain("[PHONE]");
  expect(draft.textContent).not.toContain("Sarah Chen");
  expect(draft.textContent).not.toContain("[[");
});
