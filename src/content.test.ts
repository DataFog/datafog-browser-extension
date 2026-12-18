// @vitest-environment happy-dom
/**
 * The content script's badge when the service worker answers, fails, or is
 * gone.
 */

import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { OFF_TITLE } from "./badge";
import { MODEL_DOWN, VAULT_DOWN, VAULT_DOWN_REASON } from "./notices";
import { DEFAULT_SETTINGS } from "./settings";
let savedSettings = { ...DEFAULT_SETTINGS };
let settingsFailure = false;
import { type RedactResponse, type Request, type TabRequest } from "./messages";

const recordUsage = vi.hoisted(() => vi.fn());
vi.mock("./usage-events", () => ({ recordUsage }));

type Reply = (request: Request) => Promise<unknown>;

type TabListener = (
  request: TabRequest | { type: string; [key: string]: unknown },
  sender: object,
  respond: (response: unknown) => void,
) => boolean;

/** The content script's listener for the service worker's requests. */
let tabListener: TabListener;

type StorageListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  area: string,
) => void;

/** The content script's listener for settings changes. */
let storageListener: StorageListener;

/**
 * Save checking on or off, as the settings page would.
 *
 * @param enabled Whether checking is on.
 */
async function setChecking(enabled: boolean): Promise<void> {
  const off = enabled ? [] : [location.hostname];
  savedSettings = { ...savedSettings, off };
  storageListener({ settings: { newValue: { off } } }, "local");
  await vi.advanceTimersByTimeAsync(0);
}

const PAGE = '<form><textarea id="prompt-textarea"></textarea></form>';

/**
 * Load a fresh content script against a page with a chat box.
 *
 * @param reply How the stubbed service worker answers each request.
 * @param page The page's markup; its last textarea is the visible chat box.
 * @param enabled Whether checking is on in the saved settings.
 * @returns The visible chat box.
 */
async function start(
  reply: Reply,
  page = PAGE,
  enabled = true,
  beforeLoad?: () => void,
): Promise<HTMLTextAreaElement> {
  document.body.innerHTML = page;
  settingsFailure = false;
  savedSettings = {
    ...DEFAULT_SETTINGS,
    off: enabled ? [] : [location.hostname],
  };
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: {
          get: async () => ({
            settings: { off: enabled ? [] : [location.hostname] },
          }),
        },
        onChanged: {
          addListener: (added: StorageListener) => (storageListener = added),
        },
      },
      runtime: {
        sendMessage: vi.fn((request) =>
          request.type === "settings-get"
            ? Promise.resolve(
                settingsFailure
                  ? { error: "storage_unavailable" }
                  : savedSettings,
              )
            : reply(request),
        ),
        onMessage: {
          addListener: (added: TabListener) => (tabListener = added),
        },
      },
    },
  });
  beforeLoad?.();
  await import("./content");
  return Array.from(document.querySelectorAll("textarea")).at(-1)!;
}

/**
 * Type into the chat box and wait out the scan's debounce.
 *
 * @param box The chat box.
 * @param text The new text.
 */
async function type(box: HTMLTextAreaElement, text: string): Promise<void> {
  box.value = text;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
}

/**
 * Read the badge, whose shadow root the test opened.
 *
 * @returns The badge's dot and panel title.
 */
function badge(): { dot: HTMLElement; title: string } {
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  return {
    dot: root.querySelector<HTMLElement>(".dot")!,
    title: root.querySelector("h2")!.textContent ?? "",
  };
}

/** Undoes what each loaded content script hooked into the shared document. */
const cleanups: (() => void)[] = [];

beforeEach(() => {
  recordUsage.mockClear();
  vi.resetModules();
  vi.useFakeTimers();
  const add = document.addEventListener.bind(document);
  vi.spyOn(document, "addEventListener").mockImplementation(
    (name: string, listener: EventListenerOrEventListenerObject, options) => {
      add(name, listener, options);
      cleanups.push(() =>
        document.removeEventListener(name, listener, options),
      );
    },
  );
  // oxlint-disable-next-line typescript/unbound-method -- called with this below
  const observe = MutationObserver.prototype.observe;
  vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(function (
    this: MutationObserver,
    target: Node,
    options?: MutationObserverInit,
  ) {
    observe.call(this, target, options);
    cleanups.push(() => this.disconnect());
  });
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
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.documentElement.replaceChildren(
    document.createElement("head"),
    document.createElement("body"),
  );
});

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

/**
 * Stand in for the browser's editing commands, which happy-dom lacks.
 * insertText replaces the selection, as it does in a real editor.
 *
 * @returns The stub, to see which commands ran.
 */
