import {
  SCOPED_RESTORATION,
  UNVERIFIED_CONVERSATION,
} from "./scoped-restoration";
/** Answer-scoped local display. Provider-owned nodes and marker text are never edited. */
import type {
  ErrorResponse,
  RestoredValue,
  RestoredWithValues,
} from "./messages";
import { answerCopy, type AnswerCopy } from "./answer-copy";
import { icon, iconLabel, SR_ONLY, type IconName } from "./icons";
import type { Site } from "./site";
import { followTheme, unfollowTheme } from "./theme";
import { HOST_TOKENS } from "./tokens";
import { recordUsage } from "./usage-events";
import { recordProcessingFailure } from "./usage-errors";

const CONTROL_ICONS: Record<string, IconName> = {
  "Show originals": "show",
  "Show placeholders": "hide",
  "Reading originals…": "loading",
  "Retry originals": "retry",
};

/** An icon-only toggle; its label stays its accessible name and tooltip. */
function label(button: HTMLButtonElement, text: keyof typeof CONTROL_ICONS) {
  // Replacing the icon between a mouse press and release cancels the click
  if (button.title === text) return;
  button.innerHTML = iconLabel(CONTROL_ICONS[text], text, 16);
  if (text === "Reading originals…")
    button.firstElementChild?.classList.add("spin");
  button.title = text;
  button.setAttribute("aria-pressed", String(text === "Show placeholders"));
}

/**
 * Show a result as an icon, with its words for screen readers.
 *
 * @param note The element to fill.
 * @param text The words, or nothing to clear it.
 * @param name The icon. An alert, for a partial or failed result, by default.
 */
function notice(
  note: HTMLElement,
  text: string,
  name: "alert" | "check" | "loading" = "alert",
): void {
  note.dataset.icon = name;
  note.title = text.trim();
  note.innerHTML = text
    ? `${icon(name, 14)}<span class="sr">${text.replace(/[&<>]/g, "")}</span>`
    : "";
  if (name === "loading") note.firstElementChild?.classList.add("spin");
}

export const MARKER = /\[\[[A-Z0-9_]+\]\]/;
interface Reveal {
  host: HTMLElement;
  visibility: string;
  priority: string;
  minHeight: string;
  heightPriority: string;
  resize: ResizeObserver;
  values: readonly RestoredValue[];
  appearance: string;
}
const reveals = new Map<HTMLElement, Reveal>();

function appearanceOf(answer: HTMLElement): string {
  const style = getComputedStyle(answer);
  return `${style.color}|${style.backgroundColor}|${style.colorScheme}`;
}

/** Refresh only the local presentation when the provider's palette changes. */
function refreshAppearance(answer: HTMLElement, force = false): void {
  const reveal = reveals.get(answer);
  if (!reveal || !providerVisible(answer)) return;
  if (force || appearanceOf(answer) !== reveal.appearance)
    showOriginals(answer, reveal.values, false);
}

const ACTIVE_TAGS = "script, style, link, meta, iframe, object, embed, source";
const ALLOWED_ATTRIBUTES = new Set([
  "colspan",
  "rowspan",
  "start",
  "viewbox",
  "d",
]);

function hasStyle(
  element: Element,
): element is Element & ElementCSSInlineStyle {
  return (
    "style" in element &&
    typeof element.style === "object" &&
    element.style !== null &&
    "setProperty" in element.style
  );
}

