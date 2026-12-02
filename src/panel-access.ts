import { HOSTS } from "./site";

/** The side panel's page. Each tab gets its own panel, named for the tab. */
export const PANEL_PAGE = "panel.html";

/** The toolbar popup shown where the side panel doesn't open. */
export const UNAVAILABLE_POPUP = "unavailable.html";

/**
 * Whether a tab may have the side panel: only on a supported chat site that
 * checking is turned on for.
 *
 * @param url The tab's address. Chrome leaves it out for sites datafog has
 *   no access to.
 * @param off The hosts checking is turned off for.
 * @returns True if the panel may open there.
 */
export function panelAllowed(url: string | undefined, off: string[]): boolean {
  try {
    const { protocol, hostname } = new URL(url ?? "");
    return (
      protocol === "https:" &&
      HOSTS.includes(hostname) &&
      !off.includes(hostname)
    );
  } catch {
    return false;
  }
}

/**
 * The side panel's address for one tab.
 *
 * @param tabId The tab.
 * @returns The panel page, naming the tab it belongs to.
 */
export function panelPath(tabId: number): string {
  return `${PANEL_PAGE}?tab=${tabId}`;
}

/**
 * The tab a side panel belongs to, from its address.
 *
 * @param search The panel's query string.
 * @returns The tab's id, or undefined if it isn't named.
 */
export function panelTab(search: string): number | undefined {
  const value = new URLSearchParams(search).get("tab");
  const tab = Number(value);
  return value && Number.isInteger(tab) ? tab : undefined;
}
