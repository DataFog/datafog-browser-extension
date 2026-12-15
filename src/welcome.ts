/**
 * The welcome page, opened on a new install and developer reload: pin datafog,
 * reload any chat tab the service worker couldn't reach, demonstrate the
 * features, choose which sensitive details to identify, then open an AI chat.
 * See welcome-state.ts
 * for the flow.
 */

import { guardUpdates } from "./safe-update";
import { icon, isIconName } from "./icons";
import { LOGO } from "./logo";
import type { ErrorResponse, VaultStatus } from "./messages";
import { followTheme } from "./theme";
import { SITE_NAMES } from "./site";
import {
  DEFAULT_ENTITIES,
  LABELS,
  TYPE_GROUPS,
  loadSettings,
  saveSettings,
} from "./settings";
import { getUsageConsent, recordUsage, setUsageConsent } from "./usage-events";
import { welcomeMedia } from "./welcome-media";
import {
  ONBOARDED,
  UNREACHED_TABS,
  welcomeSteps,
  type WelcomeStep,
} from "./welcome-state";

followTheme(document.documentElement);
for (const target of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  const name = target.dataset.icon;
  if (isIconName(name))
    target.insertAdjacentHTML(
      "afterbegin",
      icon(name, target.tagName === "SPAN" ? 14 : 20),
    );
}
for (const target of document.querySelectorAll<HTMLElement>(
  "[data-icon-after]",
)) {
  const name = target.dataset.iconAfter;
  if (isIconName(name)) target.insertAdjacentHTML("beforeend", icon(name, 14));
}
document.getElementById("mark")?.insertAdjacentHTML("afterbegin", LOGO);

const element = (id: string) => document.getElementById(id)!;

async function ask<T>(request: object): Promise<T | ErrorResponse> {
  try {
    return (
      (await chrome.runtime.sendMessage(request)) ?? { error: "no_response" }
    );
  } catch {
    return { error: "extension_reloaded" };
  }
}

const walkthrough = welcomeMedia(element("walkthrough"));
const usageConsent =
  document.querySelector<HTMLInputElement>("#usage-consent")!;
let savedUsageConsent: boolean | undefined;
let finished = false;

let steps: WelcomeStep[] = welcomeSteps({ reload: false });
let started = false;
let entitiesLoaded = false;
let entitiesBusy = false;
let selectedEntities = new Set<string>();
const offeredEntities = TYPE_GROUPS.flatMap(({ types }) => types);
let index = 0;
let shown: WelcomeStep | null = null;
guardUpdates(() => !entitiesBusy && (!entitiesLoaded || shown === "done"));
let pinTimer = 0;
let vaultReady = false;
let tabs: chrome.tabs.Tab[] = [];

function show(next: number): void {
  index = Math.max(0, Math.min(next, steps.length - 1));
  const step = steps[index];
  for (const section of document.querySelectorAll<HTMLElement>("[data-step]"))
    section.hidden = section.dataset.step !== step;
  const heading = document.querySelector<HTMLElement>(
    `[data-step="${step}"] h1`,
  );
  if (heading) {
    heading.id = `welcome-${step}-title`;
    heading.tabIndex = -1;
    document
      .querySelector(".dialog")!
      .setAttribute("aria-labelledby", heading.id);
  }
  element("step-label").parentElement!.hidden = step === "done";
  // The last screen is a summary, not a numbered step
  const numbered = steps.length - 1;
  // One step needs no counting
  element("step-label").textContent =
    step === "done"
      ? "All set"
      : numbered === 1
        ? "Welcome"
        : `Step ${index + 1} of ${numbered}`;
  element("step-dots").replaceChildren(
    ...steps.slice(0, numbered > 1 ? numbered : 0).map((_, at) => {
      const dot = document.createElement("span");
      dot.className = at < index ? "past" : at === index ? "now" : "";
      return dot;
    }),
  );
  window.clearInterval(pinTimer);
  if (step === "pin") watchPin();
  if (step === "done") renderVaultLine();
  walkthrough.setVisible(step === "walkthrough");
  // Move focus only for a new step, so a late refresh of the same step
  // leaves keyboard users where they are
  if (step === shown) return;
  shown = step;
  (
    document.querySelector<HTMLElement>(
      `[data-step="${step}"] .primary:not(:disabled)`,
    ) ?? heading
  )?.focus();
}

function renderVaultLine(): void {
  element("vault-line").innerHTML = icon("lock", 13);
  element("vault-line").append(
    vaultReady
      ? " Your vault is ready, encrypted on this device."
      : " Setting up your vault…",
  );
}