function copyDisplayTree(source: Element, copy: Element): void {
  const styles = getComputedStyle(source);
  // A display copy must not activate provider handlers or reload remote media.
  for (const attribute of Array.from(copy.attributes)) {
    if (!ALLOWED_ATTRIBUTES.has(attribute.name.toLowerCase()))
      copy.removeAttribute(attribute.name);
  }
  if (hasStyle(copy)) {
    for (const property of Array.from(styles)) {
      const value = styles.getPropertyValue(property);
      if (!/url\s*\(/i.test(value)) copy.style.setProperty(property, value);
    }
    copy.style.pointerEvents = "none";
  }
  const sourceChildren = Array.from(source.children);
  const copyChildren = Array.from(copy.children);
  for (let i = 0; i < sourceChildren.length && i < copyChildren.length; i++) {
    const childSource = sourceChildren[i];
    const childCopy = copyChildren[i];
    if (childCopy.matches(ACTIVE_TAGS)) {
      childCopy.remove();
      continue;
    }
    copyDisplayTree(childSource, childCopy);
  }
}

/** Copy presentation into an extension-owned closed shadow tree. */
function displayClone(source: HTMLElement): HTMLElement {
  const clone = source.cloneNode(true);
  if (!(clone instanceof HTMLElement)) throw new Error("display_clone_failed");
  copyDisplayTree(source, clone);
  clone.style.position = "static";
  clone.style.margin = "0";
  clone.style.width = "100%";
  clone.style.height = "auto";
  clone.style.visibility = "visible";
  return clone;
}

function position(answer: HTMLElement, host: HTMLElement): void {
  const box = answer.getBoundingClientRect();
  host.style.left = `${box.left}px`;
  host.style.top = `${box.top}px`;
  host.style.width = `${box.width}px`;
}

/** Reveal all known occurrences in one answer; other answers stay independent. */
export function showOriginals(
  answer: Element,
  restored: readonly RestoredValue[],
  animate = true,
): number {
  if (!(answer instanceof HTMLElement)) return 0;
  hideOriginals(answer);
  const values = new Map(restored.map((item) => [item.marker, item.original]));
  const clone = displayClone(answer);
  const walker = document.createTreeWalker(clone, NodeFilter.SHOW_TEXT);
  const nodes: Node[] = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode())
    nodes.push(node);
  let shown = 0;
  for (const node of nodes) {
    const text = node.nodeValue ?? "";
    const fragment = document.createDocumentFragment();
    let last = 0;
    for (const match of text.matchAll(new RegExp(MARKER, "g"))) {
      const original = values.get(match[0]);
      if (original === undefined) continue;
      fragment.append(text.slice(last, match.index));
      const value = document.createElement("span");
      value.className = animate ? "restored-value revealing" : "restored-value";
      value.textContent = original;
      value.title = `Local original for ${match[0]}`;
      value.setAttribute("aria-description", value.title);
      value.tabIndex = 0;
      value.style.cssText =
        "pointer-events:auto;text-decoration:underline dotted;text-underline-offset:3px;background:color-mix(in srgb,#C0362C 7%,transparent);border-radius:2px;cursor:help;";
      fragment.append(value);
      last = match.index + match[0].length;
      shown++;
    }
    if (last) {
      fragment.append(text.slice(last));
      node.parentNode?.replaceChild(fragment, node);
    }
  }
  if (!shown) return 0;
  const host = document.createElement("datafog-original");
  host.style.cssText =
    "position:fixed;z-index:2147483645;pointer-events:none;display:block;";
  const root = host.attachShadow({ mode: "closed" });
  const style = document.createElement("style");
  style.textContent = `
    .restored-value.revealing { animation-name: original-in; animation-duration: 0.14s; animation-timing-function: ease-out; }
    @keyframes original-in { from { opacity: 0; } to { opacity: 1; } }
    @media (prefers-reduced-motion: reduce) {
      .restored-value.revealing { animation: none; }
    }
  `;
  root.append(clone, style);
  const resize = new ResizeObserver(() => {
    answer.style.setProperty(
      "min-height",
      `${clone.getBoundingClientRect().height}px`,
      "important",
    );
    position(answer, host);
  });
  reveals.set(answer, {
    host,
    visibility: answer.style.getPropertyValue("visibility"),
    priority: answer.style.getPropertyPriority("visibility"),
    minHeight: answer.style.getPropertyValue("min-height"),
    heightPriority: answer.style.getPropertyPriority("min-height"),
    resize,
    values: restored.map((value) => ({ ...value })),
    appearance: appearanceOf(answer),
  });
  watchReveals();
  answer.style.setProperty("visibility", "hidden", "important");
  document.documentElement.append(host);
  position(answer, host);
  resize.observe(clone);
  return shown;
}

