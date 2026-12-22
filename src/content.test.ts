// @vitest-environment happy-dom
/**
 * The content script's badge when the service worker answers, fails, or is
 * gone, plus notices, retirement, and composer rebinding.
 */

import { expect, test, vi } from "vitest";

import { OFF_TITLE } from "./badge";
import type { Request } from "./messages";
import { MODEL_DOWN, VAULT_DOWN, VAULT_DOWN_REASON } from "./notices";
import {
  CLEAN,
  PAGE,
  SEND_PAGE,
  badge,
  panelButton,
  pasteText,
  pressEnter,
  replacementReply,
  setupContentTest,
  type,
  watchSent,
  type StorageListener,
  type TabListener,
} from "./content-test-helpers";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));

const { env, setChecking, start, startBlocking, fromWorker } =
  setupContentTest(recordUsage);

test("shows the count when the scan succeeds", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: { EMAIL: 1 } }
      : {},
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot found");
  expect(badge().dot.textContent).toBe("1");
});

test("shows a failure, not checking, when the scan errors", async () => {
  const box = await start(async (request) =>
    request.type === "scan" ? { error: "datafog_failed" } : {},
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot failed");
  expect(badge().dot.textContent).toBe("!");
  expect(badge().title).toBe("datafog couldn't check this text");
  expect(recordUsage).not.toHaveBeenCalled();
});

test("asks for a page reload when the extension was updated", async () => {
  const box = await start(async (request) => {
    if (request.type === "scan")
      throw new Error("Extension context invalidated");
    return {};
  });
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot failed");
  expect(badge().title).toBe("datafog was updated");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".note")!.textContent).toBe(
    "Reload this page to keep checking this chat box.",
  );
});

test("preserves the draft and offers retry when Redact errors", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: { EMAIL: 1 } }
      : request.type === "apply"
        ? { error: "review_conflict" }
        : {},
  );
  await type(box, "jane@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root.querySelector<HTMLButtonElement>(".pseudonymize")!.click();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelector(".progress")!.textContent).toContain(
    "draft is unchanged",
  );
  expect(root.querySelector<HTMLButtonElement>(".pseudonymize")!.disabled).toBe(
    false,
  );
  expect(box.value).toBe("jane@example.com");
});

test("watches the visible chat box, not one a page change left hidden", async () => {
  const box = await start(
    async (request) =>
      request.type === "scan"
        ? { seq: request.seq, enabled: true, counts: { EMAIL: 1 } }
        : {},
    `<div style="display: none">${PAGE}</div>${PAGE}`,
  );
  await type(box, "jane@example.com");
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith(
    expect.objectContaining({ type: "scan", text: "jane@example.com" }),
  );
  expect(badge().dot.className).toBe("dot found");
});

test("returns to the logo when the editor clears the text without an input event", async () => {
  await start(
    async (request) =>
      request.type === "scan"
        ? { seq: request.seq, enabled: true, counts: { EMAIL: 1 } }
        : {},
    '<form><div id="prompt-textarea" contenteditable="true"><p>jane@example.com</p></div></form>',
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  expect(badge().dot.className).toBe("dot found");

  // As ChatGPT does for Ctrl+A then Backspace: the DOM changes, no input event
  box.replaceChildren(document.createElement("p"));
  await vi.advanceTimersByTimeAsync(400);

  expect(badge().dot.className).toBe("dot idle");
});

test("shows the failure code, so it can be reported", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { error: "review.overlapping_findings (review_conflict)" }
      : {},
  );
  await type(box, "jane@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".note")!.textContent).toBe(
    "Reload the page to try again. Error code: review.overlapping_findings (review_conflict)",
  );
});