/** Show whether datafog is pinned. */
async function checkPin(): Promise<void> {
  try {
    const { isOnToolbar } = await chrome.action.getUserSettings();
    const status = element("pin-status");
    status.classList.toggle("ok", isOnToolbar);
    status.innerHTML = isOnToolbar ? icon("check", 14) : "";
    status.append(isOnToolbar ? " Pinned" : "");
  } catch {
    // Older Chrome: no pin status, and Next still works
  }
}

/**
 * Chrome says whether datafog is pinned but not when that changes, so look
 * again every second while this step shows.
 */
function watchPin(): void {
  void checkPin();
  pinTimer = window.setInterval(() => void checkPin(), 1000);
}

function finish(): void {
  // Destination links leave this page open. Later clicks and Close are still
  // part of the same completion.
  if (!finished && savedUsageConsent) recordUsage("onboarding_completed");
  finished = true;
  void chrome.storage.local.set({ [ONBOARDED]: true }).catch(() => {});
}

for (const button of document.querySelectorAll<HTMLElement>("[data-next]"))
  button.addEventListener("click", () => {
    if (started) show(index + 1);
  });

element("reload-go").addEventListener("click", () => {
  if (!started) return;
  for (const box of document.querySelectorAll<HTMLInputElement>(
    "#reload-list input:checked",
  ))
    void chrome.tabs.reload(Number(box.value)).catch(() => {});
  show(index + 1);
});

element("done-close").addEventListener("click", () => {
  finish();
  void chrome.tabs
    .getCurrent()
    .then(async (tab) => {
      if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
    })
    .catch(() => window.close());
});
element("done-destinations").replaceChildren(
  ...SITE_NAMES.map(({ name, host }) => {
    const link = document.createElement("a");
    link.className = "button";
    link.href = `https://${host}/`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    link.textContent = name;
    link.insertAdjacentHTML("beforeend", icon("arrow", 14));
    link.addEventListener("click", finish);
    return link;
  }),
);

/** Changes stay in a draft until Save succeeds. Hidden saved types survive manual edits. */
function renderEntities(): void {
  element("entity-types").replaceChildren(
    ...TYPE_GROUPS.map((group) => {
      const fieldset = document.createElement("fieldset");
      const legend = document.createElement("legend");
      legend.textContent = group.name;
      fieldset.append(legend);
      for (const type of group.types) {
        const label = document.createElement("label");
        const box = document.createElement("input");
        box.type = "checkbox";
        box.value = type;
        box.checked = selectedEntities.has(type);
        box.addEventListener("change", () => {
          if (box.checked) selectedEntities.add(type);
          else selectedEntities.delete(type);
          updateEntityControls();
        });
        label.append(box, ` ${LABELS[type] ?? type}`);
        fieldset.append(label);
      }
      return fieldset;
    }),
  );
  updateEntityControls();
}

function updateEntityControls(): void {
  const matches = (types: string[]) =>
    selectedEntities.size === types.length &&
    types.every((type) => selectedEntities.has(type));
  const preset = matches(DEFAULT_ENTITIES)
    ? "Recommended"
    : matches(offeredEntities)
      ? "All"
      : selectedEntities.size === 0
        ? "None"
        : "Custom";
  const selectedCount = offeredEntities.filter((type) =>
    selectedEntities.has(type),
  ).length;
  const hidden = selectedEntities.size - selectedCount;
  element("entities-summary").textContent = entitiesLoaded
    ? `${preset} · ${selectedCount} of ${offeredEntities.length} selected${hidden ? `, plus ${hidden} previously saved type${hidden === 1 ? "" : "s"}` : ""}`
    : "";
  element("entities-empty").hidden =
    !entitiesLoaded || selectedEntities.size !== 0;
  for (const [id, name] of [
    ["entities-recommended", "Recommended"],
    ["entities-all", "All"],
    ["entities-none", "None"],
  ]) {
    element(id).setAttribute(
      "aria-pressed",
      String(preset === name && entitiesLoaded),
    );
  }
  for (const control of document.querySelectorAll<
    HTMLInputElement | HTMLButtonElement
  >("#entity-types input, .entity-presets button, #entities-save"))
    control.disabled = !entitiesLoaded || entitiesBusy;
  usageConsent.disabled = savedUsageConsent === undefined || entitiesBusy;
  document.querySelector<HTMLButtonElement>("#entities-back")!.disabled =
    entitiesBusy;
}

async function readUsageConsent(): Promise<void> {
  try {
    savedUsageConsent = await getUsageConsent();
    usageConsent.checked = savedUsageConsent;
    usageConsent.disabled = entitiesBusy;
  } catch {
    element("usage-description").textContent =
      "Couldn't load your sharing preference. You can check it in Settings.";
  }
}

