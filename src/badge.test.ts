// @vitest-environment happy-dom
/**
 * Where the badge sits relative to the part of the chat box on screen, in
 * happy-dom's 1024 by 768 viewport.
 */

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { Badge, OFF_TITLE } from "./badge";
import { siteFor, type Site } from "./site";

/**
 * Give an element a fixed box, since happy-dom does no layout.
 *
 * @param element The element.
 * @param box Its box in viewport coordinates.
 */
function setBox(
  element: Element,
  box: { top: number; right: number; bottom: number; left: number },
): void {
  vi.spyOn(element, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({
      x: box.left,
      y: box.top,
      width: box.right - box.left,
      height: box.bottom - box.top,
    }),
  );
}

const mounted: Badge[] = [];

/**
 * Show a badge on a chat box inside a scrolling container.
 *
 * @returns The chat box, its container, and the badge's positioned wrapper.
 */
function mount(site?: Site): {
  badge: Badge;
  box: HTMLElement;
  scroller: HTMLElement;
  wrap: HTMLElement;
  undo: ReturnType<typeof vi.fn>;
} {
  document.body.innerHTML =
    '<div style="overflow-y: auto"><div contenteditable="true"></div></div>';
  const scroller = document.querySelector<HTMLElement>("div")!;
  const box = document.querySelector<HTMLElement>("[contenteditable]")!;
  const undo = vi.fn();
  const badge = new Badge(
    {
      pseudonymize: () => {},
      undo,
      redo: () => {},
      send: () => {},
    },
    site,
  );
  mounted.push(badge);
  badge.attach(box);
  const wrap = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLElement>(".wrap")!;
  return { badge, box, scroller, wrap, undo };
}

beforeEach(() => {
  // The badge's shadow root is closed; open it so the test can see it
  // oxlint-disable-next-line typescript/unbound-method -- called with this below
  const attach = Element.prototype.attachShadow;
  vi.spyOn(Element.prototype, "attachShadow").mockImplementation(function (
    this: Element,
    init: ShadowRootInit,
  ) {
    return attach.call(this, { ...init, mode: "open" });
  });
});

afterEach(() => {
  for (const badge of mounted.splice(0)) badge.destroy();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  document.documentElement.replaceChildren(
    document.createElement("head"),
    document.createElement("body"),
  );
});

test("sits beside the chat box when there's room", async () => {
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 400, right: 900, bottom: 452, left: 100 });

  badge.reposition();
  await new Promise(requestAnimationFrame);

  expect(wrap.style.left).toBe("964px");
  expect(wrap.style.top).toBe("452px");
});

test("is placed from the chat box alone, whatever the window's scrollbars", async () => {
  // Logged-out ChatGPT scrolls the whole page, with a 15px scrollbar
  vi.stubGlobal("innerWidth", 1039);
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 400, right: 900, bottom: 452, left: 100 });

  badge.reposition();
  await new Promise(requestAnimationFrame);

  expect(wrap.style.left).toBe("964px");
  expect(wrap.style.top).toBe("452px");
});

test("sits above the chat box when there's no room beside it", async () => {
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 400, right: 1012, bottom: 452, left: 100 });

  badge.reposition();
  await new Promise(requestAnimationFrame);

  expect(wrap.style.left).toBe("1004px");
  expect(wrap.style.top).toBe("392px");
});

test("stays on screen when the chat box fills the page", async () => {
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 0, right: 1012, bottom: 768, left: 100 });

  badge.reposition();
  await new Promise(requestAnimationFrame);

  expect(wrap.style.top).toBe("64px");
});

