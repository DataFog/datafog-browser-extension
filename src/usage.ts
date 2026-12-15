import { panelAllowed, panelTab, PANEL_PAGE } from "./panel-access";
import { CONSENT_KEY, getUsageConsent, type UsageSignal } from "./usage-events";
import { USAGE_EVENTS, type UsageEvent } from "./usage-schema";

export type UsageRequest =
  | { type: "usage-record"; event: UsageSignal }
  | { type: "usage-consent"; enabled: boolean; source: "welcome" | "settings" };

const ENDPOINT =
  "https://datafog-extension-counts.sid-5af.workers.dev/v1/count";
const STATE = "usageCountsV1";
const INSTALL = "firstRunWelcome";
const ALARM = "usage-flush";
const WINDOW = 30 * 86400000;

interface Counts {
  pending: Partial<Record<UsageEvent, number>>;
  activated?: boolean;
  completed?: boolean;
  reachedSix?: boolean;
  recent?: number[];
}

// MV3 can dispatch multiple messages before the first storage write completes.
// Never keep the serial queue waiting on a network operation.
let writes = Promise.resolve();
function serialize<T>(task: () => Promise<T>): Promise<T> {
  const result = writes.then(task);
  writes = result.then(
    () => {},
    () => {},
  );
  return result;
}

async function load(): Promise<Counts> {
  const saved = await chrome.storage.local.get<{ [STATE]?: Counts }>(STATE);
  return saved[STATE] ?? { pending: {} };
}

async function schedule(): Promise<void> {
  if (!(await chrome.alarms.get(ALARM))) {
    await chrome.alarms.create(ALARM, {
      delayInMinutes: 300 + Math.random() * 120,
      periodInMinutes: 360,
    });
  }
}

// An install opens welcome. This session flag expires on browser restart,
// so later Settings changes and developer reloads never backfill installs.
export async function newWelcome(): Promise<void> {
  await chrome.storage.session.set({ [INSTALL]: true });
}

let sending: AbortController | undefined;

async function consent(enabled: boolean, welcome: boolean): Promise<void> {
  const previous = (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
  if (!enabled) {
    sending?.abort();
    await chrome.storage.local.set({ [CONSENT_KEY]: false, [STATE]: null });
    await chrome.alarms.clear(ALARM).catch(() => {});
  } else if (previous !== true) {
    const installed =
      welcome &&
      previous === undefined &&
      (await chrome.storage.session.get(INSTALL))[INSTALL] === true;
    await schedule();
    await chrome.storage.local.set({
      [CONSENT_KEY]: true,
      [STATE]: { pending: installed ? { extension_installed: 1 } : {} },
    });
  }
  await chrome.storage.session.remove(INSTALL).catch(() => {});
}

function increment(state: Counts, event: UsageEvent): void {
  state.pending[event] = Math.min(100, (state.pending[event] ?? 0) + 1);
}

function recent(state: Counts, now: number): number[] {
  return (state.recent ?? [])
    .filter((t) => now - WINDOW < t && t <= now)
    .slice(-5);
}

async function record(event: UsageSignal): Promise<void> {
  if (!(await getUsageConsent())) return;
  const state = await load();
  if (event === "mask_applied") {
    if (state.activated) return;
    state.activated = true;
    increment(state, "first_successful_masking");
  } else {
    if (event === "onboarding_completed") {
      if (state.completed) return;
      state.completed = true;
    }
    if (event === "pdf_processed" && !state.reachedSix) {
      const now = Date.now();
      const prior = recent(state, now);
      if (prior.length === 5) {
        increment(state, "sixth_pdf_within_30_days");
        state.reachedSix = true;
        delete state.recent;
      } else state.recent = [...prior, now];
    }
    increment(state, event);
  }
  await chrome.storage.local.set({ [STATE]: state });
  await schedule();
}

export function handleUsage(
  request: UsageRequest,
  sender: { id?: string; url?: string; tab?: { incognito: boolean } },
): Promise<boolean> {
  return serialize(async () => {
    if (
      sender.id !== chrome.runtime.id ||
      sender.tab?.incognito ||
      chrome.extension?.inIncognitoContext
    )
      return false;
    const page = sender.url?.split(/[?#]/)[0];
    const welcome = page === chrome.runtime.getURL("welcome.html");
    if (request.type === "usage-consent") {
      if (
        typeof request.enabled !== "boolean" ||
        !(
          (welcome && request.source === "welcome") ||
          (page === chrome.runtime.getURL("options.html") &&
            request.source === "settings")
        )
      )
        return false;
      await consent(request.enabled, welcome);
      return true;
    }
    const { event } = request;
    if (event === "onboarding_completed") {
      if (!welcome) return false;
    } else {
      const panel = page === chrome.runtime.getURL(PANEL_PAGE);
      if (panel) {
        const id = panelTab(new URL(sender.url!).search);
        if (id === undefined || (await chrome.tabs.get(id)).incognito)
          return false;
      } else if (!sender.tab || !panelAllowed(sender.url, [])) return false;
      switch (event) {
        case "pdf_processed":
        case "pdf_review_completed":
          if (!panel) return false;
          break;
        case "manual_mask_applied":
        case "mask_applied":
        case "automatic_finding_dismissed":
        case "reversible_masking_used":
        case "restoration_completed":
        case "processing_error":
          break;
        default:
          return false;
      }
    }
    await record(event);
    return true;
  });
}

export async function flushUsage(): Promise<void> {
  const batch = await serialize(async () => {
    if (sending || !(await getUsageConsent())) return undefined;
    const state = await load();
    const prune = Boolean(state.recent?.length);
    if (prune) state.recent = recent(state, Date.now());
    const pending = state.pending;
    // Drain first. A timeout, offline browser or restart may lose a count,
    // but cannot cause retries or send it after a later opt-out.
    if (prune || Object.keys(pending).length)
      await chrome.storage.local.set({ [STATE]: { ...state, pending: {} } });
    if (!Object.keys(pending).length) return undefined;
    sending = new AbortController();
    return { pending, controller: sending };
  });
  if (!batch) return;
  const { pending, controller } = batch;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    await Promise.allSettled(
      USAGE_EVENTS.map(async (event) => {
        const count = pending[event];
        if (
          !count ||
          !Number.isInteger(count) ||
          count < 1 ||
          count > 100 ||
          controller.signal.aborted
        )
          return;
        await fetch(ENDPOINT, {
          method: "POST",
          body: event + ":" + count,
          credentials: "omit",
          cache: "no-store",
          redirect: "error",
          referrerPolicy: "no-referrer",
          signal: controller.signal,
        });
      }),
    );
  } finally {
    clearTimeout(timeout);
    sending = undefined;
  }
}

export function registerUsage(): void {
  chrome.alarms?.onAlarm.addListener(({ name }) => {
    if (name === ALARM) void flushUsage().catch(() => {});
  });
  // Chrome may discard alarms on restart or update.
  void serialize(async () => {
    if (await getUsageConsent()) await schedule();
  });
}