test("offers ways to report a failure, but not an update", async () => {
  let code = "review_conflict";
  const box = await start(async (request) =>
    request.type === "scan" ? { error: code } : {},
  );
  await type(box, "jane@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const report = root.querySelector<HTMLElement>(".report")!;
  const links = report.querySelectorAll("a");
  expect(report.hidden).toBe(false);
  expect([...links].map((link) => link.href)).toEqual([
    "mailto:help@datafog.ai",
  ]);
  expect(report.textContent).toContain("Report this problem to");

  code = "extension_reloaded";
  await type(box, "jane@example.org");
  expect(report.hidden).toBe(true);
});

test("shows pulsing dots until the scan answers", async () => {
  const answers: (() => void)[] = [];
  const box = await start((request) =>
    request.type === "scan"
      ? new Promise((resolve) => {
          answers.push(() =>
            resolve({ seq: request.seq, enabled: true, counts: {} }),
          );
        })
      : Promise.resolve({}),
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot checking");
  expect(badge().dot.querySelectorAll(".dots i")).toHaveLength(3);

  answers.forEach((answer) => answer());
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.querySelector(".dots")).toBeNull();
});

test("shows the dots from the keystroke, before the scan starts", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: {} }
      : {},
  );
  await type(box, "hello");
  expect(badge().dot.className).toBe("dot clean");

  box.value = "hello there";
  box.dispatchEvent(new Event("input"));
  expect(badge().dot.className).toBe("dot checking");
  await vi.advanceTimersByTimeAsync(400);
  expect(badge().dot.className).toBe("dot clean");
});

test("shows the dots over a red count while typing, then the new count", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? {
          seq: request.seq,
          enabled: true,
          counts: request.text.includes("@") ? { EMAIL: 1 } : {},
        }
      : {},
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot found");

  box.value = "jane@example.com and";
  box.dispatchEvent(new Event("input"));
  expect(badge().dot.className).toBe("dot checking");
  expect(badge().dot.querySelectorAll(".dots i")).toHaveLength(3);
  await vi.advanceTimersByTimeAsync(400);
  expect(badge().dot.className).toBe("dot found");
  expect(badge().dot.textContent).toBe("1");
});

test("settles when the text changes back before the scan", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: {} }
      : {},
  );
  await type(box, "hello");
  box.value = "hello!";
  box.dispatchEvent(new Event("input"));
  box.value = "hello";
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  expect(badge().dot.className).toBe("dot clean");
});

test("ignores an answer about text that has since changed", async () => {
  const answers: (() => void)[] = [];
  const box = await start((request) =>
    request.type === "scan"
      ? new Promise((resolve) => {
          answers.push(() =>
            resolve({ seq: request.seq, enabled: true, counts: {} }),
          );
        })
      : Promise.resolve({}),
  );
  await type(box, "hello");
  box.value = "hello there";
  box.dispatchEvent(new Event("input"));
  answers[0]();
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot checking");
});

test("rechecks unchanged drafts on committed behavior and rule changes", async () => {
  let flagged = 0;
  let scans = 0;
  const box = await start(async (request) => {
    if (request.type !== "scan") return {};
    scans++;
    return {
      seq: request.seq,
      enabled: true,
      counts: flagged ? { DENYLIST: flagged } : {},
    };
  });
  await type(box, "notes on Project Atlas");
  expect(badge().dot.className).toBe("dot clean");
  const before = scans;

  env.storageListener(
    {
      settings: {
        oldValue: { blockSends: false },
        newValue: { blockSends: true },
      },
    },
    "local",
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(scans).toBe(before + 1);

  flagged = 1;
  env.storageListener(
    {
      settings: {
        oldValue: { denylist: [] },
        newValue: { denylist: ["Project Atlas"] },
      },
    },
    "local",
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(scans).toBe(before + 2);
  expect(badge().dot.className).toBe("dot found");
  expect(badge().dot.textContent).toBe("1");
});

test("checks the chat box again when the service worker asks", async () => {
  let skipped = false;
  const box = await start(async (request) =>
    request.type === "scan"
      ? {
          seq: request.seq,
          enabled: true,
          counts: skipped ? {} : { PERSON: 1 },
        }
      : {},
  );
  await type(box, "met Ann today");
  expect(badge().dot.className).toBe("dot found");

  // Ann was just marked not sensitive in the side panel
  skipped = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot clean");
});

test("greys out the badge, and checks nothing, while checking is off", async () => {
  const sent: string[] = [];
  const box = await start(
    async (request) => {
      sent.push(request.type);
      return {};
    },
    PAGE,
    false,
  );
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot off");
  expect(badge().dot.title).toBe(OFF_TITLE);

  box.value = "jane@example.com";
  box.dispatchEvent(new Event("input"));
  expect(badge().dot.className).toBe("dot off");
  await vi.advanceTimersByTimeAsync(400);
  expect(badge().dot.className).toBe("dot off");
  expect(sent).not.toContain("scan");
});

test("greys out the badge and closes its panel as soon as checking is turned off", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: { EMAIL: 1 } }
      : {},
  );
  await type(box, "jane@example.com");
  badge().dot.click();
  const panel = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLElement>(".panel")!;
  expect(panel.hidden).toBe(false);

  await setChecking(false);
  expect(badge().dot.className).toBe("dot off");
  expect(panel.hidden).toBe(true);

  await setChecking(true);
  expect(badge().dot.className).toBe("dot found");
});

