import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { RELEASE_VERSIONS } from "./usage-schema";
import { flushUsage, handleUsage, newWelcome, registerUsage } from "./usage";
import {
  CONSENT_KEY,
  recordUsage,
  setUsageConsent,
  type UsageSignal,
} from "./usage-events";

const release = RELEASE_VERSIONS[0];
const id = "a".repeat(32);
const getURL = (path: string) => "chrome-extension://" + id + "/" + path;
const welcome = { id, url: getURL("welcome.html") };
const settings = { id, url: getURL("options.html") };
const panel = { id, url: getURL("panel.html?tab=7") };
const chat = {
  id,
  url: "https://chatgpt.com/",
  tab: { incognito: false },
};
const post = vi.fn<typeof fetch>();
const create = vi.fn();
let local: Record<string, unknown>;
let session: Record<string, unknown>;
function storage(data: Record<string, unknown>) {
  return {
    get: async (key: string) => structuredClone({ [key]: data[key] }),
    set: async (value: object) => {
      Object.assign(data, structuredClone(value));
    },
    remove: async (key: string) => {
      delete data[key];
    },
  };
}
beforeEach(() => {
  local = {};
  session = {};
  vi.stubGlobal(
    "fetch",
    post.mockReset().mockResolvedValue(new Response(null, { status: 204 })),
  );
  vi.stubGlobal("chrome", {
    runtime: { id, getURL, getManifest: () => ({ version: release }) },
    management: {
      getSelf: async () => ({ installType: "development", version: release }),
    },
    tabs: { get: async () => ({ incognito: false }) },
    storage: { local: storage(local), session: storage(session) },
    alarms: {
      get: async () => undefined,
      create: create.mockReset(),
      clear: async () => true,
      onAlarm: { addListener: vi.fn() },
    },
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const consent = (enabled = true, source: "welcome" | "settings" = "settings") =>
  handleUsage(
    { type: "usage-consent", enabled, source },
    source === "welcome" ? welcome : settings,
  );
const record = (
  event: UsageSignal,
  sender: Parameters<typeof handleUsage>[1] = chat,
) => handleUsage({ type: "usage-record", event }, sender);
const bodies = () => post.mock.calls.map(([, init]) => init?.body);

test("no counters, schedule or uploads without explicit local consent", async () => {
  registerUsage();
  await record("mask_applied");
  await flushUsage();
  expect(local).toEqual({});
  local[CONSENT_KEY] = "true";
  await record("pdf_processed", panel);
  await flushUsage();
  expect(local.usageCountsV1).toBeUndefined();
  expect(create).not.toHaveBeenCalled();
  expect(post).not.toHaveBeenCalled();
});
test("only an opt-in during the install welcome counts acquisition and completion is latched", async () => {
  await newWelcome();
  await consent(true, "welcome");
  await record("onboarding_completed", welcome);
  await consent(true, "welcome");
  await record("onboarding_completed", welcome);
  await flushUsage();
  await consent(false);
  await consent(true, "welcome");
  await flushUsage();
  expect(bodies()).toEqual(["extension_installed:1", "onboarding_completed:1"]);
});
test("later Settings opt-in doesn't replay any previous activity", async () => {
  await newWelcome();
  await record("mask_applied");
  await consent();
  await flushUsage();
  expect(post).not.toHaveBeenCalled();
  expect(create).toHaveBeenCalledWith(
    "usage-flush",
    expect.objectContaining({ periodInMinutes: 360 }),
  );
});
test("rejects forged consent, derived events, private contexts and wrong surfaces", async () => {
  const request = {
    type: "usage-consent",
    source: "welcome",
    enabled: true,
  } as const;
  for (const sender of [chat, settings, { ...welcome, id: "other" }])
    expect(await handleUsage(request, sender)).toBe(false);
  await consent();
  for (const event of [
    "extension_installed",
    "first_successful_masking",
    "active_day",
    "activation_within_24_hours",
    "first_pdf_processed",
    "masking_completed",
    "pdf_error",
    "foo",
    "pdf_processed",
    "onboarding_completed",
  ])
    // @ts-expect-error Simulate untyped messages received at runtime.
    expect(await record(event)).toBe(false);
  expect(
    await record("mask_applied", {
      ...chat,
      tab: { incognito: true },
    }),
  ).toBe(false);
  Object.assign(chrome.tabs, { get: async () => ({ incognito: true }) });
  expect(await record("pdf_processed", panel)).toBe(false);
  await flushUsage();
  expect(post).not.toHaveBeenCalled();
});
test("unpacked installations cap each batch and send unversioned counts without retries", async () => {
  await consent();
  await Promise.all([
    record("mask_applied"),
    record("mask_applied"),
    ...Array.from({ length: 105 }, () => record("manual_mask_applied")),
  ]);
  post.mockRejectedValue(new Error("offline"));
  await flushUsage();
  await record("mask_applied");
  await flushUsage();
  expect(bodies()).toEqual([
    "first_successful_masking:1",
    "manual_mask_applied:100",
    "masking_completed:2",
    "active_day:1",
    "masking_completed:1",
  ]);
  for (const [url, init] of post.mock.calls) {
    expect(url).toBe(
      "https://datafog-extension-counts.sid-5af.workers.dev/v1/count",
    );
    expect(init).toMatchObject({
      method: "POST",
      credentials: "omit",
      cache: "no-store",
      redirect: "error",
      referrerPolicy: "no-referrer",
    });
    expect(init?.headers).toBeUndefined();
  }
});
test("six PDFs must fall within a rolling 30 days and the milestone fires once", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  await consent();
  await record("pdf_processed", panel);
  now.mockReturnValue(30 * 86400000);
  for (let i = 0; i < 5; i++) await record("pdf_processed", panel);
  await flushUsage();
  expect(bodies()).toEqual([
    "pdf_processed:6",
    "first_pdf_processed:1",
    "active_day:2",
  ]);
  for (let i = 0; i < 8; i++) await record("pdf_processed", panel);
  await flushUsage();
  expect(bodies()).toEqual([
    "pdf_processed:6",
    "first_pdf_processed:1",
    "active_day:2",
    "pdf_processed:8",
    "sixth_pdf_within_30_days:1",
  ]);
  expect(local.usageCountsV1).not.toHaveProperty("recent");
});
test("even an idle profile expires the last PDF time at the next flush", async () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(0);
  await consent();
  await record("pdf_processed", panel);
  await flushUsage();
  now.mockReturnValue(31 * 86400000);
  await flushUsage();
  expect(local.usageCountsV1).toMatchObject({ recent: [] });
});
test("withdrawal stops in-flight work and erases milestones and queued counts", async () => {
  await consent();
  await record("vault_error");
  post.mockImplementation(
    async (_url, init) =>
      new Promise((_, reject) =>
        init?.signal?.addEventListener("abort", () =>
          reject(new Error("cancelled")),
        ),
      ),
  );
  const pending = flushUsage();
  await vi.waitFor(() => expect(post).toHaveBeenCalledOnce());
  await record("processing_error");
  await consent(false);
  await pending;
  expect(local).toEqual({ [CONSENT_KEY]: false, usageCountsV1: null });
  await flushUsage();
  expect(post).toHaveBeenCalledOnce();
});
test("a stale context cannot break masking or report a successful consent change", async () => {
  expect(() => recordUsage("mask_applied")).not.toThrow();
  await expect(setUsageConsent(true, "welcome")).rejects.toThrow();
});

const day = 86400000;
test.each([day - 1, day, day + 1])(
  "24h uses install time, including setup, at elapsed %i ms",
  async (elapsed) => {
    const clock = vi.spyOn(Date, "now").mockReturnValue(0);
    await newWelcome();
    clock.mockReturnValue(90000);
    await consent(true, "welcome");
    clock.mockReturnValue(elapsed);
    await Promise.all([record("mask_applied"), record("mask_applied")]);
    await flushUsage();
    expect(bodies()).toEqual([
      "extension_installed:1",
      "first_successful_masking:1",
      "masking_completed:2",
      "active_day:1",
      ...(elapsed < day ? ["activation_within_24_hours:1"] : []),
    ]);
    expect(local.usageCountsV1).not.toHaveProperty("activationDeadline");
  },
);

test("no activation deadline is synthesized for upgrades or later opt-ins", async () => {
  await newWelcome();
  await consent(true, "settings");
  await record("mask_applied");
  await flushUsage();
  await consent(false);
  await consent(true, "welcome");
  await record("mask_applied");
  await flushUsage();
  expect(
    bodies().filter((body) => body === "first_successful_masking:1"),
  ).toHaveLength(2);
  expect(bodies()).not.toContain("activation_within_24_hours:1");
  expect(bodies()).not.toContain("extension_installed:1");
});

test("expired local activation deadlines disappear even if the browser stays idle", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  await newWelcome();
  await consent(true, "welcome");
  await flushUsage();
  clock.mockReturnValue(day);
  await flushUsage();
  expect(local.usageCountsV1).not.toHaveProperty("activationDeadline");
  expect(bodies()).toEqual(["extension_installed:1"]);
});

test("only successful product activity counts once per UTC day across flushes", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(day - 1);
  await consent();
  await record("onboarding_completed", welcome);
  for (const event of [
    "vault_error",
    "restoration_error",
    "masking_error",
    "pdf_error",
  ] as const)
    await record(event, panel);
  await flushUsage();
  expect(bodies()).toEqual([
    "onboarding_completed:1",
    "pdf_error:1",
    "masking_error:1",
    "vault_error:1",
    "restoration_error:1",
  ]);
  await record("restoration_completed");
  await flushUsage();
  await record("mask_applied");
  await record("pdf_processed", panel);
  await flushUsage();
  expect(bodies().filter((body) => body === "active_day:1")).toHaveLength(1);
  clock.mockReturnValue(day);
  await record("automatic_finding_dismissed");
  await record("pdf_review_completed", panel);
  await flushUsage();
  expect(bodies().filter((body) => body === "active_day:1")).toHaveLength(2);
  clock.mockReturnValue(3 * day);
  await flushUsage();
  expect(local.usageCountsV1).not.toHaveProperty("activeDay");
});

