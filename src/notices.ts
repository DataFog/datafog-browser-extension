/** What datafog says when a part of it isn't working right now. */

/**
 * A part of datafog that isn't working right now: what's down, and what
 * still works.
 */
export interface Notice {
  /** What isn't working, short enough for the badge's tooltip. */
  title: string;
  /** What that means and what still works. */
  body: string;
}

/** While the model that finds names and addresses is down. */
export const MODEL_DOWN: Notice = {
  title: "Names and addresses aren't being checked",
  body: "The model that finds them is currently unavailable. Every other type is still being checked though. datafog will keep trying the model.",
};

/** While the vault can't be opened, so only Mask works. */
export const VAULT_DOWN: Notice = {
  title: "The vault can't be opened right now",
  body: "Values can still be masked, but Reversible mask and restoring originals are unavailable right now. Nothing new is saved until the vault opens. Everything already in the vault stays as it was. datafog will keep trying to open it.",
};

/** Why Reversible mask is turned off while the vault can't be opened. */
export const VAULT_DOWN_REASON =
  "Unavailable because the vault can't be opened right now";

/**
 * Fill a notice banner with a strong title and body text, doing nothing if
 * the banner element is missing.
 *
 * @param banner The banner element, or null if absent.
 * @param notice What isn't working.
 */
export function renderNotice(
  banner: HTMLElement | null,
  { title, body }: Notice,
): void {
  if (!banner) return;
  const heading = banner.ownerDocument.createElement("strong");
  heading.textContent = title;
  banner.replaceChildren(heading, body);
}
