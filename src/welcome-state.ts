import { SITE_NAMES } from "./site";

/** The read-only tour in Settings omits installation and setup. */
export type WelcomeStep =
  "intro" | "reload" | "practice" | "pdf" | "entities" | "done";

/** Local storage: chat tabs the service worker couldn't reach at install. */
export const UNREACHED_TABS = "unreachedTabs";

/** Local storage: set once the welcome flow is finished or closed. */
export const ONBOARDED = "onboarded";

/**
 * The steps to show, in order, for what this install needs.
 *
 * @param needs What applies.
 * @returns The steps.
 */
export function welcomeSteps(needs: {
  reload: boolean;
  replay?: boolean;
}): WelcomeStep[] {
  const steps: WelcomeStep[] = ["intro"];
  if (needs.reload && !needs.replay) steps.push("reload");
  steps.push("practice", "pdf");
  if (!needs.replay) steps.push("entities", "done");
  return steps;
}

/** Prefer an already-open supported tool, exposing only its public home page. */
export function welcomeTarget(
  tabs: { url?: string; active?: boolean; lastAccessed?: number }[],
): { name: string; url: string } {
  const candidates = tabs.flatMap((tab) => {
    try {
      const url = new URL(tab.url ?? "");
      const site = SITE_NAMES.find(
        (candidate) => candidate.host === url.hostname,
      );
      return site && url.protocol === "https:" ? [{ ...tab, site }] : [];
    } catch {
      return [];
    }
  });
  candidates.sort(
    (a, b) =>
      Number(Boolean(b.active)) - Number(Boolean(a.active)) ||
      (b.lastAccessed ?? 0) - (a.lastAccessed ?? 0),
  );
  const site = candidates[0]?.site ?? SITE_NAMES[0];
  return { name: site.name, url: `https://${site.host}/` };
}