/** Hide one answer, or clean up every extension-owned reveal. No storage write. */
export function hideOriginals(answer?: Element): void {
  for (const [element, reveal] of reveals) {
    if (answer && element !== answer) continue;
    element.style.setProperty("visibility", reveal.visibility, reveal.priority);
    reveal.resize.disconnect();
    element.style.setProperty(
      "min-height",
      reveal.minHeight,
      reveal.heightPriority,
    );
    reveal.host.remove();
    reveals.delete(element);
  }
  unwatchReveals();
}

/** Provider-hidden conversations must not retain an extension-owned reveal. */
function providerVisible(answer: HTMLElement): boolean {
  if (!answer.isConnected) return false;
  for (
    let element: HTMLElement | null = answer;
    element;
    element = element.parentElement
  ) {
    const style = getComputedStyle(element);
    if (element.hidden || style.display === "none" || style.opacity === "0")
      return false;
    // Only our own source visibility mask is excluded from the visibility check.
    if (
      !(element === answer && reveals.has(answer)) &&
      (style.visibility === "hidden" || style.visibility === "collapse")
    )
      return false;
  }
  return true;
}

function reposition(): void {
  for (const [answer, reveal] of reveals) {
    if (!providerVisible(answer)) hideOriginals(answer);
    else position(answer, reveal.host);
  }
}
let revealListeners: AbortController | null = null;
let repositionFrame = 0;

function scheduleReposition(): void {
  if (repositionFrame || !reveals.size) return;
  repositionFrame = requestAnimationFrame(() => {
    repositionFrame = 0;
    reposition();
  });
}

function watchReveals(): void {
  if (revealListeners) return;
  revealListeners = new AbortController();
  const { signal } = revealListeners;
  window.addEventListener("scroll", scheduleReposition, {
    capture: true,
    signal,
  });
  window.addEventListener("resize", scheduleReposition, { signal });
  window.matchMedia?.("(prefers-color-scheme: dark)").addEventListener(
    "change",
    () => {
      for (const answer of Array.from(reveals.keys()))
        refreshAppearance(answer, true);
    },
    { signal },
  );
}

function unwatchReveals(): void {
  if (reveals.size > 0 || !revealListeners) return;
  revealListeners.abort();
  revealListeners = null;
  if (repositionFrame) {
    cancelAnimationFrame(repositionFrame);
    repositionFrame = 0;
  }
}

/** Explicit per-answer read and visibility states. */
type AnswerState = "probing" | "hidden" | "reading" | "shown" | "failed";
interface AnswerControl {
  text: string;
  version: number;
  state: AnswerState;
  host: HTMLElement;
  button: HTMLButtonElement;
  copy: HTMLButtonElement;
  copying: boolean;
  note: HTMLSpanElement;
}

const textOf = (answer: HTMLElement) => answer.textContent ?? "";

/**
 * Write a restored answer with its formatting, or its plain text.
 *
 * @param copy The answer's Markdown and HTML, when it could be rebuilt.
 * @param fallback The restored plain text.
 */
async function writeClipboard(
  copy: AnswerCopy | null,
  fallback: string,
): Promise<void> {
  if (!copy || typeof ClipboardItem === "undefined") {
    await navigator.clipboard.writeText(copy?.text ?? fallback);
    return;
  }
  await navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": new Blob([copy.text], { type: "text/plain" }),
      "text/html": new Blob([copy.html], { type: "text/html" }),
    }),
  ]);
}

/** How long an answer stays unchanged before its missing row is given up on. */
const ROW_WAIT_MS = 2000;

/** Minimum gap between observer-driven answer scans during streaming. */
const UPDATE_INTERVAL_MS = 200;

function isRelevantMutation(mutation: MutationRecord): boolean {
  return (
    mutation.type !== "attributes" ||
    (mutation.target instanceof HTMLElement &&
      !mutation.target.closest(
        "datafog-original, datafog-answer-control, datafog-badge",
      ))
  );
}

