/**
 * Options page: the chat sites to check, the types to look for, grouped by
 * category, whether to hold sends, the user's lists, and
 * the version and where to get help.
 */

import { guardUpdates } from "./safe-update";
import {
  DEFAULT_SETTINGS,
  LABELS,
  loadSettings,
  saveSettings,
  type Settings,
  TYPE_GROUPS,
} from "./settings";
import { icon, isIconName } from "./icons";
import { setupRules } from "./rules";
import { setupUpdateControl } from "./update-control";
import { LOGO } from "./logo";
import type { ErrorResponse, VaultStatus } from "./messages";
import { CONSENT_KEY, getUsageConsent, setUsageConsent } from "./usage-events";
import { SITE_NAMES } from "./site";
import {
  currentTheme,
  followTheme,
  saveTheme,
  THEME_KEY,
  type Theme,
} from "./theme";

const sites = document.querySelector<HTMLFieldSetElement>("#sites")!;
const autoReplaceOnPaste = document.querySelector<HTMLInputElement>(
  "#auto-replace-on-paste",
)!;
const blockSends = document.querySelector<HTMLInputElement>("#block-sends")!;
const detector = document.querySelector<HTMLSelectElement>("#detector");
const status = document.querySelector<HTMLSpanElement>("#status")!;

followTheme(document.documentElement);
setupUpdateControl();

// Icons are declared in the markup with data-icon and drawn once here
for (const target of document.querySelectorAll<HTMLElement>("[data-icon]")) {
  const name = target.dataset.icon;
  if (isIconName(name)) target.insertAdjacentHTML("afterbegin", icon(name, 16));
}
document.getElementById("brand")?.insertAdjacentHTML("afterbegin", LOGO);

/**
 * Add one checkbox per entity type, grouped by category.
 *
 * @param list Where the groups go.
 * @param selected The types currently on.
 */
function renderTypes(list: HTMLElement, selected: string[]): void {
  for (const group of TYPE_GROUPS) {
    const fieldset = document.createElement("fieldset");
    fieldset.className = "group";
    const legend = document.createElement("legend");
    legend.textContent = group.name;
    fieldset.append(legend);
    for (const type of group.types) {
      const label = document.createElement("label");
      const box = document.createElement("input");
      box.type = "checkbox";
      box.value = type;
      box.checked = selected.includes(type);
      label.append(box, ` ${LABELS[type] ?? type}`);
      fieldset.append(label);
    }
    list.append(fieldset);
  }
}

/**
 * Add one checkbox per chat site, checked while DataFog checks it.
 *
 * @param off The hosts checking is turned off for.
 */
function renderSites(off: string[]): void {
  for (const { host, name } of SITE_NAMES) {
    const label = document.createElement("label");
    const box = document.createElement("input");
    box.type = "checkbox";
    box.id = `site-${name.toLowerCase()}`;
    box.value = host;
    box.checked = !off.includes(host);
    label.append(box, ` ${name}`);
    sites.append(label);
  }
}

/** Fill the form from saved settings. */
async function render(): Promise<void> {
  const manifest = chrome.runtime.getManifest();
  document.querySelector("#version")!.textContent =
    `version ${manifest.version_name ?? manifest.version}`;
  const settings = await loadSettings();
  renderSites(settings.off);
  if (detector) detector.value = settings.detector ?? "rampart";
  blockSends.checked = settings.blockSends;
  autoReplaceOnPaste.checked = settings.autoReplaceOnPaste;
  for (const radio of document.querySelectorAll<HTMLInputElement>(
    'input[name="theme"]',
  ))
    radio.checked = radio.value === currentTheme();
  renderTypes(document.getElementById("types")!, settings.entities);
}

/**
 * The values of a group's checkboxes, checked or not.
 *
 * @param selector The checkboxes.
 * @returns Their values.
 */
function valuesOf(selector: string): string[] {
  return [...document.querySelectorAll<HTMLInputElement>(selector)].map(
    (box) => box.value,
  );
}

/** How long "Saved" shows, in ms. */
const SAVED_MS = 1500;

let statusTimer = 0;

/**
 * Say whether a change was saved, for a moment.
 *
 * @param text What happened.
 */
function showStatus(text: string): void {
  status.textContent = text;
  status.classList.toggle("failed", text !== "Saved");
  window.clearTimeout(statusTimer);
  if (text === "Saved")
    statusTimer = window.setTimeout(() => (status.textContent = ""), SAVED_MS);
}

/** The saves under way, run one at a time so none undoes another. */
let saving = Promise.resolve();
let writes = 0;
function trackSave(pending: Promise<void>): Promise<void> {
  writes++;
  return pending.finally(() => {
    writes--;
  });
}