test.each([
  { host: "chatgpt.com", size: "56px", radius: "50%" },
  { host: "claude.ai", size: "44px", radius: "14px" },
  { host: "gemini.google.com", size: "64px", radius: "50%" },
  { host: "grok.com", size: "58px", radius: "50%" },
  { host: "chat.deepseek.com", size: "60px", radius: "24px" },
])(
  "keeps $host's size as the box grows and the window resizes",
  async ({ host, size, radius }) => {
    const { badge, box, scroller, wrap } = mount(siteFor(host));
    setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
    const sizes = [];
    for (const top of [420, 280, 100]) {
      setBox(box, { top, right: 800, bottom: 480, left: 100 });
      badge.reposition();
      await new Promise(requestAnimationFrame);
      sizes.push(wrap.style.getPropertyValue("--size"));
    }
    window.dispatchEvent(new Event("resize"));
    await new Promise(requestAnimationFrame);
    sizes.push(wrap.style.getPropertyValue("--size"));

    expect(sizes).toEqual([size, size, size, size]);
    expect(wrap.style.getPropertyValue("--radius")).toBe(radius);
    expect(wrap.style.top).toBe("480px");
  },
);

test("hides when the chat box is off screen", async () => {
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 900, right: 900, bottom: 960, left: 100 });

  badge.reposition();
  await new Promise(requestAnimationFrame);

  expect(wrap.style.visibility).toBe("hidden");
});

test("keeps only Close in the popup header and shows a mask count for findings", () => {
  const { badge, wrap } = mount();
  const actions = wrap.querySelector<HTMLElement>(".actions")!;

  badge.show({ kind: "clean" });
  expect(actions.hidden).toBe(false);

  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  expect(actions.hidden).toBe(false);
  expect(actions.querySelector(".pseudonymize")!.textContent).toBe("Mask 1");
  expect(wrap.querySelector(".more")).toBeNull();
  expect(wrap.querySelector(".dismiss")).toBeNull();
  expect(wrap.querySelector(".sidebar")).toBeNull();
  expect(
    wrap.querySelector(".head")!.lastElementChild!.classList.contains("close"),
  ).toBe(true);
});

test("shows the header's controls for all values only with two or more", () => {
  const { badge, wrap } = mount();
  const head = wrap.querySelector<HTMLElement>(".bulk")!;
  const row = { original: "jane@example.com", marker: "[EMAIL]" };
  badge.show({ kind: "found", counts: { EMAIL: 2 } });
  badge.preview([row, row]);
  expect(head.hidden).toBe(true);
  expect(wrap.querySelectorAll(".preview li")).toHaveLength(1);
  expect(wrap.querySelector(".repeat")!.textContent).toBe("×2");
  expect(wrap.querySelector(".pseudonymize")!.textContent).toBe("Mask 2");
  badge.preview([row, { ...row, original: "second", kept: true }]);
  expect(head.hidden).toBe(false);
  expect(head.querySelector("[aria-pressed=true]")).toBeNull();
  expect(head.textContent).toContain("Redact doesn’t.");
});