function stubEditing(): ReturnType<typeof vi.fn> {
  const exec = vi.fn((command: string, _ui?: boolean, value?: string) => {
    if (command === "insertText") {
      const range = window.getSelection()!.getRangeAt(0);
      const { startContainer, startOffset, endContainer, endOffset } = range;
      const first = startContainer.parentElement!.closest("p");
      const last = endContainer.parentElement!.closest("p");
      if (first && last && first !== last) {
        // Across paragraphs: join them around the new text, as an editor does
        const before = startContainer.textContent!.slice(0, startOffset);
        const after = endContainer.textContent!.slice(endOffset);
        while (first.nextSibling !== last) first.nextSibling!.remove();
        first.textContent = before + (value ?? "") + after;
        last.remove();
      } else {
        range.deleteContents();
        const node = document.createTextNode(value ?? "");
        range.insertNode(node);
        range.setStartAfter(node);
        range.collapse(true);
      }
    }
    if (command === "delete") {
      const range = window.getSelection()!.getRangeAt(0);
      range.deleteContents();
      range.collapse(true);
    }
    if (command === "insertLineBreak") {
      const range = window.getSelection()!.getRangeAt(0);
      const br = document.createElement("br");
      range.insertNode(br);
      range.setStartAfter(br);
      range.collapse(true);
    }
    if (command === "insertParagraph") {
      // Split the paragraph at the caret, moving the caret to the new one
      const range = window.getSelection()!.getRangeAt(0);
      const block = (
        range.startContainer instanceof Element
          ? range.startContainer
          : range.startContainer.parentElement!
      ).closest("p")!;
      const rest = document.createRange();
      rest.setStart(range.startContainer, range.startOffset);
      rest.setEnd(block, block.childNodes.length);
      const next = document.createElement("p");
      next.append(rest.extractContents());
      block.after(next);
      range.setStart(next, 0);
      range.collapse(true);
    }
    return true;
  });
  Object.assign(document, { execCommand: exec });
  return exec;
}

/**
 * Load the content script on a rich-text chat box and choose Redact.
 *
 * @param lines The chat box's paragraphs, as markup.
 * @param value The value to redact, as [EMAIL].
 * @returns The chat box.
 */
