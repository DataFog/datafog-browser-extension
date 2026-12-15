import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { flushUsage, handleUsage, newWelcome, registerUsage } from "./usage";
import {
  CONSENT_KEY,
  recordUsage,
  setUsageConsent,
  type UsageSignal,
} from "./usage-events";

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
    runtime: { id, getURL },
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
test("serializes edits, caps each batch, sends no dimensions and does not retry", async () => {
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
  expect(bodies()).toEqual(["pdf_processed:6"]);
  for (let i = 0; i < 8; i++) await record("pdf_processed", panel);
  await flushUsage();
  expect(bodies()).toEqual([
    "pdf_processed:6",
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
  await record("pdf_processed", panel);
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