/**
 * Whether the vault can't be opened right now.
 *
 * @returns Whether it's unavailable; false if that can't be told.
 */
async function vaultDown(): Promise<boolean> {
  try {
    const response: unknown = await chrome.runtime.sendMessage({
      type: "vault-status",
    });
    return (
      typeof response === "object" &&
      response !== null &&
      "access" in response &&
      response.access === "unavailable"
    );
  } catch {
    return false;
  }
}

/**
 * Say a change couldn't be saved, and that the vault is why when it is.
 */
async function saveFailed(): Promise<void> {
  showStatus(
    (await vaultDown())
      ? "Couldn't save, since the vault is unavailable right now. datafog will keep trying to open the vault. Try again later."
      : "Couldn't save. Try again.",
  );
}

/**
 * Save one change, leaving the rest as saved, since the side panel may have
 * changed a list since this page loaded.
 *
 * @param change The settings that changed.
 * @returns Once it's saved.
 */
function save(change: Partial<Settings>): Promise<void> {
  saving = trackSave(
    saving
      .then(async () => {
        await saveSettings({ ...(await loadSettings()), ...change });
        showStatus("Saved");
      })
      // A failed save leaves the rest to run
      .catch(saveFailed),
  );
  return saving;
}

/**
 * The setting a form control holds, as it now stands.
 *
 * @param control The control that changed.
 * @returns The changed setting, or null for anything else.
 */
function changeFrom(control: EventTarget | null): Partial<Settings> | null {
  if (detector && control === detector)
    return { detector: detector.value === "cnn" ? "cnn" : "rampart" };
  if (control === autoReplaceOnPaste)
    return { autoReplaceOnPaste: autoReplaceOnPaste.checked };
  if (control === blockSends) return { blockSends: blockSends.checked };
  if (!(control instanceof HTMLInputElement)) return null;
  if (sites.contains(control))
    return { off: valuesOf("#sites input:not(:checked)") };
  return control.closest("#types")
    ? { entities: valuesOf("#types input:checked") }
    : null;
}

const isTheme = (value: string): value is Theme =>
  value === "system" || value === "light" || value === "dark";

// Checkboxes save right away; the theme is its own local choice
document.addEventListener("change", (event) => {
  const target = event.target;
  if (target instanceof HTMLInputElement && target.name === "theme") {
    if (isTheme(target.value))
      void trackSave(
        saveTheme(target.value)
          .then(() => showStatus("Saved"))
          .catch(() => showStatus("Couldn't save. Try again.")),
      );
    return;
  }
  const change = changeFrom(target);
  if (change) void save(change);
});

// Usage consent belongs to this profile, independent of the encrypted vault.
const usage = document.querySelector<HTMLInputElement>("#usage-consent")!;
const usageStatus = document.querySelector<HTMLElement>("#usage-status")!;
void getUsageConsent().then(
  (enabled) => {
    usage.checked = enabled;
    usage.disabled = false;
  },
  () => {
    usageStatus.textContent =
      "Couldn’t load your sharing preference. Reload to try again.";
  },
);
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && CONSENT_KEY in changes) {
    usage.checked = changes[CONSENT_KEY].newValue === true;
    usageStatus.textContent = usage.checked
      ? "Sharing is on."
      : "Sharing is off. Unsent counts cleared.";
  }
});
usage.addEventListener("change", () => {
  const enabled = usage.checked;
  usage.disabled = true;
  usageStatus.textContent = "Saving…";
  void trackSave(
    setUsageConsent(enabled, "settings")
      .then(
        () => {
          usageStatus.textContent = enabled
            ? "Sharing is on."
            : "Sharing is off. Unsent counts cleared.";
        },
        async () => {
          usage.checked = await getUsageConsent().catch(() => !enabled);
          usageStatus.textContent =
            "Couldn’t confirm your change. Please try again.";
        },
      )
      .finally(() => {
        usage.disabled = false;
      }),
  );
});

// A theme chosen in another window shows here too
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local" || !(THEME_KEY in changes)) return;
  for (const radio of document.querySelectorAll<HTMLInputElement>(
    'input[name="theme"]',
  ))
    radio.checked = radio.value === currentTheme();
});

/**
 * Put the sites, types and holding sends back as they were on install,
 * keeping the user's lists.
 */