async function redactRichText(
  lines: string[],
  value = "jane@example.com",
): Promise<HTMLElement> {
  await start(
    async (request) => {
      if (request.type === "scan")
        return { seq: request.seq, enabled: true, counts: { EMAIL: 1 } };
      if (request.type !== "apply") return {};
      const at = request.text.indexOf(value);
      return {
        applied: true,
        saved: false,
        replaced: 0,
        redacted: 1,
        text: request.text.replace(value, "[EMAIL]"),
        edits: [{ start: at, end: at + value.length, replacement: "[EMAIL]" }],
      };
    },
    `<form><div id="prompt-textarea" contenteditable="true">${lines
      .map((line) => `<p>${line}</p>`)
      .join("")}</div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root.querySelector<HTMLButtonElement>(".pseudonymize")!.click();
  await vi.advanceTimersByTimeAsync(0);
  return box;
}

test("redacts a long prompt with one edit per value", async () => {
  const exec = stubEditing();
  const filler = Array.from({ length: 300 }, (_, index) => `line ${index}`);

  const box = await redactRichText(["Contact: jane@example.com", ...filler]);

  expect(exec.mock.calls).toEqual([["insertText", false, "[EMAIL]"]]);
  expect(box.textContent).toContain("Contact: [EMAIL]");
  expect(box.textContent).not.toContain("jane@example.com");
});

test("replaces a link chip with plain text, so its target goes too", async () => {
  const exec = stubEditing();
  const url = "https://example.com/u/jane@example.com/profile";

  const box = await redactRichText([
    `in url: <span title="${url}" text-link-href="${url}"><span>${url}</span></span> ok`,
  ]);

  expect(exec.mock.calls).toEqual([
    ["delete"],
    ["insertText", false, "https://example.com/u/[EMAIL]/profile"],
  ]);
  expect(box.textContent).toBe(
    "in url: https://example.com/u/[EMAIL]/profile ok",
  );
  expect(box.innerHTML).not.toContain("jane@example.com");
});

test("redacts a value across lines in place", async () => {
  const exec = stubEditing();

  const box = await redactRichText(
    ["Ship to", "77 Harbor View Lane", "Port Ellison, WA 98366", "Thanks"],
    "77 Harbor View Lane\nPort Ellison, WA 98366",
  );

  expect(exec.mock.calls).toEqual([["insertText", false, "[EMAIL]"]]);
  expect(box.innerText).toBe("Ship to\n[EMAIL]\nThanks");
});

test("undoes a value across lines in place, a paragraph per line", async () => {
  const exec = stubEditing();
  const lines = ["Ship to", "77 Harbor View Lane", "Port Ellison, WA 98366"];
  const box = await redactRichText(
    [...lines, "Thanks"],
    "77 Harbor View Lane\nPort Ellison, WA 98366",
  );
  exec.mockClear();

  await press("undo");

  expect(box.innerText).toBe([...lines, "Thanks"].join("\n"));
  expect(box.querySelectorAll("p")).toHaveLength(4);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("undoes in place in one paragraph of lines, as ChatGPT's editor has", async () => {
  const exec = stubEditing();
  const value = "77 Harbor View Lane\nPort Ellison";
  const markup =
    "<p>Ship to<br>77 Harbor View Lane<br>Port Ellison<br><br>Thanks</p>";
  await start(async (request) => {
    if (request.type === "scan")
      return { seq: request.seq, enabled: true, counts: { ADDRESS: 1 } };
    if (request.type !== "apply") return {};
    const at = request.text.indexOf(value);
    return {
      applied: true,
      saved: false,
      replaced: 0,
      redacted: 1,
      text: request.text.replace(value, "[ADDRESS]"),
      edits: [{ start: at, end: at + value.length, replacement: "[ADDRESS]" }],
    };
  }, `<form><div id="prompt-textarea" contenteditable="true">${markup}</div></form>`);
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  // happy-dom's innerText skips <br>; Chromium reads each as a newline
  Object.defineProperty(box, "innerText", {
    get: () =>
      [...box.querySelectorAll("p")[0].childNodes]
        .map((node) => (node.nodeName === "BR" ? "\n" : node.textContent))
        .join(""),
  });
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  expect(box.innerHTML).toContain("[ADDRESS]");
  exec.mockClear();

  await press("undo");

  expect(box.innerHTML).toBe(markup);
  expect(exec).toHaveBeenCalledWith("insertLineBreak");
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("retypes the chat box when a value spans formatting", async () => {
  const exec = stubEditing();

  await redactRichText(["Contact: jane@<b>example.com</b>"]);

  expect(exec).toHaveBeenCalledWith("selectAll");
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

  storageListener(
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
  storageListener(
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

/**
 * Click a button in the badge's panel and let the rescan finish.
 *
 * @param name The button's class.
 */
async function press(name: string): Promise<void> {
  panelButton(name).click();
  await vi.advanceTimersByTimeAsync(400);
}

/**
 * Find a button in the badge's panel.
 *
 * @param name The button's class.
 * @returns The button.
 */
function panelButton(name: string): HTMLButtonElement {
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  return root.querySelector<HTMLButtonElement>(`.${name}`)!;
}

/**
 * Answer scans and redactions as Core would for two emails.
 *
 * @param request The request.
 * @returns The response.
 */
async function coreForTwoEmails(request: Request): Promise<unknown> {
  if (request.type === "scan") {
    const found = request.text.includes("@");
    return {
      seq: request.seq,
      enabled: true,
      counts: found ? { EMAIL: 2 } : {},
    };
  }
  if (request.type !== "apply") return {};
  const edits = ["jane@example.com", "al@example.org"].map((value) => {
    const at = request.text.indexOf(value);
    return { start: at, end: at + value.length, replacement: "[EMAIL]" };
  });
  return {
    applied: true,
    saved: false,
    replaced: 0,
    redacted: 2,
    text: request.text
      .replace("jane@example.com", "[EMAIL]")
      .replace("al@example.org", "[EMAIL]"),
    edits,
  };
}

const TWO_EMAILS = "Ask jane@example.com or al@example.org today";
const REDACTED = "Ask [EMAIL] or [EMAIL] today";

test("undoes and redoes a redaction from the panel", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  expect(panelButton("undo").disabled).toBe(true);

  await press("pseudonymize");
  expect(box.value).toBe(REDACTED);
  expect(badge().dot.className).toBe("dot clean");
  expect(panelButton("undo").disabled).toBe(false);
  expect(panelButton("redo").disabled).toBe(true);

  await press("undo");
  expect(box.value).toBe(TWO_EMAILS);
  expect(badge().dot.className).toBe("dot found");
  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(false);

  await press("redo");
  expect(box.value).toBe(REDACTED);
  expect(panelButton("undo").disabled).toBe(false);
});

test("editing even line breaks invalidates Undo and Redo", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");
  await type(box, REDACTED.replace("or ", "or\n"));
  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(true);
});

test("undoes a rich-text redaction with one edit per value", async () => {
  const exec = stubEditing();
  await start(
    coreForTwoEmails,
    `<form><div id="prompt-textarea" contenteditable="true"><p>${TWO_EMAILS}</p></div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  exec.mockClear();

  await press("undo");

  expect(box.textContent).toBe(TWO_EMAILS);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("undoes in place when the editor redraws line breaks", async () => {
  const exec = stubEditing();
  await start(
    coreForTwoEmails,
    `<form><div id="prompt-textarea" contenteditable="true"><p>${TWO_EMAILS}</p></div></form>`,
  );
  const box = document.querySelector<HTMLElement>("#prompt-textarea")!;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
  await press("pseudonymize");
  // As ChatGPT's editor does around a link, innerText loses a line break
  const read = Object.getOwnPropertyDescriptor(
    HTMLElement.prototype,
    "innerText",
  );
  vi.spyOn(box, "innerText", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return read!.get!.call(this).replace("or ", "or\n");
  });
  exec.mockClear();

  await press("undo");

  expect(box.textContent).toBe(TWO_EMAILS);
  expect(exec).not.toHaveBeenCalledWith("selectAll");
});

test("stops offering undo once the text changes", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");

  await type(box, `${REDACTED}!`);

  expect(panelButton("undo").disabled).toBe(true);
  expect(panelButton("redo").disabled).toBe(true);
});