test("anchors the badge to the form, not the editor inside it", async () => {
  vi.spyOn(HTMLFormElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ x: 100, y: 400, width: 800, height: 52 }),
  );
  await start(async () => ({}));
  await vi.advanceTimersByTimeAsync(20);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const wrap = root.querySelector<HTMLElement>(".wrap")!;
  // Level with the form's bottom edge, at ChatGPT's fixed size
  expect(wrap.style.top).toBe("452px");
  expect(wrap.style.getPropertyValue("--size")).toBe("56px");
});

/** A value that couldn't be checked with the rest, at "88 Elm St". */
const SET_ASIDE = {
  enabled: true,
  counts: {},
  unresolved: [{ start: 8, end: 17, entityType: "ADDRESS" }],
};

/**
 * The rows listing values that couldn't be checked.
 *
 * @returns Each row's text.
 */
function unresolvedRows(): string[] {
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  return Array.from(
    root.querySelectorAll(".unresolved li"),
    (row) => row.textContent ?? "",
  );
}

test("lists a value that couldn't be checked, with the rest still found", async () => {
  const box = await start(async (request) =>
    request.type === "scan"
      ? {
          seq: request.seq,
          blockSends: false,
          enabled: true,
          counts: { EMAIL: 1 },
          unresolved: SET_ASIDE.unresolved,
        }
      : {},
  );
  await type(box, "Mail to 88 Elm St or jane@example.com");

  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".dot")!.textContent).toBe("2");
  expect(unresolvedRows()).toEqual(["Mailing address88 Elm St"]);
  expect(panelButton("pseudonymize").hidden).toBe(false);
});

test("holds a send when the only value couldn't be checked, until Send anyway", async () => {
  const { box, sent } = await startBlocking(() => SET_ASIDE);
  await type(box, "Mail to 88 Elm St today");

  expect(pressEnter(box)).toBe(false);
  expect(sent).not.toHaveBeenCalled();
  expect(panelButton("pseudonymize").textContent).toBe("Send as is");
  expect(unresolvedRows()).toHaveLength(1);

  panelButton("pseudonymize").click();
  expect(sent).toHaveBeenCalledOnce();
});

test("clears values that couldn't be checked once the text is clean", async () => {
  let response: object = SET_ASIDE;
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, blockSends: false, ...response }
      : {},
  );
  await type(box, "Mail to 88 Elm St today");
  expect(unresolvedRows()).toHaveLength(1);

  response = CLEAN;
  await type(box, "Mail me today");
  expect(unresolvedRows()).toEqual([]);
});

