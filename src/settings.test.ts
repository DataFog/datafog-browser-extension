/**
 * Every type the settings offer, or may offer, has a plain-language name, and
 * none appears twice.
 */

import { expect, test, vi } from "vitest";

import {
  addToList,
  DEFAULT_ENTITIES,
  DEFAULT_SETTINGS,
  GERMAN_ENTITIES,
  LABELS,
  loadSettings,
  normalizeSettings,
  OPT_IN_ENTITIES,
  removeFromList,
  sameChecks,
  type Settings,
  TYPE_GROUPS,
} from "./settings";
import { HOSTS } from "./site";

const OFFERED = [...DEFAULT_ENTITIES, ...OPT_IN_ENTITIES, ...GERMAN_ENTITIES];

test("names every offered type", () => {
  expect(OFFERED.filter((type) => !LABELS[type])).toEqual([]);
});

test("offers each type once", () => {
  expect(new Set(OFFERED).size).toBe(OFFERED.length);
});

test("groups every type the settings offer, once each", () => {
  const grouped = TYPE_GROUPS.flatMap(({ types }) => types);
  expect(grouped).toHaveLength(19);
  expect(grouped.toSorted()).toEqual(
    [...DEFAULT_ENTITIES, ...OPT_IN_ENTITIES].toSorted(),
  );
});

test("enables phone numbers while leaving optional types unselected", () => {
  expect(OPT_IN_ENTITIES).toEqual(["DATE", "ZIP_CODE", "IP_ADDRESS", "UUID"]);
  expect(
    OPT_IN_ENTITIES.filter((type) => DEFAULT_ENTITIES.includes(type)),
  ).toEqual([]);
  expect(normalizeSettings({}).entities).toContain("PHONE");
});

test("preserves saved entity selections, including phone opt-out and none", () => {
  const previousDefaults = DEFAULT_ENTITIES.filter((type) => type !== "PHONE");
  for (const entities of [previousDefaults, ["EMAIL"], ["PHONE"], []]) {
    expect(normalizeSettings({ entities }).entities).toEqual(entities);
  }
});

/**
 * Load settings as a page on a site would.
 *
 * @param settings What's saved.
 * @param host The site.
 * @returns The settings for that site.
 */
async function load(settings: object, host?: string): Promise<Settings> {
  vi.stubGlobal("chrome", {
    runtime: { sendMessage: async () => settings },
  });
  return loadSettings(host);
}

test("turns checking off per site, and keeps an old off switch as off everywhere", async () => {
  expect((await load({ off: ["claude.ai"] }, "claude.ai")).enabled).toBe(false);
  expect((await load({ off: ["claude.ai"] }, "chatgpt.com")).enabled).toBe(
    true,
  );
  expect((await load({}, "claude.ai")).enabled).toBe(true);
  const old = await load({ enabled: false }, "chatgpt.com");
  expect(old.enabled).toBe(false);
  expect(old.off).toEqual(HOSTS);
  vi.unstubAllGlobals();
});

test("a review no longer holds once the deny list changes", () => {
  const before = { ...DEFAULT_SETTINGS, denylist: ["Project Atlas"] };

  expect(sameChecks(before, { ...before })).toBe(true);
  expect(sameChecks(before, { ...before, denylist: [] })).toBe(false);
});

/**
 * Stub storage holding these settings, saving changes back to it.
 *
 * @param settings The stored settings.
 * @returns The storage, to read what was saved.
 */
function storeOf(settings: object): { settings: object } {
  const store = { settings };
  vi.stubGlobal("chrome", {
    runtime: {
      sendMessage: async (request: { type: string; settings?: object }) => {
        if (request.type === "settings-save") {
          store.settings = request.settings!;
          return { saved: true };
        }
        return store.settings;
      },
    },
  });
  return store;
}

test("adds a list value once, trimmed, and removes it", async () => {
  const store = storeOf({ allowlist: ["me@work.example"] });

  expect(await addToList("denylist", "  Project Atlas ")).toBe("added");
  expect(await addToList("denylist", "Project Atlas")).toBe("listed");
  expect(await addToList("denylist", "   ")).toBe("blank");
  expect(store.settings).toMatchObject({
    allowlist: ["me@work.example"],
    denylist: ["Project Atlas"],
  });

  await removeFromList("allowlist", "me@work.example");
  expect(store.settings).toMatchObject({
    allowlist: [],
    denylist: ["Project Atlas"],
  });
  vi.unstubAllGlobals();
});

test("in-chat shortcuts default on and disabling them leaves detection unchanged", () => {
  expect(normalizeSettings({}).keyboardShortcuts).toBe(true);
  const disabled = normalizeSettings({ keyboardShortcuts: false });
  expect(disabled.keyboardShortcuts).toBe(false);
  expect(sameChecks(disabled, DEFAULT_SETTINGS)).toBe(true);
});

test("paste replacement defaults safely off for older or malformed preferences", () => {
  expect(normalizeSettings({}).autoReplaceOnPaste).toBe(false);
  expect(
    normalizeSettings({ autoReplaceOnPaste: true }).autoReplaceOnPaste,
  ).toBe(true);
});

test("uses Rampart for new and legacy settings while retaining explicit CNN", () => {
  expect(DEFAULT_SETTINGS.detector).toBe("rampart");
  expect(normalizeSettings({}).detector).toBe("rampart");
  expect(normalizeSettings({ detector: undefined }).detector).toBe("rampart");
  expect(normalizeSettings({ detector: "cnn" }).detector).toBe("cnn");
  expect(normalizeSettings({ detector: "rampart" }).detector).toBe("rampart");
});

test("legacy checks match the Rampart default, but an explicit CNN choice invalidates them", () => {
  const legacy = { ...DEFAULT_SETTINGS, detector: undefined };
  expect(sameChecks(legacy, DEFAULT_SETTINGS)).toBe(true);
  expect(sameChecks(legacy, { ...DEFAULT_SETTINGS, detector: "cnn" })).toBe(
    false,
  );
});