/**
 * Send a request from the service worker to the content script.
 *
 * @param request The request.
 * @returns The content script's response.
 */
function fromWorker(
  request: TabRequest | { type: string; [key: string]: unknown },
): Promise<unknown> {
  return new Promise((resolve) => tabListener(request, {}, resolve));
}

const MARKED = "Ask [[EMAIL_7KQ4ZM]] or [[EMAIL_N3PX2D]] today";

/**
 * The edits an approved review makes to the two emails.
 *
 * @returns The marked text and its edits.
 */
function markers(): RedactResponse {
  const values = [
    ["jane@example.com", "[[EMAIL_7KQ4ZM]]"],
    ["al@example.org", "[[EMAIL_N3PX2D]]"],
  ];
  return {
    text: MARKED,
    edits: values.map(([value, replacement]) => {
      const at = TWO_EMAILS.indexOf(value);
      return { start: at, end: at + value.length, replacement };
    }),
  };
}

test("applies one reserved batch when Apply is clicked", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);

  await press("pseudonymize");

  expect(chrome.runtime.sendMessage).toHaveBeenCalledWith({
    type: "apply",
    text: TWO_EMAILS,
    previewId: "",
  });
  expect(box.value).toBe(REDACTED);
});

test("shows a failure when Pseudonymize can't be asked for", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? { error: "no_response" }
      : coreForTwoEmails(request),
  );
  await type(box, TWO_EMAILS);

  await press("pseudonymize");

  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("draft is unchanged");
});

test("returns an error for unknown tab requests without editing the chat box", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);

  expect(
    await fromWorker({
      type: "apply-pseudonyms",
      before: TWO_EMAILS,
      response: markers(),
    }),
  ).toEqual({ error: "unknown_request" });
  expect(
    await fromWorker({
      type: "unknown-request",
    }),
  ).toEqual({ error: "unknown_request" });
  expect(box.value).toBe(TWO_EMAILS);
  expect(recordUsage).not.toHaveBeenCalled();
});

test("keeps the panel open through Undo and Redo, until a click elsewhere", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");
  badge().dot.click();
  const panel = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLElement>(".panel")!;
  expect(panel.hidden).toBe(false);

  await press("undo");
  expect(panel.hidden).toBe(false);
  await press("redo");
  expect(panel.hidden).toBe(false);
  expect(box.value).toBe(REDACTED);

  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));
  expect(panel.hidden).toBe(true);
});

test("ignores Undo when the text changed since the last scan", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, TWO_EMAILS);
  await press("pseudonymize");

  box.value = `${REDACTED}!`;
  await press("undo");

  expect(box.value).toBe(`${REDACTED}!`);
});

test("warns about an attached file until the message is sent", async () => {
  const box = await start(async () => ({}));
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const warning = root.querySelector<HTMLElement>(".files")!;
  const panel = root.querySelector<HTMLElement>(".panel")!;
  expect(warning.hidden).toBe(true);

  const input = document.createElement("input");
  input.type = "file";
  box.after(input);
  input.dispatchEvent(new Event("change", { bubbles: true }));
  expect(warning.hidden).toBe(false);
  expect(panel.hidden).toBe(false);

  box.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true }), { key: "Enter" }),
  );
  expect(warning.hidden).toBe(true);
  expect(panel.hidden).toBe(true);
});

const SEND_PAGE =
  '<form><textarea id="prompt-textarea"></textarea><button id="go" type="submit"></button></form>';

/**
 * Load the content script with send blocking on and a stubbed scan result.
 *
 * @param scan What each scan answers, or a promise of it.
 * @returns The chat box and a count of clicks reaching the send button.
 */