test("says up front that names and addresses aren't checked while the model is down", async () => {
  let down = true;
  const box = await start(async (request) =>
    request.type === "scan"
      ? {
          seq: request.seq,
          blockSends: false,
          enabled: true,
          counts: {},
          modelUnavailable: down,
        }
      : {},
  );
  await type(box, "Ann lives on Elm St");

  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const dot = root.querySelector(".dot")!;
  expect(dot.getAttribute("title")).toBe(`Nothing found · ${MODEL_DOWN.title}`);
  // A warning in place of the all-clear check
  expect(dot.querySelector(".warn")).not.toBeNull();
  expect(dot.querySelector(".ok")).toBeNull();
  // The popup opens to say so, with what still works
  expect(root.querySelector<HTMLElement>(".panel")!.hidden).toBe(false);
  expect(root.querySelector(".notice")!.textContent).toBe(
    MODEL_DOWN.title + MODEL_DOWN.body,
  );

  // Closed, it stays closed while the model is still down
  root.querySelector<HTMLButtonElement>(".close")!.click();
  await type(box, "Ann lives on Oak St");
  expect(root.querySelector<HTMLElement>(".panel")!.hidden).toBe(true);
  expect(root.querySelector(".notice")).not.toBeNull();

  // Back up, the warning goes
  down = false;
  await type(box, "Ann lives on Elm Rd");
  expect(root.querySelector(".notice")).toBeNull();
  expect(dot.querySelector(".warn")).toBeNull();
  expect(dot.querySelector(".ok")).not.toBeNull();
});

test("doesn't hold a send only because the model is down", async () => {
  const { box, sent } = await startBlocking(() => ({
    ...CLEAN,
    modelUnavailable: true,
  }));
  box.value = "Ann lives on Elm St";
  box.dispatchEvent(new Event("input"));

  expect(pressEnter(box)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent).toHaveBeenCalledOnce();
});

test("tells the offscreen document when the chat box is emptied", async () => {
  const { box } = await startBlocking(() => CLEAN);
  box.value = "Ann lives on Elm St";
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(1000);
  vi.mocked(chrome.runtime.sendMessage).mockClear();

  box.value = "";
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(1000);
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: "forget-draft",
  });
});

test("tells the offscreen document when a draft is sent", async () => {
  const { box, sent } = await startBlocking(() => CLEAN);
  box.value = "Ann lives on Elm St";
  box.dispatchEvent(new Event("input"));
  expect(pressEnter(box)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);

  expect(sent).toHaveBeenCalledOnce();
  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: "forget-draft",
  });
});

/**
 * Answer as the offscreen document does while the vault can't be reached:
 * every value masked for good, unless left out.
 *
 * @param request The request.
 * @returns The answer.
 */
function maskOnlyReply(request: Request): unknown {
  if (request.type === "apply")
    return {
      text: "my email is [EMAIL]",
      edits: [{ start: 12, end: 28, replacement: "[EMAIL]" }],
      applied: true,
      replaced: 0,
      redacted: 1,
      saved: false,
    };
  if (request.type !== "scan" && request.type !== "select") return {};
  return {
    seq: request.seq,
    enabled: true,
    counts: { EMAIL: 1 },
    blockSends: false,
    previewId: "mask-only",
    maskOnly: true,
    findings: [
      {
        start: 12,
        end: 28,
        original: "jane@example.com",
        entityType: "EMAIL",
        marker: "[EMAIL]",
        action: "redact",
        kept: false,
      },
    ],
  };
}

