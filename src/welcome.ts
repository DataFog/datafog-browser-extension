/** First-run guide and read-only replay from Settings. */
import { createPractice } from "./welcome-practice";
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

const replay = new URLSearchParams(location.search).has("replay");
const practice = createPractice(element("practice-demo"));
const introClip = welcomeMedia(
  element("demo-replace-video").closest("figure")!,
);
const pdfClip = welcomeMedia(element("demo-upload-video").closest("figure")!);
const previous: number[] = [];
let skipTour = false;
let reloadHandled = false;
const usageConsent =
  document.querySelector<HTMLInputElement>("#usage-consent")!;
let savedUsageConsent: boolean | undefined;
let finished = false;

let steps: WelcomeStep[] = welcomeSteps({ reload: false, replay });
let started = false;
let entitiesLoaded = false;
let entitiesBusy = false;
let selectedEntities = new Set<string>();
const offeredEntities = TYPE_GROUPS.flatMap(({ types }) => types);
let index = 0;
let shown: WelcomeStep | null = null;
let pinTimer = 0;
let vaultReady = false;
let tabs: chrome.tabs.Tab[] = [];

function show(next: number): void {
  index = Math.max(0, Math.min(next, steps.length - 1));
  const step = steps[index];
  for (const section of document.querySelectorAll<HTMLElement>("[data-step]"))
    section.hidden = section.dataset.step !== step;
  const heading = element(`${step}-title`);
  document.querySelector("main")!.setAttribute("aria-labelledby", heading.id);
  element("progress").hidden = step === "done";
  const numbered = steps.filter((item) => item !== "done");
  element("step-label").textContent =
    step === "done" ? "All set" : `Step ${index + 1} of ${numbered.length}`;
  element("step-dots").replaceChildren(
    ...numbered.map((_, at) => {
      const dot = document.createElement("span");
      dot.className = at < index ? "past" : at === index ? "now" : "";
      return dot;
    }),
  );
  if (step === shown) return;
  shown = step;
  window.clearInterval(pinTimer);
  if (step === "entities") watchPin();
  if (step === "done") renderVaultLine();
  introClip.setVisible(step === "intro");
  pdfClip.setVisible(step === "pdf");
  practice.show(step);
  if (step !== "practice") heading.focus({ preventScroll: true });
  window.scrollTo(0, 0);
}

function renderVaultLine(): void {
  element("vault-line").innerHTML = icon("lock", 13);
  element("vault-line").append(
    vaultReady
      ? " Your local vault is encrypted and ready."
      : " Setting up your vault…",
  );
}

/** Show whether datafog is pinned. */
async function checkPin(): Promise<void> {
  try {
    const { isOnToolbar } = await chrome.action.getUserSettings();
    const status = element("pin-status");
    if (status.classList.contains("ok") === isOnToolbar) return;
    element("pin-tip").textContent = isOnToolbar
      ? "Use the toolbar icon to open PDFs, Vault and Settings."
      : "Open Extensions in Chrome and pin datafog for quick access to PDFs, Vault and Settings.";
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

function advance(to: WelcomeStep | undefined = steps[index + 1]) {
  if (!started || !to || !steps.includes(to)) return;
  // Back should never ask someone to reload their open chats twice.
  if (shown !== "reload") previous.push(index);
  show(steps.indexOf(to));
}

function closeGuide() {
  void chrome.tabs
    .getCurrent()
    .then(async (tab) => {
      if (tab?.id !== undefined) await chrome.tabs.remove(tab.id);
      else window.close();
    })
    .catch(() => window.close());
}

function nextStep() {
  if (shown === "intro") skipTour = false;
  if (replay && shown === "pdf") return closeGuide();
  if (shown === "reload") {
    reloadHandled = true;
    if (skipTour) return advance("entities");
  }
  if (shown === "intro" && reloadHandled) return advance("practice");
  advance();
}

for (const button of document.querySelectorAll<HTMLElement>("[data-next]"))
  button.addEventListener("click", nextStep);

for (const button of document.querySelectorAll<HTMLElement>("[data-back]"))
  button.addEventListener("click", () => {
    if (shown === "entities" && entitiesBusy) return;
    const back = previous.pop();
    if (back !== undefined) show(back);
  });

element("intro-skip").addEventListener("click", () => {
  skipTour = true;
  advance(steps.includes("reload") && !reloadHandled ? "reload" : "entities");
});
element("practice-skip").addEventListener("click", () => advance("entities"));

element("reload-go").addEventListener("click", () => {
  if (!started) return;
  for (const box of document.querySelectorAll<HTMLInputElement>(
    "#reload-list input:checked",
  ))
    void chrome.tabs.reload(Number(box.value)).catch(() => {});
  nextStep();
});

element("done-close").addEventListener("click", () => {
  finish();
  closeGuide();
});
element("done-destinations").replaceChildren(
  ...SITE_NAMES.map(({ name, host }) => {
    const link = document.createElement("a");
    link.href = `https://${host}/`;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    const logo = document.createElement("img");
    logo.src = `icons/chats/${name.toLowerCase()}.svg`;
    logo.alt = "";
    if (name === "ChatGPT" || name === "Grok") logo.className = "monochrome";
    const label = document.createElement("span");
    label.textContent = name;
    link.append(logo, label);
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
    if (selectedEntities.size === 0)
      element("done-selection").textContent =
        "No built-in types are selected, so only custom flagged phrases will be checked.";
    advance("done");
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
  if (replay) {
    for (const button of document.querySelectorAll<HTMLElement>("[data-setup]"))
      button.hidden = true;
    element("pdf-next").textContent = "Close guide";
  } else {
    await loadInstallState();
    void readEntities();
    void readUsageConsent();
  }
  started = true;
  for (const button of document.querySelectorAll<HTMLButtonElement>(
    "[data-next], [data-setup]",
  ))
    button.disabled = false;
  show(0);
}

async function loadInstallState() {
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
  steps = welcomeSteps({ reload: tabs.length > 0 });
}

show(0);
void start();
