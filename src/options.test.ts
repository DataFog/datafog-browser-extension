// @vitest-environment happy-dom
/**
 * The settings page: its groups, and saving each change as it's made without
 * undoing changes made elsewhere.
 */

import { viewsIdle } from "./safe-update";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { DEFAULT_SETTINGS, TYPE_GROUPS, type Settings } from "./settings";

const BODY = readFileSync("options.html", "utf8")
  .split("<body>")[1]
  .split("<script")[0];

let stored: { settings?: Partial<Settings>; theme?: string };
let deleteReply: () => object = () => ({ state: "none" });
const sent: string[] = [];
let storageChanges: ((changes: object, area: string) => void)[];

/**
 * Change the saved settings, as the side panel would.
 *
 * @param change The settings to change.
 */
function saveElsewhere(change: Partial<Settings>): void {
  stored = { settings: { ...stored.settings, ...change } };
  for (const listener of storageChanges)
    listener({ settings: { newValue: stored.settings } }, "local");
}

/**
 * Find an element by its selector.
 *
 * @param selector The selector.
 * @returns The element.
 */
function $(selector: string): HTMLElement {
  return document.querySelector<HTMLElement>(selector)!;
}

/**
 * Click a checkbox.
 *
 * @param selector The checkbox's selector.
 */
function click(selector: string): void {
  $(selector).click();
}

/** Load a fresh settings page. */
// Whether the vault can't be opened, so saves fail
let vaultUnavailable = false;
let choices: { entityType: string; value: string }[];

async function start(): Promise<void> {
  await import("./options");
  await vi.waitFor(() => expect($('input[value="EMAIL"]')).not.toBeNull());
}