test("without the vault, the popup warns up front, Mask says why it's off, and Redact applies", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return maskOnlyReply(request);
  });
  await type(box, "my email is jane@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".notices")!.textContent).toContain(
    VAULT_DOWN.title,
  );
  expect(root.querySelector(".notices")!.textContent).toContain(
    VAULT_DOWN.body,
  );
  expect(root.querySelector<HTMLElement>(".dot")!.title).toBe(
    `1 detail found · ${VAULT_DOWN.title}`,
  );
  const reversible = root.querySelector<HTMLButtonElement>(
    'li button[data-mode="replace"]',
  )!;
  expect(reversible.disabled).toBe(true);
  expect(reversible.title).toBe(VAULT_DOWN_REASON);
  expect(reversible.getAttribute("aria-description")).toBe(VAULT_DOWN_REASON);
  expect(
    root.querySelector<HTMLButtonElement>('li button[data-mode="redact"]')!
      .title,
  ).toBe("");
  expect(
    root.querySelector<HTMLButtonElement>('li button[data-mode="redact"]')!
      .disabled,
  ).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Redact 1");
  expect(root.querySelector(".maskadd input")?.getAttribute("aria-label")).toBe(
    "Add text to redact",
  );
  panelButton("pseudonymize").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelector(".paste-toast")?.textContent).toContain(
    "Redacted 1",
  );
  expect(seen).toContainEqual(
    expect.objectContaining({ type: "apply", previewId: "mask-only" }),
  );
  expect(box.value).toBe("my email is [EMAIL]");
  expect(root.querySelector(".progress")!.textContent).toBe(
    "Applied. 1 redacted, 0 masked.",
  );
});

test("without the vault and the model, both warnings show and the bulk Mask button says why it's off", async () => {
  const email = {
    original: "jane@example.com",
    entityType: "EMAIL",
    marker: "[EMAIL]",
    action: "redact",
    kept: false,
  };
  const box = await start(async (request) =>
    request.type === "scan"
      ? {
          seq: request.seq,
          enabled: true,
          counts: { EMAIL: 2 },
          blockSends: false,
          previewId: "mask-only",
          maskOnly: true,
          modelUnavailable: true,
          findings: [
            { ...email, start: 12, end: 28 },
            { ...email, original: "john@example.com", start: 33, end: 49 },
          ],
        }
      : maskOnlyReply(request),
  );
  await type(box, "my email is jane@example.com and john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(
    [...root.querySelectorAll(".notice strong")].map(
      (title) => title.textContent,
    ),
  ).toEqual([VAULT_DOWN.title, MODEL_DOWN.title]);
  const all = root.querySelector<HTMLButtonElement>(
    '.bulk button[data-mode="replace"]',
  )!;
  expect(all.disabled).toBe(true);
  expect(all.title).toBe(VAULT_DOWN_REASON);
  expect(
    root.querySelector<HTMLButtonElement>('.bulk button[data-mode="redact"]')!
      .disabled,
  ).toBe(false);
});

test("without the vault, a paste isn't masked automatically", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return maskOnlyReply(request);
  });
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  await pasteText(box, "my email is jane@example.com");
  expect(
    seen.some(
      (request) => request.type === "pseudonymize" || request.type === "apply",
    ),
  ).toBe(false);
  expect(box.value).toBe("my email is jane@example.com");
});

test("retiring clears timers and detaches Chrome listeners, and onMessage catches errors", async () => {
  const removeMessage = vi.fn();
  const removeStorage = vi.fn();
  const seen: Request[] = [];
  await start(
    async (request) => {
      seen.push(request);
      return {};
    },
    "<div></div>",
    true,
    () => {
      Object.assign(chrome.runtime.onMessage, {
        removeListener: removeMessage,
      });
      Object.assign(chrome.storage.onChanged, {
        removeListener: removeStorage,
      });
    },
  );

  // Trigger a thrown error inside answer() to verify onMessage catches it
  const selection = vi
    .spyOn(window, "getSelection")
    .mockImplementationOnce(() => {
      throw new Error("boom");
    });
  const bad = await fromWorker({ type: "mask-selection" });
  selection.mockRestore();
  expect(bad).toEqual({ error: "content_failed" });

  // Retire the copy before FIND_TIMEOUT_MS fires
  document.dispatchEvent(new Event("datafog-content-hello"));
  expect(removeMessage).toHaveBeenCalledWith(env.tabListener);
  expect(removeStorage).toHaveBeenCalledWith(env.storageListener);
  expect(env.tabListener({ type: "pdf-draft" }, {}, () => {})).toBe(false);

  seen.length = 0;
  await vi.advanceTimersByTimeAsync(15_000);
  expect(seen).toEqual([]);
  expect(document.querySelector("datafog-badge")).toBeNull();
});