test("the count names the affected details and only a held send offers to send", () => {
  const { badge, wrap } = mount();
  const primary = wrap.querySelector<HTMLButtonElement>(".pseudonymize")!;
  const row = { original: "jane@example.com", marker: "[EMAIL]" };
  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  badge.preview([row]);
  expect(primary.getAttribute("aria-label")).toBe("Mask 1 detail");
  badge.holdSend("Review before sending");
  expect(primary.getAttribute("aria-label")).toBe("Mask 1 detail and send");
  badge.preview([{ ...row, kept: true }]);
  expect(primary.hasAttribute("aria-label")).toBe(false);
  expect(primary.textContent).toBe("Send as is");
  badge.holdSend(null);
  expect(primary.textContent).toBe("Close (no changes)");
  expect(primary.disabled).toBe(false);
  expect(badge.keyboard(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(
    true,
  );
  expect(wrap.querySelector<HTMLElement>(".panel")!.hidden).toBe(true);
  expect(wrap.getRootNode()).toHaveProperty(
    "activeElement",
    wrap.querySelector(".dot"),
  );
});

test("groups more than six distinct values by type and puts additions last", () => {
  const { badge, wrap } = mount();
  const rows = Array.from({ length: 6 }, (_, i) => ({
    entityType: i % 2 ? "EMAIL" : "PHONE",
    original: String(i),
    marker: "[VALUE]",
  }));
  badge.preview([...rows, rows[0]]);
  const labels = () =>
    Array.from(
      wrap.querySelectorAll(".preview .type"),
      (el) => el.textContent,
    ).filter(Boolean);
  expect(labels()).toHaveLength(6);
  badge.preview([
    { original: "Acme", marker: "[CUSTOM]", added: "Acme" },
    ...rows,
  ]);
  expect(labels()).toEqual(["Email address", "Phone number", "Added by you"]);
  expect(
    wrap.querySelector(".preview li:last-child .original")!.textContent,
  ).toBe("Acme");
});

test.each([
  {
    name: "clamps a narrow viewport and opens below a badge near the top",
    width: 333,
    height: 533,
    dot: { top: 51, right: 254, bottom: 75, left: 230 },
    left: "8px",
    top: "83px",
  },
  {
    name: "keeps the popup aligned above the badge when there is room",
    width: 1024,
    height: 768,
    dot: { top: 414, right: 932, bottom: 438, left: 908 },
    left: "626px",
    top: "218px",
  },
])("$name", ({ width, height, dot, left, top }) => {
  vi.stubGlobal("innerWidth", width);
  vi.stubGlobal("innerHeight", height);
  const { badge, box, scroller, wrap } = mount();
  setBox(scroller, { top: 0, right: width, bottom: height, left: 0 });
  setBox(box, { top: 100, right: width - 12, bottom: 200, left: 20 });
  const button = wrap.querySelector<HTMLButtonElement>(".dot")!;
  const panel = wrap.querySelector<HTMLElement>(".panel")!;
  setBox(button, dot);
  setBox(panel, { top: 0, right: 306, bottom: 188, left: 0 });
  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  const badgeLeft = wrap.style.left;

  button.click();

  expect(panel.hidden).toBe(false);
  expect(panel.style.left).toBe(left);
  expect(panel.style.top).toBe(top);
  expect(wrap.style.left).toBe(badgeLeft);
});

test("greys out while checking is off without an extra sidebar shortcut", () => {
  const { badge, wrap } = mount();
  const dot = wrap.querySelector<HTMLButtonElement>(".dot")!;
  const panel = wrap.querySelector<HTMLElement>(".panel")!;

  badge.show({ kind: "off" });
  expect(wrap.hidden).toBe(false);
  expect(dot.className).toBe("dot off");
  expect(dot.title).toBe(OFF_TITLE);

  dot.click();
  expect(panel.hidden).toBe(false);
  expect(wrap.querySelector(".sidebar")).toBeNull();
  expect(dot.className).toBe("dot off");
});

test("hover and keyboard focus explain status without opening actions; Escape returns focus", () => {
  const { badge, wrap } = mount();
  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  const dot = wrap.querySelector<HTMLButtonElement>(".dot")!;
  const tooltip = wrap.querySelector<HTMLElement>(".tooltip")!;
  const panel = wrap.querySelector<HTMLElement>(".panel")!;
  dot.dispatchEvent(new Event("mouseenter"));
  expect(tooltip.hidden).toBe(false);
  expect(panel.hidden).toBe(true);
  dot.dispatchEvent(new Event("mouseleave"));
  dot.focus();
  expect(tooltip.hidden).toBe(false);
  dot.click();
  expect(panel.hidden).toBe(false);
  expect(tooltip.hidden).toBe(true);
  const close = wrap.querySelector<HTMLButtonElement>(".close")!;
  close.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  expect(panel.hidden).toBe(true);
  expect(dot.getRootNode()).toHaveProperty("activeElement", dot);
});

test("an empty draft's popup says Ready, except beside a file warning", () => {
  const { badge, wrap } = mount();
  const heading = wrap.querySelector("h2")!;
  badge.show({ kind: "idle" });
  wrap.querySelector<HTMLButtonElement>(".dot")!.click();
  expect(wrap.querySelector<HTMLElement>(".panel")!.hidden).toBe(false);
  expect(heading.textContent).toBe("Ready");
  badge.warnFiles(true);
  expect(heading.textContent).toBe("");
  badge.warnFiles(false);
  expect(heading.textContent).toBe("Ready");
  badge.show({ kind: "clean" });
  expect(heading.textContent).toBe("Nothing found");
});

test("a re-check keeps the last result in view, and clean differs from idle", () => {
  const { badge, wrap } = mount();
  const dot = wrap.querySelector<HTMLButtonElement>(".dot")!;

  badge.show({ kind: "idle" });
  expect(dot.querySelector(".ok")).toBeNull();
  badge.show({ kind: "checking" });
  // A first check starts from the mark; the dots fade in later
  expect(dot.dataset.previous).toBeUndefined();
  expect(dot.querySelector(".mark")).not.toBeNull();

  badge.show({ kind: "clean" });
  expect(dot.querySelector(".ok")).not.toBeNull();
  expect(dot.title).toBe("Checked · nothing found");

  badge.show({ kind: "found", counts: { EMAIL: 2 } });
  expect(dot.title).toBe("2 details found · click to review");
  badge.show({ kind: "checking" });
  badge.show({ kind: "checking" });
  expect(dot.dataset.previous).toBe("found");
  expect(dot.querySelector(".count")!.textContent).toBe("2");
  // Its actions stay in place but wait for the result
  const replace = wrap.querySelector<HTMLButtonElement>(".pseudonymize")!;
  expect(replace.hidden).toBe(false);
  expect(replace.disabled).toBe(true);

  badge.show({ kind: "found", counts: { EMAIL: 3 } });
  expect(dot.dataset.previous).toBeUndefined();
  expect(replace.disabled).toBe(false);
});

test("an open popup leaves the Undo toast unobstructed above the circle", () => {
  const { badge, wrap, box, scroller } = mount();
  setBox(scroller, { top: 0, right: 1024, bottom: 768, left: 0 });
  setBox(box, { top: 0, right: 800, bottom: 240, left: 100 });
  const dot = wrap.querySelector<HTMLButtonElement>(".dot")!;
  const panel = wrap.querySelector<HTMLElement>(".panel")!;
  const toast = wrap.querySelector<HTMLElement>(".paste-toast")!;
  setBox(dot, { top: 180, bottom: 236, left: 808, right: 864 });
  setBox(panel, { top: 0, bottom: 127, left: 0, right: 320 });
  setBox(toast, { top: 138, bottom: 177, left: 678, right: 864 });
  badge.show({ kind: "found", counts: { EMAIL: 2 } });
  dot.click();
  badge.offer({ undo: true, redo: false });
  badge.replaced(2);
  expect(toast.hidden).toBe(false);
  expect(panel.hidden).toBe(false);
  // With no room above the toast, the popup moves below the circle.
  expect(panel.style.top).toBe("244px");
});

test("the Undo toast closes from its button without undoing", () => {
  const { badge, wrap, undo } = mount();
  const toast = wrap.querySelector<HTMLElement>(".paste-toast")!;
  badge.offer({ undo: true, redo: false });
  badge.replaced(2);
  expect(toast.hidden).toBe(false);
  toast.querySelector<HTMLButtonElement>(".toast-close")!.click();
  expect(toast.hidden).toBe(true);
  expect(undo).not.toHaveBeenCalled();
});

test("the Undo toast closes itself, waiting while it's pointed at", () => {
  vi.useFakeTimers();
  const { badge, wrap } = mount();
  const toast = wrap.querySelector<HTMLElement>(".paste-toast")!;
  badge.offer({ undo: true, redo: false });
  badge.replaced(1);
  vi.advanceTimersByTime(4000);
  // A newer message gets its full time
  badge.replaced(2);
  vi.advanceTimersByTime(4999);
  expect(toast.hidden).toBe(false);
  toast.dispatchEvent(new Event("mouseenter"));
  vi.advanceTimersByTime(20000);
  expect(toast.hidden).toBe(false);
  toast.dispatchEvent(new Event("mouseleave"));
  vi.advanceTimersByTime(4999);
  expect(toast.hidden).toBe(false);
  vi.advanceTimersByTime(1);
  expect(toast.hidden).toBe(true);
});

test("the Undo toast stays while its buttons have keyboard focus", () => {
  vi.useFakeTimers();
  const { badge, wrap } = mount();
  const toast = wrap.querySelector<HTMLElement>(".paste-toast")!;
  badge.offer({ undo: true, redo: false });
  badge.replaced(1);
  const close = toast.querySelector<HTMLButtonElement>(".toast-close")!;
  close.focus();
  vi.advanceTimersByTime(20000);
  expect(toast.hidden).toBe(false);
  close.blur();
  vi.advanceTimersByTime(5000);
  expect(toast.hidden).toBe(true);
});

test("transparent space around the circle and Undo toast lets provider controls receive clicks", () => {
  const { badge, wrap } = mount();
  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  badge.offer({ undo: true, redo: false });
  badge.replaced(1);
  expect(getComputedStyle(wrap).pointerEvents).toBe("none");
  for (const selector of [".dot", ".panel", ".paste-toast"])
    expect(getComputedStyle(wrap.querySelector(selector)!).pointerEvents).toBe(
      "auto",
    );
});

test("destroy removes global listeners, cancels pending frames, closes popup, and unfollows theme", () => {
  const removeListener = vi.fn();
  const addListener = vi.fn();
  vi.stubGlobal("chrome", {
    storage: {
      local: { get: vi.fn(async () => ({})) },
      onChanged: { addListener, removeListener },
    },
  });
  const raf = vi.spyOn(globalThis, "requestAnimationFrame").mockReturnValue(42);
  const cancel = vi
    .spyOn(globalThis, "cancelAnimationFrame")
    .mockImplementation(() => {});
  const { badge, wrap } = mount();
  badge.show({ kind: "found", counts: { EMAIL: 1 } });
  wrap.querySelector<HTMLButtonElement>(".dot")!.click();
  expect(badge.surface).toBe("popup");

  badge.reposition();
  expect(raf).toHaveBeenCalledOnce();
  raf.mockClear();

  badge.destroy();

  expect(cancel).toHaveBeenCalledWith(42);
  expect(document.querySelector("datafog-badge")).toBeNull();
  expect(badge.keyboard(new KeyboardEvent("keydown", { key: "Escape" }))).toBe(
    false,
  );
  expect(badge.keyboard(new KeyboardEvent("keydown", { key: "Enter" }))).toBe(
    false,
  );

  window.dispatchEvent(new Event("resize"));
  window.dispatchEvent(new Event("scroll"));
  badge.reposition();
  expect(raf).not.toHaveBeenCalled();

  expect(addListener).toHaveBeenCalledOnce();
  expect(removeListener).toHaveBeenCalledWith(addListener.mock.calls[0][0]);
});

test("keeps Always flag checked and added count in title across preview updates", () => {
  const { badge, wrap } = mount();
  const items = [
    {
      original: "orchid",
      marker: "[[CUSTOM_A]]",
      added: "orchid",
    },
  ];
  badge.show({ kind: "found", counts: { CUSTOM: 1 } });
  badge.preview(items);

  const box = wrap.querySelector<HTMLInputElement>(".flagopt input")!;
  box.click();
  expect(box.checked).toBe(true);
  expect(badge.flags()).toEqual(["orchid"]);

  badge.preview(items);
  badge.show({ kind: "found", counts: { CUSTOM: 1 } });

  expect(wrap.querySelector<HTMLInputElement>(".flagopt input")!.checked).toBe(
    true,
  );
  expect(wrap.querySelector("h2")!.textContent).toBe("1 detail added by you");
});
