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
    activeRect: () =>
      DOMRect.fromRect({ x: 200, y: 340, width: 70, height: 16 }),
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
  expect(button("apply").querySelector("span")!.textContent).toBe("Apply 2");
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
  controls.render({ ...active, busy: true });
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
  controls.render({ kind: "idle", selection: true, shortcuts: true });
  expect(element(".choices").hidden).toBe(true);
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
  expect(element(".footer").hidden).toBe(true);
});

test("follows the detail and moves controls out of the way of the site's send button", async () => {
  const { controls, box, composer, element } = mount();
  vi.spyOn(box, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 300, width: 700, height: 180 }),
  );
  vi.spyOn(composer, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 300, width: 700, height: 120 }),
  );
  const dock = element(".dock");
  const footer = element(".footer");
  for (const row of [dock, footer]) {
    Object.defineProperties(row, {
      offsetWidth: { value: 360 },
      offsetHeight: { value: 44 },
    });
  }
  await new Promise(requestAnimationFrame);
  expect(dock.style.left).toBe("100px");
  expect(dock.style.top).toBe("244px");
  expect(footer.style.top).toBe("432px");
  const send = document.createElement("button");
  box.append(send);
  vi.spyOn(send, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 590, y: 435, width: 46, height: 36 }),
  );
  controls.reposition();
  await new Promise(requestAnimationFrame);
  expect(footer.style.top).toBe("488px");
});