test("retiring cancels a held-send timeout", async () => {
  const { box } = await startBlocking(() => new Promise(() => {}));
  const oldRoot = document.querySelector("datafog-badge")!.shadowRoot!;
  box.value = "jane@example.com";
  expect(pressEnter(box)).toBe(false);
  expect(vi.getTimerCount()).toBeGreaterThan(0);

  document.dispatchEvent(new Event("datafog-content-hello"));
  expect(vi.getTimerCount()).toBe(0);

  await vi.advanceTimersByTimeAsync(5_000);
  expect(oldRoot.querySelector(".note")!.textContent).not.toContain(
    "scan_timeout",
  );
  expect(document.querySelector("datafog-badge")).toBeNull();
});

test("the new content script still handles Enter, Escape, and paste after the old one retires", async () => {
  const box = await start(
    async (request) => replacementReply(request),
    SEND_PAGE,
  );
  const sent = watchSent();
  env.savedSettings.autoReplaceOnPaste = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);

  // Open the old copy's popup via an intercepted Enter before retirement
  await type(box, "jane@example.com");
  expect(pressEnter(box)).toBe(false);
  const oldRoot = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(oldRoot.querySelector<HTMLElement>(".panel")!.hidden).toBe(false);

  // Simulate an update: load a fresh copy on the same DOM while the old one is orphaned
  vi.resetModules();
  const seen: Request[] = [];
  const secondSend = vi.fn((request: Request) => {
    if (request.type === "settings-get")
      return Promise.resolve(env.savedSettings);
    seen.push(request);
    return Promise.resolve(replacementReply(request));
  });
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: { get: async () => ({ settings: { off: [] } }) },
        onChanged: {
          addListener: (added: StorageListener) =>
            (env.storageListener = added),
          removeListener: vi.fn(),
        },
      },
      runtime: {
        sendMessage: secondSend,
        onMessage: {
          addListener: (added: TabListener) => (env.tabListener = added),
          removeListener: vi.fn(),
        },
      },
    },
  });
  await import("./content");
  await vi.advanceTimersByTimeAsync(0);

  // Only the new copy's badge remains
  expect(document.querySelectorAll("datafog-badge")).toHaveLength(1);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const panel = root.querySelector<HTMLElement>(".panel")!;
  expect(panel.hidden).toBe(true);
  seen.length = 0;

  // Enter is handled by the new copy: opens its popup rather than being swallowed by the old copy
  expect(
    box.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    ),
  ).toBe(false);
  expect(panel.hidden).toBe(false);
  expect(seen.filter((request) => request.type === "apply")).toHaveLength(0);

  // Escape is handled by the new copy: closes its popup
  expect(
    box.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    ),
  ).toBe(false);
  expect(panel.hidden).toBe(true);

  // Enter again opens the popup, and a second Enter confirms replacement once via the new copy
  expect(pressEnter(box)).toBe(false);
  expect(panel.hidden).toBe(false);
  expect(pressEnter(box)).toBe(false);
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.filter((request) => request.type === "apply")).toHaveLength(1);
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(sent).toHaveBeenCalledOnce();

  // Paste is handled solely by the new copy
  await type(box, "");
  seen.length = 0;
  await pasteText(box, "jane@example.com");
  expect(
    seen.filter(
      (request) =>
        request.type === "scan" && request.text === "jane@example.com",
    ),
  ).toHaveLength(1);
  expect(
    seen.filter((request) => request.type === "pseudonymize"),
  ).toHaveLength(1);
  expect(box.value).toBe("[[EMAIL_A]]");
});

