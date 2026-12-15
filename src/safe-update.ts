import { isPending, PENDING_UPDATE } from "./update";

// Read live predicates synchronously immediately before reload. Closing a
// window drops its guard without leaving stale flags in storage or a worker.
type View = Window & { datafogUpdateIdle?: () => boolean };

export function guardUpdates(idle: () => boolean): void {
  (window as View).datafogUpdateIdle = idle;
}

export function viewsIdle(views: View[]): boolean {
  return views.every((view) => {
    const path = view.location.pathname;
    if (
      path !== "/panel.html" &&
      path !== "/options.html" &&
      path !== "/welcome.html"
    )
      return true;
    // A still-loading view may not have registered its guard yet.
    return view.datafogUpdateIdle?.() === true;
  });
}

async function checkUpdate(): Promise<boolean> {
  const saved = await chrome.storage.local.get(PENDING_UPDATE);
  if (!isPending(saved[PENDING_UPDATE])) return false;
  const idle: unknown = await chrome.runtime.sendMessage({
    type: "update-idle",
  });
  return idle === true;
}

/** Explicit restarts only. Chrome still controls automatic updates when idle. */
export async function applyPendingUpdate(): Promise<boolean> {
  let timer: number | undefined;
  try {
    // An unresponsive tab should defer this attempt, never trigger a late
    // restart when the user has already returned to work.
    const timeout = new Promise<boolean>((resolve) => {
      timer = window.setTimeout(() => resolve(false), 2000);
    });
    if (!(await Promise.race([checkUpdate(), timeout]))) return false;
    const views = chrome.extension.getViews();
    if (!views.includes(window) || !viewsIdle(views)) return false;
    chrome.runtime.reload();
    return true;
  } catch {
    return false;
  } finally {
    window.clearTimeout(timer);
  }
}
