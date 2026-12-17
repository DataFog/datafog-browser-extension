// @vitest-environment happy-dom
/** Send blocking, intercepted primary actions, keyboard shortcuts, and paste tests. */

import { expect, test, vi } from "vitest";

import type { Request } from "./messages";
import {
  CLEAN,
  FOUND,
  SEND_PAGE,
  badge,
  choices,
  panelButton,
  pasteText,
  press,
  pressEnter,
  replacementReply,
  selectionReply,
  setupContentTest,
  type,
  watchSent,
} from "./content-test-helpers";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));

const { env, start, startBlocking, fromWorker } = setupContentTest(recordUsage);

test("lets a send through when blocking is off", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, blockSends: false, ...FOUND }
      : {},
  );
  await type(box, "jane@example.com");
  expect(pressEnter(box)).toBe(true);
});

test("holds repeated native sends until an explicit popup choice", async () => {
  const { box } = await startBlocking(() => FOUND);
  await type(box, "jane@example.com");

  expect(pressEnter(box)).toBe(false);
  expect(panelButton("send").hidden).toBe(true);

  const native = document.querySelector<HTMLButtonElement>("#go")!;
  native.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
  const panel = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLElement>(".panel")!;
  expect(panel.hidden).toBe(true);
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  expect(native.dispatchEvent(event)).toBe(false);
  expect(panel.hidden).toBe(false);
  expect(panelButton("pseudonymize").hidden).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1 and send");
  expect(panelButton("send").hidden).toBe(true);
});

test("quick double Enter does not send raw text before the scan answers", async () => {
  const { box, sent } = await startBlocking(() => FOUND);
  box.value = "jane@example.com";
  box.dispatchEvent(new Event("input"));

  expect(pressEnter(box)).toBe(false);
  expect(pressEnter(box)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent).not.toHaveBeenCalled();
  expect(panelButton("send").textContent).toBe("Send as is");
});

test("doesn't treat a held-down Enter as a second press", async () => {
  const { box } = await startBlocking(() => FOUND);
  await type(box, "jane@example.com");

  expect(pressEnter(box)).toBe(false);
  expect(pressEnter(box, true)).toBe(false);
});

test("sends after the scan when the text turns out clean", async () => {
  const { box, sent } = await startBlocking(() => CLEAN);
  box.value = "hello";
  box.dispatchEvent(new Event("input"));

  expect(pressEnter(box)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent).toHaveBeenCalledOnce();
});

test("warns after the scan when the text has a value", async () => {
  const { box, sent } = await startBlocking(() => FOUND);
  box.value = "jane@example.com";
  box.dispatchEvent(new Event("input"));

  pressEnter(box);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent).not.toHaveBeenCalled();
  expect(panelButton("send").hidden).toBe(true);
});

test("sends with the Send anyway button", async () => {
  const { box, sent } = await startBlocking(() => FOUND);
  await type(box, "jane@example.com");
  pressEnter(box);

  panelButton("send").click();

  expect(sent).toHaveBeenCalledOnce();
  expect(panelButton("send").hidden).toBe(true);
});

test("closing review does not authorize a native send", async () => {
  const { box, sent } = await startBlocking(() => FOUND);
  await type(box, "jane@example.com");
  expect(pressEnter(box)).toBe(false);
  await press("close");
  expect(pressEnter(box)).toBe(false);
  expect(sent).not.toHaveBeenCalled();
});

test("warns again once the text changes", async () => {
  const { box } = await startBlocking(() => FOUND);
  await type(box, "jane@example.com");
  pressEnter(box);

  await type(box, "jane@example.org");

  expect(pressEnter(box)).toBe(false);
});

test("stays held after a failed scan, until Send anyway", async () => {
  const { box, sent } = await startBlocking(() => ({
    error: "datafog_failed",
  }));
  await type(box, "jane@example.com");

  expect(pressEnter(box)).toBe(false);
  expect(pressEnter(box)).toBe(false);
  expect(pressEnter(box)).toBe(false);

  panelButton("send").click();
  expect(sent).toHaveBeenCalledOnce();
  expect(pressEnter(box)).toBe(true);
});

test("offers Send anyway when a scan never answers", async () => {
  const { box } = await startBlocking(() => new Promise<object>(() => {}));
  box.value = "hello";
  box.dispatchEvent(new Event("input"));

  pressEnter(box);
  expect(panelButton("send").hidden).toBe(true);
  await vi.advanceTimersByTimeAsync(3000);

  expect(badge().dot.className).toBe("dot failed");
  expect(panelButton("send").hidden).toBe(false);
});

test("popup has no redundant sidebar entry point or floating tab", async () => {
  await start(async () => ({}));
  expect(document.querySelector("datafog-tab")).toBeNull();
  badge().dot.click();
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".sidebar"),
  ).toBeNull();
});