async function startBlocking(
  scan: () => object | Promise<object>,
): Promise<{ box: HTMLTextAreaElement; sent: ReturnType<typeof vi.fn> }> {
  const box = await start(async (request) => {
    if (request.type === "block-sends") return { blockSends: true };
    if (request.type !== "scan") return {};
    return { seq: request.seq, blockSends: true, ...(await scan()) };
  }, SEND_PAGE);
  await vi.advanceTimersByTimeAsync(0);
  const sent = vi.fn((event: Event) => event.preventDefault());
  document.querySelector("#go")!.addEventListener("click", sent);
  return { box, sent };
}

/**
 * Press Enter in the chat box.
 *
 * @param box The chat box.
 * @param repeat Whether the key is being held down.
 * @returns True if the press got through to the page.
 */
function pressEnter(box: HTMLElement, repeat = false): boolean {
  return box.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "Enter",
      repeat,
    }),
  );
}

const FOUND = { enabled: true, counts: { EMAIL: 1 } };
const CLEAN = { enabled: true, counts: {} };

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

test("Replace waits for confirmed encrypted save and preserves a newer draft even if text returns", async () => {
  let finish!: (response: object) => void;
  const box = await start(async (request) =>
    request.type === "apply"
      ? new Promise((resolve) => {
          finish = resolve;
        })
      : coreForTwoEmails(request),
  );
  await type(box, TWO_EMAILS);
  panelButton("pseudonymize").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe(TWO_EMAILS);
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("Applying choices");
  await type(box, "new draft");
  await type(box, TWO_EMAILS);
  finish({
    text: "[[EMAIL_A]]",
    edits: [],
    saved: true,
    applied: true,
    replaced: 1,
    redacted: 0,
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe(TWO_EMAILS);
  expect(panelButton("undo").disabled).toBe(true);
  expect(recordUsage).not.toHaveBeenCalled();
});

test("Replace applies a confirmed save locally and supports valid Undo/Redo", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? {
          text: "[[EMAIL_A]]",
          edits: [
            { start: 0, end: request.text.length, replacement: "[[EMAIL_A]]" },
          ],
          saved: true,
          applied: true,
          replaced: 1,
          redacted: 0,
        }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(panelButton("undo").disabled).toBe(false);
  await press("undo");
  expect(box.value).toBe("jane@example.com");
  await press("redo");
  expect(box.value).toBe("[[EMAIL_A]]");
  expect(recordUsage.mock.calls).toEqual([
    ["mask_applied"],
    ["reversible_masking_used"],
  ]);
});

test("an unconfirmed encrypted save leaves the draft unchanged", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? { text: "[[EMAIL_A]]", edits: [] }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("could not be confirmed");
  expect(recordUsage.mock.calls).toEqual([["masking_error"]]);
});

test.each([
  [{ error: "vault.storage_failed (storage_failed)" }, [["vault_error"]]],
  [
    { error: "review.overlapping_findings (review_conflict)" },
    [["masking_error"]],
  ],
  [{ error: "vault.cancelled (cancelled)" }, []],
  [{ applied: true, replaced: 1, saved: false }, [["vault_error"]]],
] as const)(
  "classifies a failed mask without sending its details %#",
  async (response, expected) => {
    const box = await start(async (request) =>
      request.type === "apply" ? response : coreForTwoEmails(request),
    );
    await type(box, TWO_EMAILS);
    await press("pseudonymize");
    expect(box.value).toBe(TWO_EMAILS);
    expect(recordUsage.mock.calls).toEqual(expected);
  },
);

