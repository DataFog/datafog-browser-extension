/**
 * Shared test harness for content script test suites.
 *
 * Keeps mutable settings and listener handles on one shared object so split
 * test files can reassign them while keeping `vi.mock("./usage-events")` and
 * its `vi.hoisted()` spy local to each test file.
 */

import { afterEach, beforeEach, vi } from "vitest";

import { type RedactResponse, type Request, type TabRequest } from "./messages";
import { DEFAULT_SETTINGS } from "./settings";

export type Reply = (request: Request) => Promise<unknown>;

export type TabListener = (
  request: TabRequest | { type: string; [key: string]: unknown },
  sender: object,
  respond: (response: unknown) => void,
) => boolean;

export type StorageListener = (
  changes: Record<string, { oldValue?: unknown; newValue?: unknown }>,
  area: string,
) => void;

/** Mutable shared state reset by each test via `start()`. */
export class ContentTestEnv {
  savedSettings = { ...DEFAULT_SETTINGS };
  settingsFailure = false;
  /** The content script's listener for the service worker's requests. */
  tabListener!: TabListener;
  /** The content script's listener for settings changes. */
  storageListener!: StorageListener;
}

export const PAGE = '<form><textarea id="prompt-textarea"></textarea></form>';
export const SEND_PAGE =
  '<form><textarea id="prompt-textarea"></textarea><button id="go" type="submit"></button></form>';
export const FOUND = { enabled: true, counts: { EMAIL: 1 } };
export const CLEAN = { enabled: true, counts: {} };
export const TWO_EMAILS = "Ask jane@example.com or al@example.org today";
export const REDACTED = "Ask [EMAIL] or [EMAIL] today";
export const MARKED = "Ask [[EMAIL_7KQ4ZM]] or [[EMAIL_N3PX2D]] today";

/**
 * Type into the chat box and wait out the scan's debounce.
 *
 * @param box The chat box.
 * @param text The new text.
 */
export async function type(
  box: HTMLTextAreaElement,
  text: string,
): Promise<void> {
  box.value = text;
  box.dispatchEvent(new Event("input"));
  await vi.advanceTimersByTimeAsync(400);
}

/**
 * Read the badge, whose shadow root the test opened.
 *
 * @returns The badge's dot and panel title.
 */
export function badge(): { dot: HTMLElement; title: string } {
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  return {
    dot: root.querySelector<HTMLElement>(".dot")!,
    title: root.querySelector("h2")!.textContent ?? "",
  };
}

/**
 * Click a button in the badge's panel and let the rescan finish.
 *
 * @param name The button's class.
 */
export async function press(name: string): Promise<void> {
  panelButton(name).click();
  await vi.advanceTimersByTimeAsync(400);
}

/**
 * Find a button in the badge's panel.
 *
 * @param name The button's class.
 * @returns The button.
 */
export function panelButton(name: string): HTMLButtonElement {
  const root = document.querySelector("datafog-badge")!.shadowRoot!;
  return root.querySelector<HTMLButtonElement>(`.${name}`)!;
}

/**
 * Answer scans and redactions as Core would for two emails.
 *
 * @param request The request.
 * @returns The response.
 */
export async function coreForTwoEmails(request: Request): Promise<unknown> {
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

/**
 * The edits an approved review makes to the two emails.
 *
 * @returns The marked text and its edits.
 */
export function markers(): RedactResponse {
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

/**
 * Press Enter in the chat box.
 *
 * @param box The chat box.
 * @param repeat Whether the key is being held down.
 * @returns True if the press got through to the page.
 */
export function pressEnter(box: HTMLElement, repeat = false): boolean {
  return box.dispatchEvent(
    Object.assign(new Event("keydown", { bubbles: true, cancelable: true }), {
      key: "Enter",
      repeat,
    }),
  );
}

export const CHOOSABLE = [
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

export function choices(): NodeListOf<HTMLButtonElement> {
  return document
    .querySelector("datafog-badge")!
    .shadowRoot!.querySelectorAll<HTMLButtonElement>(
      '.preview li [data-mode="keep"]',
    );
}

export function selectionReply(request: Request) {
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

export function replacementReply(request: Request): unknown {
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

export function watchSent(): ReturnType<typeof vi.fn> {
  const sent = vi.fn((event: Event) => event.preventDefault());
  document.querySelector("#go")!.addEventListener("click", sent);
  return sent;
}

export async function pasteText(
  box: HTMLTextAreaElement,
  text: string,
): Promise<void> {
  box.dispatchEvent(new Event("paste", { bubbles: true, cancelable: true }));
  box.value = text;
  box.dispatchEvent(new Event("input", { bubbles: true }));
  await vi.advanceTimersByTimeAsync(10);
}

/**
 * Register shared Vitest lifecycle hooks for content script tests and return
 * the mutable state object plus bound setup/message helpers.
 *
 * @param recordUsage The file-local hoisted `recordUsage` spy.
 * @returns Shared test state and helpers.
 */
export function setupContentTest(recordUsage: ReturnType<typeof vi.fn>) {
  const env = new ContentTestEnv();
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
    vi.spyOn(MutationObserver.prototype, "observe").mockImplementation(
      function (
        this: MutationObserver,
        target: Node,
        options?: MutationObserverInit,
      ) {
        observe.call(this, target, options);
        cleanups.push(() => this.disconnect());
      },
    );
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

  /**
   * Save checking on or off, as the settings page would.
   *
   * @param enabled Whether checking is on.
   */
  async function setChecking(enabled: boolean): Promise<void> {
    const off = enabled ? [] : [location.hostname];
    env.savedSettings = { ...env.savedSettings, off };
    env.storageListener({ settings: { newValue: { off } } }, "local");
    await vi.advanceTimersByTimeAsync(0);
  }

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
    env.settingsFailure = false;
    env.savedSettings = {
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
            addListener: (added: StorageListener) =>
              (env.storageListener = added),
          },
        },
        runtime: {
          sendMessage: vi.fn((request) =>
            request.type === "settings-get"
              ? Promise.resolve(
                  env.settingsFailure
                    ? { error: "storage_unavailable" }
                    : env.savedSettings,
                )
              : reply(request),
          ),
          onMessage: {
            addListener: (added: TabListener) => (env.tabListener = added),
          },
        },
      },
    });
    beforeLoad?.();
    await import("./content");
    return Array.from(document.querySelectorAll("textarea")).at(-1)!;
  }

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
   * Send a request from the service worker to the content script.
   *
   * @param request The request.
   * @returns The content script's response.
   */
  function fromWorker(
    request: TabRequest | { type: string; [key: string]: unknown },
  ): Promise<unknown> {
    return new Promise((resolve) => env.tabListener(request, {}, resolve));
  }

  return { env, setChecking, start, startBlocking, fromWorker };
}
