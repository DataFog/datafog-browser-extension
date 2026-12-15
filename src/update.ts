/**
 * A newer DataFog that Chrome has downloaded but not installed. Chrome
 * installs an update once the extension is idle, which the offscreen document
 * can hold off, so a fix can sit waiting until DataFog restarts.
 */

/** Where the service worker saves the waiting version, in local storage. */
export const PENDING_UPDATE = "pendingUpdate";

const valid = (value: unknown): value is string =>
  typeof value === "string" && /^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(value);

/** Compare numeric manifest versions, treating omitted components as zero. */
export function newerVersion(
  candidate: unknown,
  running: unknown,
): candidate is string {
  if (!valid(candidate) || !valid(running)) return false;
  const next = candidate.split(".").map(Number);
  const current = running.split(".").map(Number);
  for (let i = 0; i < 4; i++) {
    const diff = (next[i] ?? 0) - (current[i] ?? 0);
    if (diff !== 0) return diff > 0;
  }
  return false;
}

export function isPending(pending: unknown): pending is string {
  return newerVersion(pending, chrome.runtime.getManifest().version);
}

/**
 * Whether an update is waiting. If not, ask Chrome to look for one; it
 * downloads any it finds, and the service worker saves its version then.
 *
 * @returns True if an update is waiting now.
 */
export async function updateWaiting(): Promise<boolean> {
  const saved = await chrome.storage.local.get(PENDING_UPDATE);
  if (isPending(saved[PENDING_UPDATE])) return true;
  // Throttled or offline is fine: Chrome also checks on its own schedule
  chrome.runtime.requestUpdateCheck().catch(() => {});
  return false;
}