test("intercepted primary waits for durable save and sends the applied current draft exactly once", async () => {
  let finish!: (value: unknown) => void;
  const box = await start(
    async (request) =>
      request.type === "apply"
        ? new Promise((done) => {
            finish = done;
          })
        : replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  await type(box, "jane@example.com");
  expect(pressEnter(box)).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1 and send");
  expect(pressEnter(box)).toBe(false);
  expect(sent).not.toHaveBeenCalled();
  expect(pressEnter(box, true)).toBe(false);
  panelButton("pseudonymize").click();
  finish(
    replacementReply({
      type: "apply",
      text: box.value,
      previewId: "exact",
    }),
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).toHaveBeenCalledOnce();
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector<HTMLElement>(".paste-toast")!.textContent,
  ).toContain("Masked 1 and sent");
});
test.each(["failed", "edited", "policy"])(
  "intercepted Replace never sends after a %s save outcome",
  async (outcome) => {
    let finish!: (value: unknown) => void;
    const box = await start(
      async (request) =>
        request.type === "apply"
          ? new Promise((done) => {
              finish = done;
            })
          : replacementReply(request),
      SEND_PAGE,
    );
    const sent = watchSent();
    await type(box, "jane@example.com");
    pressEnter(box);
    panelButton("pseudonymize").click();
    if (outcome === "edited") await type(box, "new draft");
    if (outcome === "policy") await fromWorker({ type: "recheck" });
    finish(
      outcome === "failed"
        ? { error: "write_failed" }
        : replacementReply({
            type: "apply",
            previewId: "exact",
            text: "jane@example.com",
          }),
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(sent).not.toHaveBeenCalled();
    expect(box.value).toBe(
      outcome === "edited" ? "new draft" : "jane@example.com",
    );
  },
);
test("proactive review Enter replaces without sending; IME and repeat do not activate primary", async () => {
  const box = await start(
    async (request) => replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  await type(box, "jane@example.com");
  badge().dot.click();
  box.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      isComposing: true,
      cancelable: true,
    }),
  );
  pressEnter(box, true);
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("jane@example.com");
  pressEnter(box);
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).not.toHaveBeenCalled();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector<HTMLElement>(".paste-toast")!.hidden).toBe(false);
  root.querySelector<HTMLButtonElement>(".toast-undo")!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("jane@example.com");
  expect(root.querySelector<HTMLElement>(".paste-toast")!.hidden).toBe(true);
  expect(sent).not.toHaveBeenCalled();
});
test("Escape closes interception without allowing raw send or replacing", async () => {
  const box = await start(
    async (request) => replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  await type(box, "jane@example.com");
  pressEnter(box);
  box.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    }),
  );
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector<HTMLElement>(".panel")!.hidden,
  ).toBe(true);
  document.querySelector<HTMLButtonElement>("#go")!.click();
  expect(sent).not.toHaveBeenCalled();
  expect(box.value).toBe("jane@example.com");
});

test("paste replacement is opt-in, uses the exact preview, offers Undo and never sends", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return replacementReply(request);
  }, SEND_PAGE);
  const sent = watchSent();
  await pasteText(box, "jane@example.com");
  expect(seen.some((request) => request.type === "apply")).toBe(false);
  await type(box, "");
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  await pasteText(box, "jane@example.com");
  expect(seen).toContainEqual({
    type: "pseudonymize",
    text: "jane@example.com",
    previewId: "exact",
  });
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).not.toHaveBeenCalled();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector<HTMLElement>(".paste-toast")!.hidden).toBe(false);
  expect(root.querySelector(".paste-toast")!.textContent).toContain(
    "Masked 1 · Undo",
  );
  root.querySelector<HTMLButtonElement>(".toast-undo")!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("jane@example.com");
  expect(sent).not.toHaveBeenCalled();
});
test("an edit supersedes an in-flight paste replacement without a toast or send", async () => {
  let finish!: (value: unknown) => void;
  const box = await start(
    async (request) =>
      request.type === "pseudonymize"
        ? new Promise((done) => {
            finish = done;
          })
        : replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  await pasteText(box, "jane@example.com");
  await type(box, "new draft");
  finish(replacementReply({ type: "pseudonymize", text: "jane@example.com" }));
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("new draft");
  expect(sent).not.toHaveBeenCalled();
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector<HTMLElement>(".paste-toast")!.hidden,
  ).toBe(true);
});

test("a provider paste handler registered before datafog cannot hide the pre-paste draft", async () => {
  const box = await start(
    async (request) => replacementReply(request),
    SEND_PAGE,
    true,
    () => {
      const editor = document.querySelector<HTMLTextAreaElement>("textarea")!;
      editor.addEventListener("paste", (event) => {
        event.preventDefault();
        editor.value = "jane@example.com";
        editor.dispatchEvent(new Event("input", { bubbles: true }));
      });
    },
  );
  const sent = watchSent();
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  const event = new Event("paste", { bubbles: true, cancelable: true });
  box.dispatchEvent(event);
  expect(event.defaultPrevented).toBe(true);
  await vi.advanceTimersByTimeAsync(10);
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).not.toHaveBeenCalled();
});