test("policy notices reject a completed scan carrying the previous policy token", async () => {
  let version = "old";
  const box = await start(async (request) =>
    request.type === "scan"
      ? { seq: request.seq, enabled: true, counts: {}, policyVersion: version }
      : {},
  );
  await type(box, "jane@example.com");
  expect(badge().dot.className).toBe("dot clean");
  await fromWorker({ type: "recheck", policyVersion: "new" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot checking");
  version = "new";
  await fromWorker({ type: "recheck", policyVersion: "new" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot clean");
});

test("reports a saved mapping separately when the editor rejects application", async () => {
  const box = await start(async (request) =>
    request.type === "apply"
      ? {
          text: "[[EMAIL_A]]",
          edits: [],
          saved: true,
          applied: true,
          replaced: 1,
          redacted: 0,
        }
      : coreForTwoEmails(request),
  );
  await type(box, "jane@example.com");
  vi.spyOn(HTMLTextAreaElement.prototype, "value", "set").mockImplementation(
    () => {},
  );
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("Originals saved, but the editor did not accept");
  expect(recordUsage.mock.calls).toEqual([["masking_error"]]);
  expect(panelButton("undo").disabled).toBe(true);
});

test("unavailable settings never report a clean draft and Retry checks encrypted access", async () => {
  const box = await start(coreForTwoEmails);
  await type(box, "ordinary words");
  settingsFailure = true;
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  expect(badge().dot.className).toBe("dot failed");
  settingsFailure = false;
  await press("retry");
  expect(badge().dot.className).toBe("dot clean");
});

test("Replace sends the accepted scan reservation and refreshes an expired preview before retry", async () => {
  let scans = 0;
  let replacements = 0;
  const box = await start(async (request) => {
    if (request.type === "scan") {
      scans++;
      return {
        seq: request.seq,
        enabled: true,
        counts: request.text.includes("@") ? { EMAIL: 1 } : {},
        findings: request.text.includes("@")
          ? [
              {
                entityType: "EMAIL",
                original: request.text,
                marker: scans === 1 ? "[[EMAIL_FIRST]]" : "[[EMAIL_FRESH]]",
              },
            ]
          : [],
        previewId: scans === 1 ? "reservation-first" : "reservation-fresh",
      };
    }
    if (request.type === "apply") {
      replacements++;
      if (replacements === 1) {
        expect(request.previewId).toBe("reservation-first");
        return { error: "preview_expired" };
      }
      expect(request.previewId).toBe("reservation-fresh");
      return {
        text: "[[EMAIL_FRESH]]",
        edits: [],
        saved: true,
        applied: true,
        replaced: 1,
        redacted: 0,
      };
    }
    return {};
  });
  await type(box, "jane@example.com");
  await press("pseudonymize");
  expect(box.value).toBe("jane@example.com");
  expect(replacements).toBe(1);
  expect(recordUsage).not.toHaveBeenCalled();
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  expect(root.querySelector(".preview")!.textContent).toContain(
    "[[EMAIL_FRESH]]",
  );
  expect(root.querySelector(".progress")!.textContent).toContain(
    "preview expired",
  );
  expect(panelButton("pseudonymize").disabled).toBe(false);
  await press("pseudonymize");
  expect(box.value).toBe("[[EMAIL_FRESH]]");
});

const CHOOSABLE = [
  {
    entityType: "EMAIL",
    original: "jane@example.com",
    marker: "[[EMAIL_A]]",
    start: 0,
    end: 16,
  },
  {
    entityType: "EMAIL",
    original: "john@example.com",
    marker: "[[EMAIL_B]]",
    start: 17,
    end: 33,
  },
];
function choices(): NodeListOf<HTMLButtonElement> {
  return document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelectorAll<HTMLButtonElement>(
      '.preview li [data-mode="keep"]',
    );
}
function selectionReply(request: Request) {
  if (request.type !== "scan" && request.type !== "select") return {};
  return {
    seq: request.seq,
    enabled: true,
    counts: { EMAIL: 2 },
    blockSends: true,
    previewId: request.type === "select" ? "chosen" : "initial",
    findings: CHOOSABLE.map((item) => ({
      ...item,
      action: request.keep?.some((place) => place.start === item.start)
        ? "keep"
        : request.redact?.some((place) => place.start === item.start)
          ? "redact"
          : "replace",
      kept: request.keep?.some((place) => place.start === item.start) ?? false,
      marker: request.keep?.some((place) => place.start === item.start)
        ? ""
        : request.redact?.some((place) => place.start === item.start)
          ? "[EMAIL]"
          : "[[EMAIL_NEW]]",
    })),
  };
}
test("only completed choices count, once per draft regardless of occurrence count", async () => {
  const original = "jane@example.com john@example.com orchid orchid";
  const box = await start(async (request) => {
    if (request.type === "apply")
      return {
        applied: true,
        saved: false,
        redacted: 2,
        replaced: 0,
        text: "jane@example.com john@example.com [CUSTOM] [CUSTOM]",
        edits: [34, 41].map((offset) => ({
          start: offset,
          end: offset + 6,
          replacement: "[CUSTOM]",
        })),
      };
    if (request.type !== "scan" && request.type !== "select") return {};
    const response = selectionReply(request);
    if (request.phrases?.includes("orchid"))
      for (const offset of [34, 41])
        response.findings?.push({
          kept: false,
          start: offset,
          end: offset + 6,
          original: "orchid",
          entityType: "CUSTOM",
          action: "redact",
          marker: "[CUSTOM]",
        });
    return response;
  });
  await type(box, original);
  const form = document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector(".maskadd")!;
  const input = form.querySelector("input")!;
  input.value = "orchid";
  input.dispatchEvent(new Event("input"));
  form.dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  choices()[0].click();
  await vi.advanceTimersByTimeAsync(0);
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(recordUsage).not.toHaveBeenCalled();
  await press("pseudonymize");
  expect(recordUsage.mock.calls).toEqual([
    ["mask_applied"],
    ["manual_mask_applied"],
    ["automatic_finding_dismissed"],
  ]);
});

test("a phrase that overlaps existing findings restores the prior preview", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type === "scan") scans.push(request.phrases ?? []);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "com john";
  input.dispatchEvent(new Event("input"));
  expect(root.querySelector(".maskadd span")!.textContent).toBe("1 match");
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(scans.slice(-3)).toEqual([[], ["com john"], []]);
  expect(choices()).toHaveLength(2);
  expect(box.value).toBe("jane@example.com john@example.com");
});

test("text inside a listed value says so and can't be added", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type === "scan") scans.push(request.phrases ?? []);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const before = scans.length;
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "example.com";
  input.dispatchEvent(new Event("input"));
  expect(root.querySelector(".maskadd span")!.textContent).toBe(
    "Already listed",
  );
  expect(
    root.querySelector<HTMLButtonElement>(".maskadd button")!.disabled,
  ).toBe(true);
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  expect(scans).toHaveLength(before);
});

