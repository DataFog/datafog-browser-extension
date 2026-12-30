import { icon } from "./icons";

export type MaskAction = "replace" | "redact" | "keep";
export function actionControl(
  label: string,
  current: MaskAction | undefined,
  change: (action: MaskAction) => void,
  busy = false,
  reason?: string,
) {
  const group = document.createElement("span");
  group.className = "seg";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  for (const [action, title] of [
    ["replace", "Mask"],
    ["redact", "Redact"],
    ["keep", "Keep"],
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.mode = action;
    button.textContent = title;
    button.setAttribute("aria-pressed", String(action === current));
    button.disabled = busy;
    if (action === "replace" && reason) {
      button.disabled = true;
      button.title = reason;
      button.setAttribute("aria-description", reason);
    }
    button.addEventListener("click", () => change(action));
    group.append(button);
  }
  return group;
}

export function detailCount(count: number) {
  return `${count} ${count === 1 ? "detail" : "details"}`;
}

export function heading(total: number, added: number) {
  if (added && total === added) return `${detailCount(added)} added by you`;
  const found = `${detailCount(total - added)} found`;
  return added ? `${found}, ${added} added by you` : found;
}

/** UTF-16 ranges, like editor selections and PDF findings. */
export function phraseMatches(text: string, phrase: string) {
  if (!phrase.trim()) return [];
  const word = String.raw`[\p{L}\p{M}\p{N}_]`;
  const literal = phrase.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`(?<!${word})${literal}(?!${word})`, "giu");
  return Array.from(text.matchAll(pattern), (m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
}

/**
 * How often a phrase appears across a file's pages.
 *
 * @param pages The pages.
 * @param phrase The phrase.
 * @returns The number of matches on all pages.
 */
export function countMatches(
  pages: readonly { text: string }[],
  phrase: string,
): number {
  return pages.reduce(
    (count, page) => count + phraseMatches(page.text, phrase).length,
    0,
  );
}

export function addField(
  label: string,
  count: (phrase: string) => number,
  add: (phrase: string) => void,
  listed: (phrase: string) => boolean = () => false,
) {
  const form = document.createElement("form");
  form.className = "maskadd";
  const input = document.createElement("input");
  input.placeholder = label;
  input.setAttribute("aria-label", input.placeholder);
  input.autocomplete = "off";
  input.spellcheck = false;
  const matches = document.createElement("span");
  matches.setAttribute("role", "status");
  const button = document.createElement("button");
  button.type = "submit";
  button.title = "Add";
  button.setAttribute("aria-label", "Add");
  button.innerHTML = icon("add");
  form.append(input, matches, button);
  function update() {
    const phrase = input.value.trim();
    const n = phrase ? count(phrase) : 0;
    matches.textContent = !phrase
      ? ""
      : !n
        ? listed(phrase)
          ? "Already listed"
          : "No match"
        : n === 1
          ? "1 match"
          : n + " matches";
    button.disabled = input.disabled || !n;
  }
  input.addEventListener("input", update);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (button.disabled) return;
    const phrase = input.value.trim();
    input.value = "";
    update();
    add(phrase);
  });
  update();
  return { form, input, update };
}

export function explanation(action: MaskAction | undefined) {
  switch (action) {
    case "replace":
      return "Mask saves originals in your vault for use in replies.";
    case "redact":
      return "Originals aren't saved and can't be restored";
    case "keep":
      return "Keep leaves the original text unchanged.";
    default:
      return "Mask saves originals in your vault. Redact doesn’t.";
  }
}
