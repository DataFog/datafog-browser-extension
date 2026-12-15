import { panelAllowed, panelTab, PANEL_PAGE } from "./panel-access";
import { CONSENT_KEY, getUsageConsent, type UsageSignal } from "./usage-events";
import {
  isHealthEvent,
  isReleaseVersion,
  USAGE_EVENTS,
  type UsageEvent,
} from "./usage-schema";

export type UsageRequest =
  | { type: "usage-record"; event: UsageSignal }
  | { type: "usage-consent"; enabled: boolean; source: "welcome" | "settings" };

const ENDPOINT =
  "https://datafog-extension-counts.sid-5af.workers.dev/v1/count";
const STATE = "usageCountsV1";
const INSTALL = "firstRunWelcome";
const ALARM = "usage-flush";
const DAY = 86400000;
const WINDOW = 30 * DAY;

interface Counts {
  pending: Partial<Record<UsageEvent, number>>;
  release?: string;
  activated?: boolean;
  activationDeadline?: number;
  activeDay?: number;
  firstPdf?: boolean;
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

// Welcome eligibility lasts one browser session. Keep only the deadline
// until opt-in so time spent in setup counts towards the 24-hour window.
export async function newWelcome(): Promise<void> {
  await chrome.storage.session.set({ [INSTALL]: Date.now() + DAY });
}

let sending: AbortController | undefined;

async function consent(enabled: boolean, welcome: boolean): Promise<void> {
  const previous = (await chrome.storage.local.get(CONSENT_KEY))[CONSENT_KEY];
  if (!enabled) {
    sending?.abort();
    await chrome.storage.local.set({ [CONSENT_KEY]: false, [STATE]: null });
    await chrome.alarms.clear(ALARM).catch(() => {});
  } else if (previous !== true) {
    const marker: unknown =
      welcome && previous === undefined
        ? (await chrome.storage.session.get(INSTALL))[INSTALL]
        : undefined;
    const state: Counts = { pending: {} };
    // A pre-upgrade welcome can still have a boolean marker with no clock.
    if (marker === true || typeof marker === "number") {
      increment(state, "extension_installed");
      if (typeof marker === "number" && marker > Date.now())
        state.activationDeadline = marker;
    }
    await schedule();
    await chrome.storage.local.set({
      [CONSENT_KEY]: true,
      [STATE]: state,
    });
  }
  await chrome.storage.session.remove(INSTALL).catch(() => {});
}

function increment(state: Counts, event: UsageEvent): void {
  if (isHealthEvent(event)) {
    // Record the version when the action happens. Never attribute a mixed
    // queue or an inherited, unversioned queue to the newly installed build.
    const version = chrome.runtime.getManifest().version;
    if (
      !Object.keys(state.pending).some(isHealthEvent) &&
      isReleaseVersion(version)
    )
      state.release = version;
    else if (state.release !== version) delete state.release;
  }
  state.pending[event] = Math.min(100, (state.pending[event] ?? 0) + 1);
}

function recent(state: Counts, now: number): number[] {
  return (state.recent ?? [])
    .filter((t) => now - WINDOW < t && t <= now)
    .slice(-5);
}

function recordPdf(state: Counts, now: number): void {
  // Older clients already kept recent times (possibly expired) or reachedSix.
  if (!state.firstPdf && !state.reachedSix && state.recent === undefined)
    increment(state, "first_pdf_processed");
  state.firstPdf = true;
  if (state.reachedSix) return;
  const prior = recent(state, now);
  if (prior.length === 5) {
    increment(state, "sixth_pdf_within_30_days");
    state.reachedSix = true;
    delete state.recent;
  } else state.recent = [...prior, now];
}

function recordMask(state: Counts, now: number): void {
  increment(state, "masking_completed");
  if (state.activated) return;
  state.activated = true;
  increment(state, "first_successful_masking");
  const end = state.activationDeadline;
  if (end !== undefined && now >= end - DAY && now < end)
    increment(state, "activation_within_24_hours");
  delete state.activationDeadline;
}

async function record(event: UsageSignal): Promise<void> {
  if (!(await getUsageConsent())) return;
  const state = await load();
  const now = Date.now();
  if (event === "mask_applied") recordMask(state, now);
  else {
    if (event === "onboarding_completed") {
      if (state.completed) return;
      state.completed = true;
    }
    if (event === "pdf_processed") recordPdf(state, now);
    increment(state, event);
  }
  // Manual and reversible choices accompany mask_applied. Never count
  // background wakeups, setup or errors as product activity.
  const day = Math.floor(now / DAY);
  if (
    state.activeDay !== day &&
    (event === "mask_applied" ||
      event === "pdf_processed" ||
      event === "pdf_review_completed" ||
      event === "automatic_finding_dismissed" ||
      event === "restoration_completed")
  ) {
    state.activeDay = day;
    increment(state, "active_day");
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
        case "pdf_error":
          if (!panel) return false;
          break;
        case "manual_mask_applied":
        case "mask_applied":
        case "automatic_finding_dismissed":
        case "reversible_masking_used":
        case "restoration_completed":
        case "masking_error":
        case "restoration_error":
        case "vault_error":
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

async function confirmedRelease(release?: string): Promise<string | undefined> {
  if (!isReleaseVersion(release)) return undefined;
  try {
    // getSelf requires no new permission. Exclude unpacked and managed builds,
    // including local test packages with the same manifest version.
    const self = await chrome.management.getSelf();
    if (self.installType === "normal" && self.version === release)
      return release;
  } catch {
    // Missing installation metadata leaves the existing counters unversioned.
  }
  return undefined;
}

export async function flushUsage(): Promise<void> {
  const batch = await serialize(async () => {
    if (sending || !(await getUsageConsent())) return undefined;
    const state = await load();
    const now = Date.now();
    const expired =
      state.activationDeadline !== undefined && state.activationDeadline <= now;
    if (expired) delete state.activationDeadline;
    const inactive =
      state.activeDay !== undefined && state.activeDay < Math.floor(now / DAY);
    if (inactive) delete state.activeDay;
    const prune = Boolean(state.recent?.length);
    if (prune) state.recent = recent(state, now);
    const pending = state.pending;
    const release = state.release;
    delete state.release;
    // Drain first. A timeout, offline browser or restart may lose a count,
    // but cannot cause retries or send it after a later opt-out.
    if (expired || inactive || prune || Object.keys(pending).length)
      await chrome.storage.local.set({ [STATE]: { ...state, pending: {} } });
    if (!Object.keys(pending).length) return undefined;
    sending = new AbortController();
    return { pending, release, controller: sending };
  });
  if (!batch) return;
  const { pending, controller } = batch;
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const release = await confirmedRelease(batch.release);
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
          body:
            event +
            ":" +
            count +
            (release && isHealthEvent(event) ? ":" + release : ""),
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