async function saveUsageChoice(): Promise<void> {
  // An untouched checkbox may be stale if Settings changed in another tab.
  if (
    savedUsageConsent === undefined ||
    usageConsent.checked === savedUsageConsent
  )
    return;
  try {
    await setUsageConsent(usageConsent.checked, "welcome");
    savedUsageConsent = usageConsent.checked;
  } catch {
    savedUsageConsent = undefined;
    element("done-usage-status").textContent =
      "Couldn't save your sharing preference. Check it in Settings.";
  }
}

async function readEntities(): Promise<void> {
  const retryingHere = steps[index] === "entities";
  entitiesLoaded = false;
  entitiesBusy = true;
  element("entities-retry").hidden = true;
  element("entities-status").textContent = "Loading your settings…";
  updateEntityControls();
  try {
    const settings = await loadSettings();
    selectedEntities = new Set(settings.entities);
    entitiesLoaded = true;
    element("entities-status").textContent = "";
    renderEntities();
  } catch {
    element("entities-status").textContent =
      "Couldn't load your settings. Retry to keep your saved choices.";
    element("entities-retry").hidden = false;
  } finally {
    entitiesBusy = false;
    updateEntityControls();
    if (retryingHere && steps[index] === "entities") {
      if (entitiesLoaded) element("entities-save").focus();
      else element("entities-retry").focus();
    }
  }
}

for (const [id, types] of [
  ["entities-recommended", DEFAULT_ENTITIES],
  ["entities-all", offeredEntities],
  ["entities-none", []],
] as const)
  element(id).addEventListener("click", () => {
    if (!entitiesLoaded || entitiesBusy) return;
    selectedEntities = new Set(types);
    renderEntities();
  });
element("entities-retry").addEventListener("click", () => void readEntities());
element("entities-back").addEventListener("click", () => {
  if (!entitiesBusy) show(index - 1);
});
element("entities-save").addEventListener("click", () => void commitEntities());

async function commitEntities(): Promise<void> {
  if (!entitiesLoaded || entitiesBusy) return;
  entitiesBusy = true;
  updateEntityControls();
  element("entities-status").textContent = "Saving your choices…";
  try {
    // Fetch again so changes to other preferences in Settings aren't overwritten.
    const current = await loadSettings();
    await saveSettings({ ...current, entities: [...selectedEntities] });
    await saveUsageChoice();
    element("entities-status").textContent = "";
    element("done-selection").textContent =
      selectedEntities.size === 0
        ? "No built-in types are selected. Custom flagged phrases can still match. You can change this in Settings."
        : `${selectedEntities.size} sensitive-detail types selected. You can change these in Settings.`;
    show(index + 1);
  } catch {
    element("entities-status").textContent =
      "Couldn't save your choices. Try again.";
  } finally {
    entitiesBusy = false;
    updateEntityControls();
    if (steps[index] === "entities") element("entities-save").focus();
  }
}

function listTabs(): void {
  element("reload-list").replaceChildren(
    ...tabs.map((tab) => {
      const item = document.createElement("li");
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = true;
      box.value = String(tab.id);
      const title = document.createElement("span");
      title.className = "title";
      title.textContent = tab.title || "Chat";
      const host = document.createElement("span");
      host.className = "host";
      host.textContent = tab.url ? new URL(tab.url).hostname : "";
      label.append(box, title, host);
      item.append(label);
      return item;
    }),
  );
  element("reload-go").textContent =
    tabs.length === 1 ? "Reload 1 tab" : `Reload ${tabs.length} tabs`;
}

/** Read the vault's status, and look again for a while until it's ready. */
async function checkVault(attempt = 0): Promise<void> {
  const status = await ask<VaultStatus>({
    type: "vault-status",
    autoUnlock: true,
  });
  vaultReady = !("error" in status) && status.state === "unlocked";
  if (steps[index] === "done") renderVaultLine();
  if (!vaultReady && attempt < 10)
    window.setTimeout(() => void checkVault(attempt + 1), 1000);
}

async function start(): Promise<void> {
  const stored = await chrome.storage.local
    .get(UNREACHED_TABS)
    .catch((): Record<string, unknown> => ({}));
  const ids: unknown = stored[UNREACHED_TABS];
  const found = await Promise.all(
    (Array.isArray(ids) ? ids : [])
      .filter((id): id is number => typeof id === "number")
      .map((id) => chrome.tabs.get(id).catch(() => null)),
  );
  tabs = found.filter((tab): tab is chrome.tabs.Tab => tab !== null);
  listTabs();
  void checkVault();
  // Keep the user where they are if they moved on while this loaded
  const current = steps[index];
  steps = welcomeSteps({ reload: tabs.length > 0 });
  started = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "[data-next]",
  ))
    button.disabled = false;
  show(Math.max(0, steps.indexOf(current)));
  void readEntities();
  void readUsageConsent();
}

show(0);
void start();