test("the first PDF stays latched even after the rolling window expires", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(0);
  await consent();
  await record("pdf_processed", panel);
  await flushUsage();
  clock.mockReturnValue(31 * day);
  await flushUsage();
  await record("pdf_processed", panel);
  await flushUsage();
  expect(
    bodies().filter((body) => body === "first_pdf_processed:1"),
  ).toHaveLength(1);
  await consent(false);
  await consent();
  await record("pdf_processed", panel);
  await flushUsage();
  expect(
    bodies().filter((body) => body === "first_pdf_processed:1"),
  ).toHaveLength(2);
});

test("upgrading an existing profile never replays known PDF activity or first masks", async () => {
  await consent();
  for (const prior of [
    { recent: [] },
    { recent: [Date.now()] },
    { reachedSix: true },
  ]) {
    local.usageCountsV1 = { pending: {}, activated: true, ...prior };
    await record("pdf_processed", panel);
    await record("mask_applied");
    await flushUsage();
  }
  expect(bodies()).not.toContain("first_pdf_processed:1");
  expect(bodies()).not.toContain("first_successful_masking:1");
});

function normalInstall(version: string = release) {
  Object.assign(chrome.runtime, { getManifest: () => ({ version }) });
  Object.assign(chrome.management, {
    getSelf: async () => ({ installType: "normal", version }),
  });
}