beforeEach(() => {
  vi.resetModules();
  vi.useFakeTimers({ shouldAdvanceTime: true });
  window.history.replaceState({}, "", "/options.html");
  document.body.innerHTML = BODY;
  stored = {};
  storageChanges = [];
  vaultUnavailable = false;
  choices = [];
  vi.stubGlobal("chrome", {
    runtime: {
      getManifest: () => ({ version: "1.2.3" }),
      sendMessage: async (request: {
        type: string;
        settings?: Settings;
        entityType?: string;
        value?: string;
      }) => {
        sent.push(request.type);
        if (request.type === "settings-get")
          return vaultUnavailable
            ? { error: "vault_key_missing" }
            : { ...DEFAULT_SETTINGS, ...stored.settings };
        if (request.type === "vault-delete") return deleteReply();
        if (request.type === "vault-status")
          return vaultUnavailable
            ? { state: "locked", access: "unavailable" }
            : { state: "unlocked", access: "ready", notSensitive: choices };
        if (request.type === "choice-clear") {
          choices = choices.filter(
            (c) =>
              c.value !== request.value || c.entityType !== request.entityType,
          );
          return {};
        }
        if (request.type === "settings-save") {
          if (vaultUnavailable) return { error: "vault_key_missing" };
          await chrome.storage.local.set({ settings: request.settings });
          return {};
        }
        return {};
      },
    },
    storage: {
      local: {
        get: async () => structuredClone(stored),
        set: async (items: typeof stored) => {
          stored = structuredClone(items);
        },
      },
      onChanged: {
        addListener: (listener: (typeof storageChanges)[number]) =>
          storageChanges.push(listener),
      },
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

test("groups types by category without secondary descriptions or tooltips", async () => {
  await start();
  const groups = [...document.querySelectorAll("#types fieldset")];
  expect(
    groups.map((group) => group.querySelector("legend")!.textContent),
  ).toEqual(TYPE_GROUPS.map(({ name }) => name));
  expect(document.querySelector('#types [role="tooltip"]')).toBeNull();
  expect(document.querySelector("#types .info")).toBeNull();
  expect(document.querySelector("#types p")).toBeNull();
  expect(document.querySelector("#save")).toBeNull();
});

test("shows the build label in Settings for unpacked development copies", async () => {
  const manifest = chrome.runtime.getManifest();
  chrome.runtime.getManifest = () => ({
    ...manifest,
    version_name: "1.2.3-dev.acae245",
  });
  await start();
  expect($("#version").textContent).toBe("version 1.2.3-dev.acae245");
});

test("shows the version and where to get help", async () => {
  await start();
  expect($("#version").textContent).toBe("version 1.2.3");
  expect(document.querySelector('a[href="mailto:help@datafog.ai"]')).not.toBe(
    null,
  );
});

test("saves a checkbox right away, and only what it changed", async () => {
  await start();
  saveElsewhere({ allowlist: ["me@work.example"] });

  click('input[value="PHONE"]');
  await vi.waitFor(() => expect($("#status").textContent).toBe("Saved"));

  expect(stored.settings?.entities?.toSorted()).toEqual(
    DEFAULT_SETTINGS.entities.filter((type) => type !== "PHONE").toSorted(),
  );
  expect(stored.settings?.allowlist).toEqual(["me@work.example"]);

  click("#site-claude");
  click("#block-sends");
  await vi.waitFor(() => expect(stored.settings?.blockSends).toBe(true));
  expect(stored.settings?.off).toEqual(["claude.ai"]);
  await vi.advanceTimersByTimeAsync(1500);
  expect($("#status").textContent).toBe("");
});

test("says when a change couldn't be saved because the vault can't be opened", async () => {
  await start();
  vaultUnavailable = true;
  click('input[value="DATE"]');
  await vi.waitFor(() =>
    expect($("#status").textContent).toBe(
      "Couldn't save, since the vault is unavailable right now. datafog will keep trying to open the vault. Try again later.",
    ),
  );
});

test("says when a change couldn't be saved, and keeps saving later ones", async () => {
  await start();
  const { set } = chrome.storage.local;
  chrome.storage.local.set = () => Promise.reject(new Error("quota"));
  click('input[value="DATE"]');
  await vi.waitFor(() =>
    expect($("#status").textContent).toBe("Couldn't save. Try again."),
  );
  expect($("#status").classList.contains("failed")).toBe(true);

  chrome.storage.local.set = set;
  click('input[value="UUID"]');
  await vi.waitFor(() => expect($("#status").textContent).toBe("Saved"));
  expect(stored.settings?.entities).toContain("DATE");
  expect($("#status").classList.contains("failed")).toBe(false);
});

test("restores the default sites, types and behavior, keeping the rules", async () => {
  stored = {
    settings: {
      off: ["claude.ai"],
      entities: ["EMAIL", "PHONE"],
      blockSends: true,
      allowlist: ["me@work.example"],
      denylist: ["Acme"],
    },
  };
  await start();
  const confirm = vi.fn(() => false);
  vi.stubGlobal("confirm", confirm);
  click("#restore");
  await vi.advanceTimersByTimeAsync(0);
  expect(confirm).toHaveBeenCalledOnce();
  expect(stored.settings?.off).toEqual(["claude.ai"]);

  confirm.mockReturnValue(true);
  click("#restore");
  await vi.waitFor(() => expect($("#status").textContent).toBe("Saved"));
  expect(stored.settings).toMatchObject({
    off: [],
    entities: DEFAULT_SETTINGS.entities,
    blockSends: false,
    allowlist: ["me@work.example"],
    denylist: ["Acme"],
  });
  const checked = [
    ...document.querySelectorAll<HTMLInputElement>("#types input:checked"),
  ].map((box) => box.value);
  expect(checked.toSorted()).toEqual(DEFAULT_SETTINGS.entities.toSorted());
  expect(
    document.querySelector<HTMLInputElement>("#site-claude")!.checked,
  ).toBe(true);
  expect(
    document.querySelector<HTMLInputElement>("#block-sends")!.checked,
  ).toBe(false);
});

test("refreshes type-specific exceptions and removes only the chosen scope", async () => {
  await start();
  const value = "me@example.com";
  choices = [
    { entityType: "EMAIL", value },
    { entityType: "PERSON", value },
  ];
  for (const listener of storageChanges)
    listener({ policyVersion: { newValue: "updated" } }, "local");
  await vi.waitFor(() => expect($("#not-sensitive").children).toHaveLength(2));
  expect($("#not-sensitive li:last-child").textContent).toContain(
    "Email address",
  );
  click("#not-sensitive li:last-child button");
  await vi.waitFor(() => expect($("#not-sensitive").children).toHaveLength(1));
  expect(choices).toEqual([{ entityType: "PERSON", value }]);
});

test.each(["allowlist", "denylist"] as const)(
  "adds, filters, and removes %s rules",
  async (name) => {
    stored = {
      settings: { [name]: Array.from({ length: 10 }, (_, i) => "draft " + i) },
    };
    await start();
    const field = document.querySelector<HTMLInputElement>(
      "#" + name + "-value",
    )!;
    await vi.waitFor(() => expect($("#" + name).children).toHaveLength(10));
    expect(field.placeholder).not.toContain("find");
    field.value = "newest";
    $("#" + name + "-add").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    await vi.waitFor(() => expect(field.placeholder).toContain("or find"));
    const list = $("#" + name);
    expect(list.firstElementChild?.textContent).toContain("newest");
    field.value = "draft 3";
    field.dispatchEvent(new Event("input"));
    expect(list.querySelectorAll("li:not([hidden])")).toHaveLength(1);
    field.value = "another";
    field.dispatchEvent(new Event("input"));
    expect($("#" + name + "-group .none").hidden).toBe(false);
    field.value = "";
    field.dispatchEvent(new Event("input"));
    list.querySelector("button")!.click();
    await vi.waitFor(() => expect(list.children).toHaveLength(10));
    expect(stored.settings?.[name]).not.toContain("newest");
  },
);

test("saves the theme locally and marks the page with it", async () => {
  await start();
  const dark = document.querySelector<HTMLInputElement>(
    'input[name="theme"][value="dark"]',
  )!;
  dark.checked = true;
  dark.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect($("#status").textContent).toBe("Saved"));
  expect(stored.theme).toBe("dark");
  expect(document.documentElement.dataset.theme).toBe("dark");
  // Theme is not part of the encrypted settings
  expect(stored.settings).toBeUndefined();
});

test("deleting vault data needs DELETE typed, and cancelling keeps it", async () => {
  sent.length = 0;
  await start();
  $("#delete-open").click();
  expect($("#delete").hidden).toBe(false);
  const confirm = document.querySelector<HTMLInputElement>("#delete-confirm")!;
  confirm.value = "RESET";
  confirm.dispatchEvent(new Event("input"));
  expect(
    document.querySelector<HTMLButtonElement>("#delete-submit")!.disabled,
  ).toBe(true);
  $("#delete").dispatchEvent(new Event("submit", { cancelable: true }));
  $("#delete-cancel").click();
  expect($("#delete").hidden).toBe(true);
  expect(sent).not.toContain("vault-delete");

  $("#delete-open").click();
  confirm.value = "delete";
  confirm.dispatchEvent(new Event("input"));
  $("#delete").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect($("#delete-status").textContent).toContain("deleted"),
  );
  expect(sent).toContain("vault-delete");
});

test("reports a partial deletion as one", async () => {
  deleteReply = () => ({ error: "vault_deletion_incomplete" });
  await start();
  $("#delete-open").click();
  const confirm = document.querySelector<HTMLInputElement>("#delete-confirm")!;
  confirm.value = "DELETE";
  confirm.dispatchEvent(new Event("input"));
  $("#delete").dispatchEvent(new Event("submit", { cancelable: true }));
  await vi.waitFor(() =>
    expect($("#delete-status").textContent).toContain("Some data may remain"),
  );
  expect($("#delete-open").hidden).toBe(false);
  deleteReply = () => ({ state: "none" });
});

test("paste replacement is opt-in, saved with other encrypted preferences and reset with behavior", async () => {
  await start();
  const control = document.querySelector<HTMLInputElement>(
    "#auto-replace-on-paste",
  )!;
  expect(control.checked).toBe(false);
  saveElsewhere({ allowlist: ["keep@example.com"] });
  control.click();
  await vi.waitFor(() =>
    expect(stored.settings?.autoReplaceOnPaste).toBe(true),
  );
  expect(stored.settings?.allowlist).toEqual(["keep@example.com"]);
  vi.stubGlobal("confirm", () => true);
  click("#restore");
  await vi.waitFor(() =>
    expect(stored.settings?.autoReplaceOnPaste).toBe(false),
  );
  expect(stored.settings?.allowlist).toEqual(["keep@example.com"]);
});

test("shows Rampart for legacy settings and preserves an explicit CNN choice", async () => {
  stored = { settings: {} };
  await start();
  const select = document.querySelector<HTMLSelectElement>("#detector")!;
  expect(select.value).toBe("rampart");
  select.value = "cnn";
  select.dispatchEvent(new Event("change", { bubbles: true }));
  await vi.waitFor(() => expect(stored.settings?.detector).toBe("cnn"));
});

test("loads an existing CNN selection and resets it to the Rampart default", async () => {
  stored = { settings: { detector: "cnn" } };
  await start();
  const select = document.querySelector<HTMLSelectElement>("#detector")!;
  expect(select.value).toBe("cnn");
  vi.stubGlobal("confirm", () => true);
  click("#restore");
  await vi.waitFor(() => expect(stored.settings?.detector).toBe("rampart"));
  expect(select.value).toBe("rampart");
});

test("usage sharing starts off and stays separate from vault preferences", async () => {
  await start();
  const box = document.querySelector<HTMLInputElement>("#usage-consent")!;
  expect(box.checked).toBe(false);
  expect(box.disabled).toBe(false);
  const send = vi.fn(async () => true);
  Object.assign(chrome.runtime, { sendMessage: send });
  box.click();
  await vi.waitFor(() => expect(box.disabled).toBe(false));
  expect(send).toHaveBeenCalledWith({
    type: "usage-consent",
    enabled: true,
    source: "settings",
  });
  expect(stored.settings).toBeUndefined();
  for (const listener of storageChanges)
    listener({ usageConsentV1: { newValue: false } }, "local");
  expect(box.checked).toBe(false);
  expect($("#usage-status").textContent).toContain("Sharing is off");
});

test("a failed withdrawal never looks like a successful opt-out", async () => {
  Object.assign(stored, { usageConsentV1: true });
  await start();
  const box = document.querySelector<HTMLInputElement>("#usage-consent")!;
  expect(box.checked).toBe(true);
  Object.assign(chrome.runtime, { sendMessage: async () => false });
  box.click();
  await vi.waitFor(() => expect(box.disabled).toBe(false));
  expect(box.checked).toBe(true);
  expect($("#usage-status").textContent).toContain("try again");
});

test("defers a restart during saves, rule edits and delete confirmation", async () => {
  await start();
  expect(viewsIdle([window])).toBe(true);
  click("#block-sends");
  expect(viewsIdle([window])).toBe(false);
  await vi.waitFor(() => expect(viewsIdle([window])).toBe(true));
  const rule = document.querySelector<HTMLInputElement>("#allowlist-value")!;
  rule.value = "unfinished";
  expect(viewsIdle([window])).toBe(false);
  rule.value = "";
  click("#delete-open");
  expect(viewsIdle([window])).toBe(false);
  click("#delete-cancel");
  expect(viewsIdle([window])).toBe(true);
});

test("an inaccessible vault leaves update checks and restart available", async () => {
  vaultUnavailable = true;
  await import("./options");
  await vi.waitFor(() =>
    expect($("#status").textContent).toContain("Settings unavailable"),
  );
  expect($("#restore").matches(":disabled")).toBe(true);
  for (const id of ["check-update", "update-now", "delete-open"])
    expect($("#" + id).matches(":disabled")).toBe(false);
});