test("an added phrase stays flagged after edits while it's still in the draft", async () => {
  const scans: string[][] = [];
  const box = await start(async (request) => {
    if (request.type !== "scan" && request.type !== "select") return {};
    if (request.type === "scan") scans.push(request.phrases ?? []);
    const at = request.text.indexOf("Atlas");
    const added = request.phrases?.includes("Atlas") && at >= 0;
    return {
      seq: request.seq,
      enabled: true,
      counts: added ? { CUSTOM: 1 } : {},
      blockSends: true,
      previewId: "p",
      findings: added
        ? [
            {
              entityType: "CUSTOM",
              original: "Atlas",
              marker: "[[CUSTOM_A]]",
              start: at,
              end: at + 5,
              action: "replace",
              kept: false,
            },
          ]
        : [],
    };
  });
  await type(box, "Project Atlas launches");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const input = root.querySelector<HTMLInputElement>(".maskadd input")!;
  input.value = "Atlas";
  input.dispatchEvent(new Event("input"));
  root
    .querySelector(".maskadd")!
    .dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.advanceTimersByTimeAsync(0);
  await type(box, "Project Atlas launches today");
  expect(scans.at(-1)).toEqual(["Atlas"]);
  await type(box, "Project launches today");
  expect(scans.at(-1)).toEqual([]);
});