async function restoreDefaults(): Promise<void> {
  if (
    !window.confirm(
      "Restore the default sites, types and behavior? Your rules are kept.",
    )
  )
    return;
  const {
    off,
    entities,
    blockSends: hold,
    autoReplaceOnPaste: paste,
  } = DEFAULT_SETTINGS;
  await save({
    off,
    entities,
    blockSends: hold,
    autoReplaceOnPaste: paste,
    detector: DEFAULT_SETTINGS.detector,
  });
  if (detector) detector.value = DEFAULT_SETTINGS.detector ?? "rampart";
  for (const box of document.querySelectorAll<HTMLInputElement>("#sites input"))
    box.checked = !off.includes(box.value);
  for (const box of document.querySelectorAll<HTMLInputElement>("#types input"))
    box.checked = entities.includes(box.value);
  blockSends.checked = hold;
  autoReplaceOnPaste.checked = paste;
}

document
  .querySelector("#restore")!
  .addEventListener("click", () => void restoreDefaults());

/*
 * Deleting vault data lives here, with the other lasting choices, rather
 * than in the sidebar. It needs DELETE typed, and reports a partial failure
 * as one rather than closing the form as if it worked.
 */
const deleteForm = document.querySelector<HTMLFormElement>("#delete")!;
const deleteOpen = document.querySelector<HTMLButtonElement>("#delete-open")!;
const deleteConfirm =
  document.querySelector<HTMLInputElement>("#delete-confirm")!;
const deleteSubmit =
  document.querySelector<HTMLButtonElement>("#delete-submit")!;
const deleteCancel =
  document.querySelector<HTMLButtonElement>("#delete-cancel")!;
const deleteStatus = document.querySelector<HTMLElement>("#delete-status")!;
let deletion: "idle" | "confirming" | "deleting" = "idle";
guardUpdates(
  () =>
    writes === 0 &&
    deletion === "idle" &&
    !document
      .querySelector<HTMLInputElement>("#allowlist-value")!
      .value.trim() &&
    !document.querySelector<HTMLInputElement>("#denylist-value")!.value.trim(),
);
const confirmed = () => deleteConfirm.value.trim().toUpperCase() === "DELETE";

function showDelete(open: boolean): void {
  deletion = open ? "confirming" : "idle";
  deleteForm.hidden = !open;
  deleteOpen.hidden = open;
  deleteConfirm.value = "";
  deleteSubmit.disabled = true;
  if (open) deleteConfirm.focus();
  else deleteOpen.focus();
}
deleteOpen.addEventListener("click", () => {
  deleteStatus.textContent = "";
  showDelete(true);
});
deleteCancel.addEventListener("click", () => {
  if (deletion !== "deleting") showDelete(false);
});
deleteConfirm.addEventListener("input", () => {
  deleteSubmit.disabled = !confirmed();
});
deleteForm.addEventListener("submit", (event) => {
  event.preventDefault();
  if (deletion !== "confirming" || !confirmed()) return;
  deletion = "deleting";
  deleteSubmit.disabled = true;
  deleteCancel.disabled = true;
  deleteStatus.textContent = "Deleting…";
  void (async () => {
    let response: VaultStatus | ErrorResponse;
    try {
      response = (await chrome.runtime.sendMessage({
        type: "vault-delete",
      })) ?? { error: "no_response" };
    } catch {
      response = { error: "extension_reloaded" };
    }
    deleteCancel.disabled = false;
    showDelete(false);
    deleteStatus.textContent =
      "error" in response
        ? `Deletion didn't finish. Some data may remain; delete again to finish. (${response.error})`
        : "vault data deleted. Placeholders already in chats can't be shown again.";
    deleteStatus.classList.toggle("warning", "error" in response);
    if (!("error" in response)) await refreshRules().catch(saveFailed);
  })();
});

const refreshRules = setupRules((task) => {
  saving = trackSave(
    saving
      .then(task)
      .then(() => showStatus("Saved"))
      .catch(saveFailed),
  );
});
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && ("policyVersion" in changes || "settings" in changes))
    void refreshRules().catch(saveFailed);
});
void render()
  .then(() => refreshRules())
  .then(() => {
    if (location.hash === "#rules")
      document.getElementById("rules")?.scrollIntoView();
  })
  .catch(() => {
    showStatus(
      "Settings unavailable. Open the sidebar to retry storage access or migrate existing data.",
    );
    for (const control of document.querySelectorAll<
      HTMLInputElement | HTMLTextAreaElement | HTMLButtonElement
      // Keep recovery controls available even when preferences cannot load.
    >(
      "input:not(#delete-confirm):not(#usage-consent):not([name='theme']), button:not([id^='delete-']):not(#check-update):not(#update-now)",
    ))
      control.disabled = true;
  });
