// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { InlineControls, type InlineState } from "./inline-controls";

const active = {
  kind: "active",
  index: 0,
  total: 3,
  entityType: "PERSON",
  action: "replace",
  count: 3,
  shortcuts: true,
} satisfies InlineState;

let mounted: InlineControls;
function mount() {
  const actions = {
    selection: vi.fn(),
    choose: vi.fn(),
    move: vi.fn(),
    exit: vi.fn(),
    apply: vi.fn(),
    flag: vi.fn(),
    undo: vi.fn(),
    tooltip: vi.fn(
      (
        _mask: HTMLButtonElement,
        _redact: HTMLButtonElement,
        _root: ShadowRoot,
      ) => {},
    ),
  };
  const controls = new InlineControls(actions);
  mounted = controls;
  const root = actions.tooltip.mock.calls[0][2];
  const element = (selector: string) =>
    root.querySelector<HTMLElement>(selector)!;
  const button = (name: string) =>
    root.querySelector<HTMLButtonElement>(`[data-act="${name}"]`)!;
  const box = document.createElement("form");
  const composer = document.createElement("textarea");
  box.append(composer);
  document.body.append(box);
  controls.attach(composer, box);
  controls.render(active);
  return { controls, actions, root, element, button, box, composer };
}

afterEach(() => {
  mounted.destroy();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

test("stable actions retain editor focus and follow per-detail decisions", () => {
  const { controls, actions, element, button, composer } = mount();
  const [mask, redact, root] = actions.tooltip.mock.calls[0];
  expect(controls.owns(root.host)).toBe(true);
  expect(controls.owns(composer)).toBe(false);
  expect(element(".meta b").textContent).toBe("Name");
  expect(element(".meta span").textContent).toBe("1 / 3");
  expect(mask.getAttribute("aria-pressed")).toBe("true");
  expect(mask.getAttribute("aria-keyshortcuts")).toBe("M");
  composer.focus();
  const press = new PointerEvent("pointerdown", {
    cancelable: true,
    bubbles: true,
  });
  redact.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  redact.click();
  expect(actions.choose).toHaveBeenCalledWith("redact");
  controls.render({ ...active, index: 1, action: "redact", count: 2 });
  expect(actions.tooltip).toHaveBeenCalledTimes(1);
  expect(redact.getAttribute("aria-pressed")).toBe("true");
  expect(mask.getAttribute("aria-pressed")).toBe("false");
  expect(element(".meta span").textContent).toBe("2 / 3");
  expect(button("apply").querySelector("span")!.textContent).toBe("Apply");
  expect(button("apply").querySelector("kbd")!.textContent).toBe("Enter");
  expect(button("prev").title).toBe("Previous detail (Shift + Tab)");
  expect(button("next").title).toBe("Next detail (Tab)");
  button("prev").click();
  button("next").click();
  expect(actions.move.mock.calls).toEqual([[-1], [1]]);
  expect(document.activeElement).toBe(composer);
});

test("disabled shortcuts hide hints and preserve mouse controls, busy state stops duplicate Apply", () => {
  const { controls, actions, root, button, element } = mount();
  controls.render({
    ...active,
    shortcuts: false,
    maskOnly: true,
    action: "redact",
  });
  expect(root.querySelector("[aria-keyshortcuts]")).toBeNull();
  expect(button("prev").title).toBe("Previous detail");
  expect(button("next").title).toBe("Next detail");
  expect([...root.querySelectorAll("kbd")].every((key) => key.hidden)).toBe(
    true,
  );
  expect(actions.tooltip.mock.calls[0][0].disabled).toBe(true);
  element("[data-choice=keep]").click();
  expect(actions.choose).toHaveBeenCalledWith("keep");
  controls.render({ ...active, pending: true });
  expect(button("apply").disabled).toBe(true);
  expect(button("apply").querySelector("span")!.textContent).toBe("Updating…");
  expect(button("next").disabled).toBe(false);
  expect(actions.tooltip.mock.calls[0][0].disabled).toBe(false);
  controls.render({ ...active, pending: true, busy: true });
  expect(button("next").disabled).toBe(true);
  expect(button("exit").disabled).toBe(false);
  controls.render({ ...active, busy: true });
  expect(button("exit").disabled).toBe(true);
  expect(button("apply").disabled).toBe(true);
  controls.render({ ...active, error: "Try again" });
  expect(element(".error").textContent).toBe("Try again");
  button("apply").click();
  expect(actions.apply).toHaveBeenCalledTimes(1);
  const held = new KeyboardEvent("keydown", {
    key: "Enter",
    repeat: true,
    bubbles: true,
    cancelable: true,
  });
  button("apply").dispatchEvent(held);
  expect(held.defaultPrevented).toBe(true);
});

test("manual selection, flagging, Done, and Undo reflect the current draft only", () => {
  const { controls, actions, element, button } = mount();
  controls.render({
    kind: "idle",
    selection: { text: "Ann", start: 0, end: 3 },
    shortcuts: true,
  });
  expect(element(".review").hidden).toBe(true);
  button("manual").click();
  expect(actions.selection).toHaveBeenCalledOnce();
  controls.render({ ...active, manual: true, count: 1 });
  expect(element(".meta b").textContent).toBe("Manual");
  element("input").click();
  expect(actions.flag).toHaveBeenCalledWith(true);
  element("label").click();
  expect(actions.flag).toHaveBeenLastCalledWith(false);
  controls.render({ ...active, count: 0, action: "keep" });
  expect(element("label").hidden).toBe(true);
  expect(element("[data-act=apply] span").textContent).toBe("Done");
  controls.render({ kind: "done", protected: 0, kept: 3 });
  expect(button("undo").hidden).toBe(true);
  controls.render({ kind: "done", protected: 2, kept: 1 });
  expect(element(".toast span").textContent).toBe("2 protected · 1 kept");
  button("undo").click();
  expect(actions.undo).toHaveBeenCalledOnce();
  controls.render({ kind: "hidden" });
  expect(element(".dock").hidden).toBe(true);
  expect(element(".review").hidden).toBe(true);
});

test("unreviewed details start without any choice selected", () => {
  const { controls, root, element, button } = mount();
  controls.render({ ...active, action: undefined, count: 0 });
  expect(root.querySelector("[aria-pressed=true]")).toBeNull();
  expect(element(".sr").textContent).toContain("unreviewed");
  expect(button("apply").querySelector("span")!.textContent).toBe("Done");
  expect(button("prev").getAttribute("aria-label")).toBe("Previous detail");
  expect(button("next").getAttribute("aria-label")).toBe("Next detail");
});

test("a single toolbar stays centered above the composer, falling below only if necessary", async () => {
  const { controls, box, element, button } = mount();
  const bounds = vi
    .spyOn(box, "getBoundingClientRect")
    .mockReturnValue(
      DOMRect.fromRect({ x: 100, y: 300, width: 700, height: 180 }),
    );
  const dock = element(".dock");
  expect(dock.contains(element(".choices"))).toBe(true);
  expect(dock.contains(button("apply"))).toBe(true);
  Object.defineProperties(dock, {
    offsetWidth: { value: 360 },
    offsetHeight: { value: 44 },
  });
  await new Promise(requestAnimationFrame);
  expect(dock.style.left).toBe("270px");
  expect(dock.style.top).toBe("244px");
  controls.render({
    ...active,
    index: 2,
    action: "redact",
    entityType: "CREDENTIAL_URI",
  });
  await new Promise(requestAnimationFrame);
  expect(dock.style.left).toBe("270px");
  expect(dock.style.top).toBe("244px");
  bounds.mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 20, width: 700, height: 180 }),
  );
  controls.reposition();
  await new Promise(requestAnimationFrame);
  expect(dock.style.left).toBe("270px");
  expect(dock.style.top).toBe("212px");
});