test("failed intercepted scan retains send intent through retry and confirmed replacement", async () => {
  let fail = true;
  const box = await start(
    async (request) =>
      request.type === "scan" && fail
        ? { error: "scan_failed" }
        : replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  await type(box, "jane@example.com");
  pressEnter(box);
  expect(panelButton("send").hidden).toBe(false);
  fail = false;
  document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLButtonElement>(".retry")!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1 and send");
  panelButton("pseudonymize").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).toHaveBeenCalledOnce();
});

test("popup checkbox Enter and composing primary Enter never dispatch replacement", async () => {
  const box = await start(
    async (request) => replacementReply(request),
    SEND_PAGE,
  );
  await type(box, "jane@example.com");
  badge().dot.click();
  const check = choices()[0];
  check.focus();
  check.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      bubbles: true,
      cancelable: true,
    }),
  );
  const primary = panelButton("pseudonymize");
  primary.focus();
  const ime = new KeyboardEvent("keydown", {
    key: "Enter",
    isComposing: true,
    bubbles: true,
    cancelable: true,
  });
  primary.dispatchEvent(ime);
  expect(ime.defaultPrevented).toBe(true);
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("jane@example.com");
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "pseudonymize" }),
  );
});

test("failed automatic paste save keeps original draft and offers no Undo toast", async () => {
  const box = await start(
    async (request) =>
      request.type === "pseudonymize"
        ? { error: "write_failed" }
        : replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  await pasteText(box, "jane@example.com");
  expect(box.value).toBe("jane@example.com");
  expect(sent).not.toHaveBeenCalled();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector<HTMLElement>(".paste-toast")!.hidden).toBe(true);
  expect(root.querySelector(".progress")!.textContent).toContain(
    "draft is unchanged",
  );
  expect(recordUsage.mock.calls).toEqual([["vault_error"]]);
});

test("mixed row choices apply one saved batch and one Undo restores both occurrences", async () => {
  const original = "jane@example.com john@example.com";
  let finish!: (value: unknown) => void;
  const box = await start(async (request) =>
    request.type === "apply"
      ? new Promise((done) => {
          finish = done;
        })
      : selectionReply(request),
  );
  await type(box, original);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root
    .querySelectorAll<HTMLInputElement>('li button[data-mode="redact"]')[1]
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(
    root
      .querySelectorAll<HTMLInputElement>('li button[data-mode="redact"]')[1]
      .getAttribute("aria-pressed") === "true",
  ).toBe(true);
  expect(root.activeElement).toBe(
    root.querySelectorAll<HTMLInputElement>('li button[data-mode="redact"]')[1],
  );
  panelButton("pseudonymize").click();
  expect(box.value).toBe(original);
  expect(root.querySelector<HTMLInputElement>(".seg button")!.disabled).toBe(
    true,
  );
  finish({
    applied: true,
    saved: true,
    replaced: 1,
    redacted: 1,
    text: "[[EMAIL_NEW]] [EMAIL]",
    edits: [
      { start: 0, end: 16, replacement: "[[EMAIL_NEW]]" },
      { start: 17, end: 33, replacement: "[EMAIL]" },
    ],
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("[[EMAIL_NEW]] [EMAIL]");
  expect(root.querySelector(".progress")!.textContent).toContain(
    "1 masked; 1 reversibly masked",
  );
  await press("undo");
  expect(box.value).toBe(original);
});

test("all skipped held findings only send unchanged on the explicit primary", async () => {
  const box = await start(
    async (request) => selectionReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  await type(box, "jane@example.com john@example.com");
  pressEnter(box);
  choices()[0].click();
  await vi.advanceTimersByTimeAsync(0);
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").textContent).toBe("Send as is");
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(recordUsage).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  panelButton("pseudonymize").click();
  expect(sent).toHaveBeenCalledOnce();
  expect(box.value).toBe("jane@example.com john@example.com");
  expect(recordUsage.mock.calls).toEqual([["automatic_finding_dismissed"]]);
  expect(chrome.runtime.sendMessage).not.toHaveBeenCalledWith(
    expect.objectContaining({ type: "apply" }),
  );
});

test("late row mode response cannot revive choices after editing the draft", async () => {
  let finish!: (value: unknown) => void;
  let pending!: Request;
  const box = await start(async (request) =>
    request.type === "select"
      ? new Promise((done) => {
          pending = request;
          finish = done;
        })
      : selectionReply(request),
  );
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root
    .querySelector<HTMLInputElement>('li button[data-mode="redact"]')!
    .click();
  await type(box, "jane@example.com john@example.com!");
  finish(selectionReply(pending));
  await vi.advanceTimersByTimeAsync(0);
  expect(
    root
      .querySelector<HTMLInputElement>('li button[data-mode="replace"]')!
      .getAttribute("aria-pressed") === "true",
  ).toBe(true);
  expect(box.value).toBe("jane@example.com john@example.com!");
});