/** One control in each answer's action row, invalidated by streaming and redraws. */
export function watchAnswers(
  site: Site,
  read: (text: string) => Promise<RestoredWithValues | ErrorResponse>,
): { dispose: () => void; refresh: () => void } {
  const controls = new Map<HTMLElement, AnswerControl>();
  const answerSelector = site.answers.join(",");
  let stopped = false;
  let scheduled = false;
  let dirty = false;
  let throttleTimer: ReturnType<typeof setTimeout> | undefined;
  const valid = (
    answer: HTMLElement,
    control: AnswerControl,
    version: number,
  ) =>
    !stopped &&
    providerVisible(answer) &&
    controls.get(answer) === control &&
    control.version === version &&
    textOf(answer) === control.text;

  function actionRow(answer: HTMLElement): HTMLElement | null {
    // Current ChatGPT responses nest renderer wrappers deeply inside a turn.
    // Traverse to the provider's turn boundary, never into a neighboring turn.
    const boundary = answer.parentElement?.closest(
      site.answerContainer ?? "article",
    );
    let scope: HTMLElement | null = answer;
    for (let depth = 0; scope; depth++, scope = scope.parentElement) {
      if (!boundary && depth >= 5) break;
      const row = scope.querySelector<HTMLElement>(
        site.answerActions ?? "[data-actions], [role='toolbar']",
      );
      if (row) return row;
      if (scope === boundary) break;
      if (
        (scope.parentElement?.querySelectorAll(answerSelector).length ?? 0) > 1
      )
        break;
    }
    return null;
  }

  const settling = new WeakMap<
    HTMLElement,
    { text: string; ready: boolean; timer: ReturnType<typeof setTimeout> }
  >();
  const settlingTimers = new Set<ReturnType<typeof setTimeout>>();

  /**
   * Put a control in its answer's action row. A site that changed its markup
   * may have no row DataFog knows, so once the answer stops changing the
   * control goes right below it instead.
   *
   * @param answer The answer.
   * @param text The answer's text now.
   * @returns Places a host, or null while the row may still be on its way.
   */
  function placeFor(
    answer: HTMLElement,
    text: string,
  ): ((host: HTMLElement) => void) | null {
    const row = actionRow(answer);
    if (row) {
      const seen = settling.get(answer);
      if (seen) {
        clearTimeout(seen.timer);
        settlingTimers.delete(seen.timer);
        settling.delete(answer);
      }
      return (host) => {
        if (host.parentElement !== row) row.append(host);
      };
    }
    const seen = settling.get(answer);
    if (seen?.text !== text) {
      if (seen) {
        clearTimeout(seen.timer);
        settlingTimers.delete(seen.timer);
      }
      const entry = {
        text,
        ready: false,
        timer: setTimeout(() => {
          settlingTimers.delete(entry.timer);
          entry.ready = true;
          flushOwn(update);
        }, ROW_WAIT_MS),
      };
      settlingTimers.add(entry.timer);
      settling.set(answer, entry);
      return null;
    }
    if (!seen.ready) return null;
    return (host) => {
      if (host.previousSibling !== answer) answer.after(host);
    };
  }

  async function probe(
    answer: HTMLElement,
    control: AnswerControl,
  ): Promise<void> {
    if (SCOPED_RESTORATION) {
      hideOriginals(answer);
      control.host.hidden = false;
      control.button.hidden = true;
      control.copy.hidden = true;
      control.button.disabled = true;
      control.copy.disabled = true;
      control.state = "failed";
      control.note.textContent = UNVERIFIED_CONVERSATION;
      return;
    }
    const version = control.version;
    const response = await read(control.text);
    if (!valid(answer, control, version) || control.state !== "probing") return;
    if ("error" in response) {
      control.state = "failed";
      control.host.hidden = true;
      return;
    }
    control.state = "hidden";
    control.host.hidden = response.values.length === 0;
    if (!control.copying)
      notice(
        control.note,
        response.unrestored ? " Some placeholders are unavailable." : "",
      );
  }

  async function toggle(
    answer: HTMLElement,
    control: AnswerControl,
  ): Promise<void> {
    if (SCOPED_RESTORATION || control.state === "reading") return;
    if (textOf(answer) !== control.text) {
      flushOwn(update);
      if (controls.get(answer) !== control) return;
    }
    if (control.state === "shown") {
      flushOwn(() => hideOriginals(answer));
      control.state = "hidden";
      label(control.button, "Show originals");
      return;
    }
    control.state = "reading";
    control.button.disabled = true;
    label(control.button, "Reading originals…");
    const version = control.version;
    const response = await read(control.text);
    if (!valid(answer, control, version)) return;
    control.button.disabled = false;
    if ("error" in response) {
      control.state = "failed";
      recordProcessingFailure("restore", response.error);
      label(control.button, "Retry originals");
      notice(
        control.note,
        " Originals unavailable. Placeholders are unchanged.",
      );
      return;
    }
    let shown = 0;
    flushOwn(() => {
      shown = showOriginals(answer, response.values);
    });
    if (shown) recordUsage("restoration_completed");
    control.state = shown ? "shown" : "hidden";
    label(control.button, shown ? "Show placeholders" : "Show originals");
    control.host.hidden = shown === 0;
    notice(
      control.note,
      response.unrestored ? " Some placeholders could not be restored." : "",
    );
  }

  async function copyOriginals(
    answer: HTMLElement,
    control: AnswerControl,
  ): Promise<void> {
    if (SCOPED_RESTORATION || control.copying) return;
    if (textOf(answer) !== control.text) {
      flushOwn(update);
      if (controls.get(answer) !== control) return;
    }
    control.copying = true;
    control.copy.disabled = true;
    const version = control.version;
    notice(control.note, "Reading originals for copy…", "loading");
    try {
      const response = await read(control.text);
      if (!valid(answer, control, version)) return;
      if ("error" in response) {
        recordProcessingFailure("restore", response.error);
        notice(
          control.note,
          "Originals unavailable. Nothing was copied. Try again.",
        );
        return;
      }
      // Validate immediately before the clipboard write, never after a stale read.
      await writeClipboard(answerCopy(answer, response.values), response.text);
      if (response.restored > 0) recordUsage("restoration_completed");
      if (valid(answer, control, version))
        notice(
          control.note,
          response.unrestored
            ? "Copied with originals. Placeholders without a saved original stay as they are."
            : "Copied with originals.",
          response.unrestored ? "alert" : "check",
        );
    } catch {
      if (valid(answer, control, version))
        notice(control.note, "Couldn't copy originals. Try again.");
    } finally {
      if (controls.get(answer) === control && version === control.version) {
        control.copying = false;
        control.copy.disabled = false;
      }
    }
  }

  function update(): void {
    scheduled = false;
    if (stopped) return;
    const answers = new Set<HTMLElement>();
    for (const selector of site.answers) {
      for (const answer of document.querySelectorAll<HTMLElement>(selector))
        if (providerVisible(answer)) answers.add(answer);
      if (answers.size) break;
    }
    for (const [answer, control] of controls) {
      if (answers.has(answer) && answer.isConnected) continue;
      hideOriginals(answer);
      control.host.remove();
      unfollowTheme(control.host);
      controls.delete(answer);
    }
    for (const answer of answers) {
      const text = textOf(answer);
      let control = controls.get(answer);
      if (!MARKER.test(text)) {
        if (control) {
          hideOriginals(answer);
          control.host.remove();
          unfollowTheme(control.host);
          controls.delete(answer);
        }
        continue;
      }
      const place = placeFor(answer, text);
      if (!place) {
        // Its text moved on, so a control below it would act on old text
        if (control && control.text !== text) {
          hideOriginals(answer);
          control.host.remove();
          unfollowTheme(control.host);
          controls.delete(answer);
        }
        continue;
      }
      if (!control) {
        const host = document.createElement("datafog-answer-control");
        host.hidden = true;
        const root = host.attachShadow({ mode: "closed" });
        followTheme(host);
        const style = document.createElement("style");
        // Sized and colored to sit among the site's own icon buttons
        style.textContent = `${HOST_TOKENS}
          :host { display:inline-flex; align-items:center; gap:2px; }
          :host([hidden]) { display:none; }
          ${SR_ONLY}
          button[hidden]{display:none} button { display:inline-grid; place-items:center; width:32px; height:32px; padding:0; border:0; border-radius:8px; background:transparent; color:inherit; opacity:0.75; cursor:pointer; }
          button:hover { opacity:1; background:color-mix(in srgb, currentColor 10%, transparent); }
          button:focus-visible { outline:2px solid var(--df-focus); outline-offset:1px; }
          button[aria-pressed="true"] { opacity:1; color:var(--df-accent-text); }
          button:disabled { cursor:default; }
          .copy-originals { display:inline-flex; gap:5px; width:auto; padding:0 6px; font:12px var(--df-sans); }
          span[role="status"] { display:inline-grid; place-items:center; color:var(--df-accent-text); }
          span[data-icon="check"], span[data-icon="loading"] { color:inherit; }
          .spin { animation: spin 1s linear infinite; }
          @keyframes spin { to { transform: rotate(360deg); } }
          @media (prefers-reduced-motion: reduce) { .spin { animation:none; } }`;
        const button = document.createElement("button");
        button.type = "button";
        label(button, "Show originals");
        const note = document.createElement("span");
        note.setAttribute("role", "status");
        const copy = document.createElement("button");
        copy.type = "button";
        copy.className = "copy-originals";
        copy.innerHTML = `${icon("copy", 14)}Copy with originals`;
        copy.title =
          "Copy this answer with available originals. The site's Copy keeps placeholders.";
        root.append(style, button, copy, note);
        control = {
          text,
          version: 1,
          state: "probing",
          host,
          button,
          copy,
          copying: false,
          note,
        };
        controls.set(answer, control);
        const current = control;
        button.addEventListener("click", () => void toggle(answer, current));
        copy.addEventListener(
          "click",
          () => void copyOriginals(answer, current),
        );
        place(host);
        void probe(answer, control);
      } else {
        place(control.host);
        if (control.text === text) {
          refreshAppearance(answer);
          continue;
        }
        hideOriginals(answer);
        control.text = text;
        control.version++;
        control.copying = false;
        control.copy.disabled = false;
        control.state = "probing";
        // Left in place, since hiding it mid-click would lose the click. The
        // probe hides it if the new text has nothing to restore.
        control.button.disabled = false;
        label(control.button, "Show originals");
        void probe(answer, control);
      }
    }
  }
  function flushOwn(run: () => void): void {
    const before = observer.takeRecords();
    run();
    observer.takeRecords();
    if (before.some(isRelevantMutation)) scheduleUpdate();
  }

  function runThrottled(): void {
    if (stopped) return;
    dirty = false;
    flushOwn(update);
    throttleTimer = setTimeout(() => {
      throttleTimer = undefined;
      if (!stopped && dirty) runThrottled();
    }, UPDATE_INTERVAL_MS);
  }

  function scheduleUpdate(): void {
    if (stopped) return;
    if (throttleTimer !== undefined) {
      dirty = true;
      return;
    }
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      scheduled = false;
      runThrottled();
    });
  }

  function hideStaleReveals(): void {
    for (const answer of Array.from(reveals.keys())) {
      const control = controls.get(answer);
      if (
        !providerVisible(answer) ||
        (control && textOf(answer) !== control.text)
      ) {
        flushOwn(() => hideOriginals(answer));
        if (control && control.state === "shown") {
          control.state = "hidden";
          label(control.button, "Show originals");
        }
      }
    }
  }

  const observer = new MutationObserver((mutations) => {
    if (!mutations.some(isRelevantMutation)) return;
    hideStaleReveals();
    scheduleUpdate();
  });
  observer.observe(document.documentElement, {
    childList: true,
    characterData: true,
    attributes: true,
    attributeFilter: ["class", "style", "hidden"],
    subtree: true,
  });
  flushOwn(update);
  return {
    refresh: () => {
      for (const [answer, control] of controls) {
        hideOriginals(answer);
        control.version++;
        control.copying = false;
        control.copy.disabled = false;
        control.state = "probing";
        control.host.hidden = true;
        control.button.disabled = false;
        label(control.button, "Show originals");
        void probe(answer, control);
      }
      flushOwn(update);
    },
    dispose: () => {
      stopped = true;
      dirty = false;
      if (throttleTimer !== undefined) {
        clearTimeout(throttleTimer);
        throttleTimer = undefined;
      }
      observer.disconnect();
      for (const timer of settlingTimers) clearTimeout(timer);
      settlingTimers.clear();
      hideOriginals();
      for (const [, control] of controls) {
        control.host.remove();
        unfollowTheme(control.host);
      }
      controls.clear();
    },
  };
}