/**
 * Where one selected line is on screen.
 *
 * @param y Its top.
 * @returns Its box.
 */
function lineAt(y: number): DOMRect {
  return DOMRect.fromRect({ x: 500, y, width: 40, height: 20 });
}

test("Mask selection sits under the selected text, clear of the site's menu above it", async () => {
  const { controls, box, element } = mount();
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 300, width: 700, height: 180 }),
  );
  const lines = vi.spyOn(HTMLElement.prototype, "getClientRects");
  const dock = element(".dock");
  Object.defineProperties(dock, {
    offsetWidth: { value: 120 },
    offsetHeight: { value: 34 },
  });
  const idle: InlineState = {
    kind: "idle",
    selection: { text: "Ann", start: 0, end: 3 },
    shortcuts: true,
  };
  // @ts-expect-error A plain array stands in for the browser's list
  lines.mockReturnValue([lineAt(400), lineAt(420)]);
  controls.render(idle);
  await new Promise(requestAnimationFrame);
  expect([dock.style.left, dock.style.top]).toEqual(["460px", "446px"]);

  // The last line is scrolled out of the chat box
  // @ts-expect-error A plain array stands in for the browser's list
  lines.mockReturnValue([lineAt(400), lineAt(490)]);
  controls.reposition();
  await new Promise(requestAnimationFrame);
  expect(dock.style.top).toBe("426px");

  // No room under the line, so beside it rather than above it
  vi.stubGlobal("innerHeight", 450);
  controls.reposition();
  await new Promise(requestAnimationFrame);
  expect([dock.style.left, dock.style.top]).toEqual(["546px", "400px"]);
  vi.unstubAllGlobals();

  controls.render(active);
  await new Promise(requestAnimationFrame);
  expect([dock.style.left, dock.style.top]).toEqual(["390px", "254px"]);
});