test("throttles composer lookup to at most once per animation frame while visible", async () => {
  const callbacks: FrameRequestCallback[] = [];
  const raf = vi
    .spyOn(globalThis, "requestAnimationFrame")
    .mockImplementation((cb) => {
      callbacks.push(cb);
      return callbacks.length;
    });
  try {
    const box = await start(async (request) =>
      request.type === "scan"
        ? { seq: request.seq, enabled: true, counts: {} }
        : {},
    );
    expect(box.isConnected).toBe(true);
    const query = vi.spyOn(document, "querySelectorAll");
    const composerLookups = () =>
      query.mock.calls.filter(([selector]) =>
        selector.includes("prompt-textarea"),
      ).length;

    const stream = document.createElement("div");
    document.body.append(stream);
    for (let i = 0; i < 10; i++) {
      const chunk = document.createElement("span");
      chunk.textContent = `token ${i} `;
      stream.append(chunk);
    }
    await vi.advanceTimersByTimeAsync(0);
    // Mutations while the composer stays visible wait for the next animation frame
    expect(composerLookups()).toBe(0);

    for (const cb of callbacks.splice(0)) cb(16);
    expect(composerLookups()).toBe(1);
  } finally {
    raf.mockRestore();
  }
});

test("rebinds to a preferred composer that appears while a fallback stays visible and holds Enter", async () => {
  const fallbackPage =
    '<form><textarea id="fallback"></textarea><button id="go" type="submit"></button></form>';
  const fallbackBox = await start(
    async (request) => replacementReply(request),
    fallbackPage,
  );
  expect(fallbackBox.checkVisibility()).toBe(true);

  const preferredWrap = document.createElement("div");
  preferredWrap.innerHTML = SEND_PAGE;
  document.body.append(preferredWrap);
  const preferredBox =
    preferredWrap.querySelector<HTMLTextAreaElement>("#prompt-textarea")!;

  // Fallback stays visible while preferred appears; rebind within one frame
  expect(fallbackBox.checkVisibility()).toBe(true);
  await vi.advanceTimersByTimeAsync(20);
  await type(preferredBox, "jane@example.com");
  expect(pressEnter(preferredBox)).toBe(false);
});

test("rebinds within one frame when the old composer stays in the DOM but becomes hidden", async () => {
  const seen: Request[] = [];
  const oldBox = await start(async (request) => {
    seen.push(request);
    return replacementReply(request);
  }, `<div id="old">${SEND_PAGE}</div>`);
  const oldWrap = document.querySelector<HTMLElement>("#old")!;
  oldWrap.style.display = "none";
  expect(oldBox.isConnected).toBe(true);
  expect(oldBox.checkVisibility()).toBe(false);

  const nextWrap = document.createElement("div");
  nextWrap.id = "next";
  nextWrap.innerHTML = SEND_PAGE;
  document.body.append(nextWrap);
  const nextBox = nextWrap.querySelector<HTMLTextAreaElement>("textarea")!;

  // One animation frame is enough to bind the new visible composer
  await vi.advanceTimersByTimeAsync(20);
  seen.length = 0;
  await type(nextBox, "jane@example.com");
  expect(seen).toContainEqual(
    expect.objectContaining({ type: "scan", text: "jane@example.com" }),
  );
  expect(pressEnter(nextBox)).toBe(false);
});

function reviewKey(
  box: HTMLElement,
  key: string,
  modifiers: KeyboardEventInit = {},
) {
  return box.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      cancelable: true,
      bubbles: true,
      ...modifiers,
    }),
  );
}

function startReview(box: HTMLTextAreaElement) {
  box.focus();
  box.setSelectionRange(0, 0);
  expect(reviewKey(box, " ", { ctrlKey: true, shiftKey: true })).toBe(false);
}