test("a normal release only labels opted-in reliability counts, never milestones or choices", async () => {
  normalInstall();
  await record("mask_applied");
  await flushUsage();
  expect(post).not.toHaveBeenCalled();
  await consent();
  await record("mask_applied");
  await record("manual_mask_applied");
  await record("restoration_completed");
  await record("pdf_processed", panel);
  await record("pdf_error", panel);
  await record("pdf_error", panel);
  await flushUsage();
  expect(bodies()).toEqual([
    "first_successful_masking:1",
    `pdf_processed:1:${release}`,
    "manual_mask_applied:1",
    `restoration_completed:1:${release}`,
    `masking_completed:1:${release}`,
    "first_pdf_processed:1",
    "active_day:1",
    `pdf_error:2:${release}`,
  ]);
  expect(local.usageCountsV1).not.toHaveProperty("release");
  await consent(false);
  await record("vault_error");
  await flushUsage();
  expect(post).toHaveBeenCalledTimes(8);
});

test("an upgrade cannot relabel a previous release's queue or a mixed batch", async () => {
  await consent();
  normalInstall();
  await record("vault_error");
  normalInstall("2.5.15");
  await flushUsage();
  normalInstall();
  local.usageCountsV1 = { pending: { vault_error: 1 } };
  await record("vault_error");
  await record("vault_error");
  await flushUsage();
  await record("vault_error");
  await flushUsage();
  expect(bodies()).toEqual([
    "vault_error:1",
    "vault_error:3",
    `vault_error:1:${release}`,
  ]);
});

test("unknown releases, missing metadata and tampered queues never add arbitrary fields", async () => {
  await consent();
  normalInstall("1.3.0:private");
  await record("vault_error");
  await flushUsage();
  local.usageCountsV1 = {
    pending: { vault_error: 2 },
    release: "1.3.0:private",
  };
  await flushUsage();
  normalInstall();
  await record("vault_error");
  Object.assign(chrome.management, {
    getSelf: async () => {
      throw new Error("unavailable");
    },
  });
  await flushUsage();
  expect(bodies()).toEqual(["vault_error:1", "vault_error:2", "vault_error:1"]);
});

test("revocation during the local release check cancels the batch", async () => {
  normalInstall();
  await consent();
  await record("vault_error");
  const getSelf = vi.fn(async () => {
    await consent(false);
    return { installType: "normal", version: release };
  });
  Object.assign(chrome.management, { getSelf });
  await flushUsage();
  expect(getSelf).toHaveBeenCalledOnce();
  expect(post).not.toHaveBeenCalled();
});