test("selection shows exact refreshed tokens, preserves choices on recheck and resets on edit", async () => {
  const box = await start(async (request) => selectionReply(request));
  await type(box, "jane@example.com john@example.com");
  choices()[1].focus();
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[1].getAttribute("aria-pressed")).toBe("true");
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1");
  expect(
    document.querySelector("datafog-badge")!.shadowRoot!.activeElement,
  ).toBe(choices()[1]);
  await fromWorker({ type: "recheck" });
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[1].getAttribute("aria-pressed")).toBe("true");
  await type(box, "jane@example.com john@example.com!");
  expect(choices()[1].getAttribute("aria-pressed")).toBe("false");
});
test("row modes refresh the reservation and popup has no Always allow shortcut", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  root
    .querySelector<HTMLInputElement>('li button[data-mode="redact"]')!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen).toContainEqual(
    expect.objectContaining({
      type: "select",
      keep: [{ start: 17, end: 33 }],
      redact: [{ start: 0, end: 16 }],
    }),
  );
  expect(root.querySelector(".allow")).toBeNull();
});
test("header buttons mask every value one way at once", async () => {
  const seen: Request[] = [];
  const box = await start(async (request) => {
    seen.push(request);
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const all = (mode: string): HTMLButtonElement =>
    root.querySelector<HTMLButtonElement>(`.bulk button[data-mode="${mode}"]`)!;
  expect(all("replace").getAttribute("aria-pressed")).toBe("true");
  all("redact").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.at(-1)).toEqual(
    expect.objectContaining({
      type: "select",
      keep: [],
      redact: [
        { start: 0, end: 16 },
        { start: 17, end: 33 },
      ],
    }),
  );
  expect(all("redact").getAttribute("aria-pressed")).toBe("true");
  expect(all("replace").getAttribute("aria-pressed")).toBe("false");
  expect(
    Array.from(
      root.querySelectorAll<HTMLInputElement>('li button[data-mode="redact"]'),
    ).map((radio) => radio.getAttribute("aria-pressed") === "true"),
  ).toEqual([true, true]);
  all("replace").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(seen.at(-1)).toEqual(
    expect.objectContaining({ type: "select", keep: [], redact: [] }),
  );
  expect(all("replace").getAttribute("aria-pressed")).toBe("true");
});
test("Keep all offers to close the unchanged draft and Mask all restores the action", async () => {
  const box = await start(async (request) => selectionReply(request));
  await type(box, "jane@example.com john@example.com");
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  const bulk = (mode: string) =>
    root.querySelector<HTMLButtonElement>(`.bulk [data-mode="${mode}"]`)!;
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(root.querySelector(".bulk [aria-pressed=true]")).toBeNull();
  bulk("keep").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Close (no changes)");
  expect(bulk("keep").getAttribute("aria-pressed")).toBe("true");
  bulk("replace").click();
  await vi.advanceTimersByTimeAsync(0);
  expect(bulk("replace").getAttribute("aria-pressed")).toBe("true");
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 2");
});
test("late selection response cannot restore a stale draft's checkbox choices or preview", async () => {
  let resolve!: (value: unknown) => void;
  const box = await start(async (request) =>
    request.type === "select"
      ? new Promise((done) => {
          resolve = done;
        })
      : selectionReply(request),
  );
  await type(box, "jane@example.com john@example.com");
  choices()[1].click();
  await type(box, "new draft");
  resolve({
    seq: 0,
    enabled: true,
    counts: { EMAIL: 2 },
    findings: CHOOSABLE.map((item) => ({ ...item, kept: true })),
    previewId: "stale",
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(box.value).toBe("new draft");
  expect(choices()[0].getAttribute("aria-pressed")).toBe("false");
  expect(panelButton("pseudonymize").textContent).toBe("Mask 2");
});

test("an expired preview restores Keep choices and offers Close when all details are kept", async () => {
  let fail = true;
  const box = await start(async (request) => {
    if (request.type === "select" && fail) {
      fail = false;
      return { error: "preview_expired" };
    }
    return selectionReply(request);
  });
  await type(box, "jane@example.com john@example.com");
  choices()[0].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(choices()[0].getAttribute("aria-pressed")).toBe("true");
  expect(
    document
      .querySelector("datafog-badge")!
      .shadowRoot!.querySelector(".progress")!.textContent,
  ).toContain("preview was refreshed");
  choices()[1].click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(
    Array.from(choices()).every(
      (choice) => choice.getAttribute("aria-pressed") === "true",
    ),
  ).toBe(true);
  expect(panelButton("pseudonymize").textContent).toBe("Close (no changes)");
  document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelector<HTMLButtonElement>('li [data-mode="replace"]')!
    .click();
  await vi.advanceTimersByTimeAsync(0);
  expect(panelButton("pseudonymize").disabled).toBe(false);
  expect(panelButton("pseudonymize").textContent).toBe("Mask 1");
});

function replacementReply(request: Request): unknown {
  if (request.type === "block-sends") return { blockSends: true };
  if (request.type === "scan")
    return {
      seq: request.seq,
      enabled: true,
      blockSends: true,
      counts: request.text.includes("jane@example.com") ? { EMAIL: 1 } : {},
      previewId: "exact",
      findings: request.text.includes("jane@example.com")
        ? [
            {
              entityType: "EMAIL",
              original: "jane@example.com",
              marker: "[[EMAIL_A]]",
              start: 0,
              end: 16,
            },
          ]
        : [],
    };
  if (request.type === "apply" || request.type === "pseudonymize")
    return {
      saved: true,
      applied: true,
      replaced: 1,
      redacted: 0,
      text: "[[EMAIL_A]]",
      edits: [{ start: 0, end: 16, replacement: "[[EMAIL_A]]" }],
    };
  return {};
}
function watchSent(): ReturnType<typeof vi.fn> {
  const sent = vi.fn((event: Event) => event.preventDefault());
  document.querySelector("#go")!.addEventListener("click", sent);
  return sent;
}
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
async function pasteText(
  box: HTMLTextAreaElement,
  text: string,
): Promise<void> {
  box.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
  box.value = text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(10);
}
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
  savedSettings.autoReplaceOnPaste = true;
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
  savedSettings.autoReplaceOnPaste = true;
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
  savedSettings.autoReplaceOnPaste = true;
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
  savedSettings.autoReplaceOnPaste = true;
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
    "1 redacted, 1 masked",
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
  savedSettings.autoReplaceOnPaste = true;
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
  expect(removeMessage).toHaveBeenCalledWith(tabListener);
  expect(removeStorage).toHaveBeenCalledWith(storageListener);
  expect(tabListener({ type: "pdf-draft" }, {}, () => {})).toBe(false);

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
  savedSettings.autoReplaceOnPaste = true;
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
    if (request.type === "settings-get") return Promise.resolve(savedSettings);
    seen.push(request);
    return Promise.resolve(replacementReply(request));
  });
  Object.assign(globalThis, {
    chrome: {
      storage: {
        local: { get: async () => ({ settings: { off: [] } }) },
        onChanged: {
          addListener: (added: StorageListener) => (storageListener = added),
          removeListener: vi.fn(),
        },
      },
      runtime: {
        sendMessage: secondSend,
        onMessage: {
          addListener: (added: TabListener) => (tabListener = added),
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