test.each(["no choices", "all kept"])(
  "inline Enter with %s neither edits nor exempts the draft from send checks",
  async (scenario) => {
    const operations: string[] = [];
    const box = await start(async (request) => {
      if (request.type === "select" || request.type === "apply")
        operations.push(request.type);
      return replacementReply(request);
    }, SEND_PAGE);
    const sent = watchSent();
    await type(box, "jane@example.com");
    startReview(box);
    expect(reviewKey(box, "Tab", { ctrlKey: true })).toBe(true);
    expect(reviewKey(box, "m", { altKey: true })).toBe(true);
    expect(reviewKey(box, "Enter", { shiftKey: true })).toBe(true);
    if (scenario === "all kept") {
      expect(reviewKey(box, "r")).toBe(false);
      expect(reviewKey(box, " ")).toBe(false);
    }
    expect(pressEnter(box)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(box.value).toBe("jane@example.com");
    expect(operations).toEqual([]);
    expect(sent).not.toHaveBeenCalled();
    expect(pressEnter(box)).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    expect(panelButton("pseudonymize").textContent).toBe("Mask 1 and send");
  },
);

test.each(["expired", "different marker", "edited", "settings"])(
  "inline Apply rejects a stale preview (%s) without sending",
  async (outcome) => {
    let finish!: (value: unknown) => void;
    const pending = new Promise<unknown>((resolve) => {
      finish = resolve;
    });
    const box = await start(
      async (request) =>
        request.type === "apply" ? pending : replacementReply(request),
      SEND_PAGE,
    );
    const sent = watchSent();
    await type(box, "jane@example.com");
    startReview(box);
    expect(reviewKey(box, "m")).toBe(false);
    expect(pressEnter(box)).toBe(false);
    if (outcome === "edited") await type(box, "a later draft");
    if (outcome === "settings") await setChecking(false);
    const token =
      outcome === "different marker" ? "[[EMAIL_B]]" : "[[EMAIL_A]]";
    finish(
      outcome === "expired"
        ? { error: "preview_expired" }
        : {
            saved: true,
            applied: true,
            replaced: 1,
            text: token,
            edits: [{ start: 0, end: 16, replacement: token }],
          },
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(box.value).toBe(
      outcome === "edited" ? "a later draft" : "jane@example.com",
    );
    expect(sent).not.toHaveBeenCalled();
  },
);

test.each(["immediate undo", "pending undo", "edit", "failed", "clean"])(
  "inline confirmation precedes the scan and still guards sends (%s)",
  async (scenario) => {
    let finish: ((value: unknown) => void) | undefined;
    const box = await start(
      async (request) =>
        request.type === "scan" && request.text === "[[EMAIL_A]]"
          ? new Promise((done) => {
              finish = done;
            })
          : replacementReply(request),
      SEND_PAGE,
    );
    const sent = watchSent();
    await type(box, "jane@example.com");
    startReview(box);
    expect(reviewKey(box, "m")).toBe(false);
    expect(pressEnter(box)).toBe(false);
    await vi.advanceTimersByTimeAsync(0);
    const root = document.querySelector("datafog-inline-controls")!.shadowRoot!;
    const undo = root.querySelector<HTMLButtonElement>('[data-act="undo"]')!;
    const toast = root.querySelector<HTMLElement>(".toast")!;
    expect(box.value).toBe("[[EMAIL_A]]");
    expect(undo.hidden || toast.hidden).toBe(false);
    expect(sent).not.toHaveBeenCalled();
    expect(finish).toBeDefined();

    if (scenario !== "immediate undo") {
      if (scenario === "pending undo") await vi.advanceTimersByTimeAsync(500);
      expect(pressEnter(box)).toBe(false);
      await vi.advanceTimersByTimeAsync(0);
      expect(finish).toBeDefined();
      expect(toast.hidden).toBe(false);
      expect(sent).not.toHaveBeenCalled();
    }
    if (scenario.endsWith("undo")) {
      undo.click();
      expect(box.value).toBe("jane@example.com");
    } else if (scenario === "edit") {
      await type(box, "a different draft");
      expect(toast.hidden).toBe(true);
    }
    finish?.(
      scenario === "failed"
        ? { error: "scan_failed" }
        : { enabled: true, findings: [], counts: {} },
    );
    await vi.advanceTimersByTimeAsync(4000);
    expect(sent).toHaveBeenCalledTimes(scenario === "clean" ? 1 : 0);
    if (scenario.endsWith("undo")) {
      expect(pressEnter(box)).toBe(false);
      expect(panelButton("pseudonymize").textContent).toBe("Mask 1 and send");
    }
    if (scenario === "failed") expect(pressEnter(box)).toBe(false);
  },
);
