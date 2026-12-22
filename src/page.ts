/**
 * Watches the page for sends and attached files. Listens in the capture phase,
 * ahead of the site's own handlers, on events rather than the site's markup,
 * since those survive redesigns.
 */

import { siteFor, type Site } from "./site";

const consume = (event: KeyboardEvent) => {
  event.preventDefault();
  event.stopImmediatePropagation();
};

export interface PageEvents {
  /**
   * The user asked to send; one send can report more than once. A key held
   * down reports as a repeat. Returning false stops the send.
   */
  send: (repeat: boolean) => boolean;
  /** The user attached a file. */
  files: () => void;
  reviewControl?: (target: EventTarget | null) => boolean;
  reviewKey?: (event: KeyboardEvent) => boolean;
  popupKey?: (event: KeyboardEvent) => boolean;
}

/**
 * Start watching the page.
 *
 * @param findComposer Finds the current chat box.
 * @param events Called as things happen.
 * @param site The chat site.
 * @returns Stop watching and remove all document listeners.
 */
export function watchPage(
  findComposer: () => HTMLElement | null,
  events: PageEvents,
  site: Site = siteFor(location.hostname),
): () => void {
  const controller = new AbortController();
  const capture = { capture: true, signal: controller.signal };

  const inForm = (target: EventTarget | null): boolean => {
    const composer = findComposer();
    return (
      target instanceof Node &&
      Boolean((composer?.closest(site.box) ?? composer)?.contains(target))
    );
  };

  const ask = (event: Event, repeat = false): void => {
    if (events.send(repeat)) return;
    // Ahead of the site's handlers, so they never see the send
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  // Swallow the whole physical Enter press, even when the async write
  // finishes before the user releases it and the composer regains focus.
  let applyingEnter = false;
  if (events.reviewKey) {
    window.addEventListener(
      "keydown",
      (event) => {
        if (event.key === "Enter" && applyingEnter && event.repeat) {
          consume(event);
          return;
        }
        if (event.key === "Enter") applyingEnter = false;
        if (event.key === "Enter" && events.reviewControl?.(event.target)) {
          // Allow native button activation, but shield the chat from the
          // keydown and its release even if the button disappears on click.
          applyingEnter = true;
          event.stopImmediatePropagation();
          if (event.isComposing || event.repeat) event.preventDefault();
          return;
        }
        const composer = findComposer();
        if (
          event.target instanceof Node &&
          composer?.contains(event.target) &&
          events.reviewKey?.(event)
        ) {
          if (event.key === "Enter") applyingEnter = true;
          consume(event);
        }
      },
      capture,
    );
    for (const type of ["keypress", "keyup"] as const)
      window.addEventListener(
        type,
        (event) => {
          if (!applyingEnter || event.key !== "Enter") return;
          consume(event);
          if (type === "keyup") applyingEnter = false;
        },
        capture,
      );
  }

  document.addEventListener(
    "keydown",
    (event) => {
      const composer = findComposer();
      const withinComposer =
        event.target instanceof Node &&
        Boolean(composer?.contains(event.target));
      if (withinComposer && events.popupKey?.(event)) {
        event.preventDefault();
        event.stopImmediatePropagation();
        return;
      }
      const newline = event.shiftKey || event.isComposing;
      if (event.key === "Enter" && !newline && inForm(event.target))
        ask(event, event.repeat);
    },
    capture,
  );
  document.addEventListener(
    "click",
    (event) => {
      const { target } = event;
      const button =
        target instanceof Element ? target.closest(site.sendButtons) : null;
      if (button && inForm(button)) ask(event);
    },
    capture,
  );
  document.addEventListener(
    "submit",
    (event) => {
      if (inForm(event.target)) ask(event);
    },
    capture,
  );

  document.addEventListener(
    "change",
    ({ target }) => {
      if (target instanceof HTMLInputElement && target.type === "file")
        events.files();
    },
    capture,
  );
  document.addEventListener(
    "paste",
    ({ clipboardData }) => {
      if (clipboardData?.files.length) events.files();
    },
    capture,
  );
  // Chat sites take a dropped file anywhere on the page
  document.addEventListener(
    "drop",
    ({ dataTransfer }) => {
      if (dataTransfer?.types.includes("Files")) events.files();
    },
    capture,
  );

  return () => controller.abort();
}

/**
 * Send what's in the chat box, as if the user had pressed the send button.
 *
 * @param composer The chat box.
 * @param site The chat site.
 */
export function clickSend(
  composer: HTMLElement,
  site: Site = siteFor(location.hostname),
): void {
  const box = composer.closest(site.box);
  const button = box?.querySelector<HTMLButtonElement>(
    `:is(${site.sendButtons}):not(:disabled)`,
  );
  if (button) button.click();
  else if (box instanceof HTMLFormElement) box.requestSubmit();
}
