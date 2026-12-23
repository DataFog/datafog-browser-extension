import { SCOPED_RESTORATION } from "./scoped-restoration";
/**
 * Service worker: keeps the offscreen document open and passes the content
 * script's requests to it. Core runs there, since Chrome stops this worker
 * when idle.
 */

import {
  coded,
  NO_CHAT_BOX,
  NO_CHAT_BOX_UPDATE,
  toError,
  type PdfDraft,
  type ErrorResponse,
  type OffscreenRequest,
  type PanelNotice,
  type PanelRequest,
  type Request,
  type TabRequest,
  type VaultRequest,
  type VaultRouting,
  type VaultStatus,
} from "./messages";
import { panelAllowed, panelPath, UNAVAILABLE_POPUP } from "./panel-access";
import { blockingSends, DEFAULT_SETTINGS, type Settings } from "./settings";
import { PENDING_UPDATE, updateWaiting } from "./update";
import { UNREACHED_TABS } from "./welcome-state";

import {
  handleUsage,
  newWelcome,
  registerUsage,
  type UsageRequest,
} from "./usage";

registerUsage();

let opening: Promise<void> | undefined;

/**
 * Open the offscreen document unless it's already open.
 *
 * @returns Resolves once the document is ready for messages.
 */
async function ensureOffscreen(): Promise<void> {
  if (await chrome.offscreen.hasDocument()) return;
  // Concurrent requests share one creation; Chrome allows only one document
  opening ??= chrome.offscreen
    .createDocument({
      url: "offscreen.html",
      reasons: [chrome.offscreen.Reason.WORKERS],
      justification: "Runs datafog Core and the FogVault Worker.",
    })
    .finally(() => {
      opening = undefined;
    });
  await opening;
}

/**
 * Throw an error response's code, so failures reach the caller as errors.
 *
 * @param response A response that may be an error.
 * @returns The response, if it isn't one.
 */
function settled<T>(response: T | ErrorResponse | undefined): T {
  if (response === undefined) throw coded("no_response");
  if (typeof response === "object" && response !== null && "error" in response)
    throw coded(response.error);
  return response;
}

/**
 * Pass a vault request to the offscreen document.
 *
 * @param request The request.
 * @returns Its response.
 */
interface StorageResponse<T> {
  result: T;
  storage?: {
    routing?: VaultRouting;
    migrated?: boolean;
    deleted?: boolean;
    settings?: Settings;
  };
}
function isStorageResponse<T>(
  response: T | StorageResponse<T>,
): response is StorageResponse<T> {
  return (
    typeof response === "object" && response !== null && "result" in response
  );
}

/**
 * Tell the offscreen document a tab's draft is gone: sent, emptied, or left
 * behind by its page. Doesn't open the document just for this.
 *
 * @param tabId The tab, if known.
 * @returns What the offscreen document answered.
 */
async function forgetDraft(tabId?: number): Promise<unknown> {
  if (!(await chrome.offscreen.hasDocument())) return { cleared: true };
  return forwardVault({ type: "forget-draft", tabId });
}

async function forwardVault<T>(
  request: VaultRequest | OffscreenRequest["request"],
  host?: string,
): Promise<T> {
  await ensureOffscreen();
  const bootstrap = await chrome.storage.local.get<{
    settings?: Partial<Settings>;
    vaultDeleting?: boolean;
    vault?: VaultRouting;
  }>(["settings", "vaultDeleting", "vault"]);
  if (bootstrap.vaultDeleting && request.type !== "vault-delete")
    throw coded("vault_deletion_incomplete");
  const forwarded: OffscreenRequest = {
    target: "offscreen",
    request,
    settings: DEFAULT_SETTINGS,
    legacySettings: bootstrap.settings,
    routing: bootstrap.vault ?? null,
    host,
  };
  const response = settled<T | StorageResponse<T>>(
    await chrome.runtime.sendMessage<
      OffscreenRequest,
      T | StorageResponse<T> | ErrorResponse
    >(forwarded),
  );
  if (!isStorageResponse(response)) return response;
  const { result, storage } = response;
  try {
    if (storage?.deleted) {
      // Kept where old settings wait, so the next vault takes them in
      if (storage.settings)
        await chrome.storage.local.set({ settings: storage.settings });
      else await chrome.storage.local.remove("settings");
      await chrome.storage.local.remove(["vault", "vaultDeleting"]);
    } else if (storage?.routing) {
      await chrome.storage.local.set({ vault: storage.routing });
      // The offscreen host reports migration only after ciphertext readback.
      if (storage.migrated && bootstrap.settings !== undefined)
        await chrome.storage.local.remove("settings");
    }
  } catch (error) {
    if (
      (request.type === "pseudonymize" || request.type === "apply") &&
      typeof result === "object" &&
      result !== null &&
      "saved" in result &&
      result.saved === true
    )
      return { ...result, warning: "metadata_cleanup_incomplete" };
    throw error;
  }
  return result;
}

/**
 * Ask a ChatGPT tab's content script something.
 *
 * @param tabId The tab.
 * @param request The request.
 * @returns Its response.
 */
async function askTab<T>(tabId: number, request: TabRequest): Promise<T> {
  return settled(
    await chrome.tabs.sendMessage<TabRequest, T | ErrorResponse>(
      tabId,
      request,
    ),
  );
}

/** Have every tab check its chat box again, since what's skipped changed. */
async function recheckTabs(policyVersion?: string): Promise<void> {
  for (const { id } of await chrome.tabs.query({})) {
    // Tabs without DataFog's content script don't answer
    if (id !== undefined)
      await askTab(id, {
        type: "recheck",
        ...(policyVersion ? { policyVersion } : {}),
      }).catch(() => {});
  }
}

/**
 * Forward a policy-changing request, store its new policy version, and recheck
 * open tabs even if the save fails.
 *
 * @param request The policy-changing request.
 * @param host The sending page's host, if any.
 * @returns The saved response and new policy version.
 */
async function savePolicy(
  request:
    | Extract<PanelRequest, { type: "settings-save" | "always-allow" }>
    | Extract<Request, { type: "always-flag" }>,
  host?: string,
): Promise<{ saved: true; policyVersion: string }> {
  let policyVersion: string | undefined;
  try {
    const result = await forwardVault<{ saved: true; policyVersion: string }>(
      request,
      host,
    );
    policyVersion = result.policyVersion;
    await chrome.storage.local.set({ policyVersion });
    return result;
  } finally {
    await recheckTabs(policyVersion);
  }
}

/**
 * Handle one request from the side panel.
 *
 * @param request The request.
 * @returns The response to send back.
 */
async function handlePanel(request: PanelRequest): Promise<unknown> {
  if (request.type === "pdf-target") {
    const [tab] = await chrome.tabs.query({
      active: true,
      windowId: request.windowId,
    });
    if (tab?.id === undefined) throw coded("no_tab");
    const draft = await askTab<Omit<PdfDraft, "tabId">>(tab.id, {
      type: "pdf-draft",
    });
    return { ...draft, tabId: tab.id };
  }
  if (
    request.type === "pdf-scan" ||
    request.type === "pdf-preview" ||
    request.type === "pdf-apply"
  ) {
    const tab = await chrome.tabs.get(request.draft.tabId);
    if (tab.url !== request.draft.url) throw coded("pdf_target_changed");
    if (request.type === "pdf-preview" || request.type === "pdf-apply") {
      if (!tab.active) throw coded("pdf_target_changed");
      await askTab(tab.id!, { type: "pdf-check", draft: request.draft });
    }
    return forwardVault(request, hostOf(request.draft.url));
  }
  if (request.type === "pdf-check-target" || request.type === "pdf-insert") {
    const tab = await chrome.tabs.get(request.draft.tabId);
    if (!tab.active || tab.url !== request.draft.url)
      throw coded("pdf_target_changed");
    return askTab(
      tab.id!,
      request.type === "pdf-insert"
        ? {
            type: "pdf-insert-approved",
            draft: request.draft,
            text: request.text,
          }
        : { type: "pdf-check", draft: request.draft },
    );
  }
  if (request.type === "update-status") return { ready: await updateWaiting() };
  if (request.type === "settings-save" || request.type === "always-allow")
    return savePolicy(request);
  // A value marked not sensitive, or no longer, changes what open chats count
  if (request.type === "choice-clear") {
    let policyVersion: string | undefined;
    try {
      const status = await forwardVault<VaultStatus>(request);
      policyVersion = status.policyVersion;
      await chrome.storage.local.set({
        policyVersion: policyVersion ?? crypto.randomUUID(),
      });
      return status;
    } finally {
      await recheckTabs(policyVersion);
    }
  }
  if (request.type === "forget-original") {
    try {
      return await forwardVault(request);
    } finally {
      await recheckTabs();
    }
  }
  if (request.type === "vault-delete") {
    await chrome.storage.local.set({ vaultDeleting: true });
    const status = await forwardVault<VaultStatus>(request);
    await recheckTabs();
    return status;
  }
  return forwardVault(request);
}

/**
 * Whether a message came from one of this extension's own pages, such as the
 * side panel, rather than a content script in a web page.
 *
 * @param sender The message's sender.
 * @returns True for an extension page.
 */
function fromExtensionPage(sender: chrome.runtime.MessageSender): boolean {
  if (sender.id !== chrome.runtime.id) return false;
  // The side panel has no tab
  if (sender.tab === undefined)
    return sender.url?.startsWith(chrome.runtime.getURL("")) === true;
  // The settings and welcome pages open in tabs and use the vault from there
  const page = sender.url?.split(/[?#]/)[0];
  return (
    page === chrome.runtime.getURL("options.html") ||
    page === chrome.runtime.getURL("welcome.html")
  );
}

const PANEL_REQUESTS = new Set<string>([
  "pdf-target",
  "pdf-check-target",
  "pdf-scan",
  "pdf-preview",
  "pdf-apply",
  "pdf-preview-cancel",
  "pdf-insert",
  "vault-status",
  "update-status",
  "vault-delete",
  "forget-original",
  "choice-clear",
  "always-allow",
  "settings-save",
]);

/**
 * Whether a request is one only the side panel may send.
 *
 * @param request The request.
 * @returns True for a side panel request.
 */
function isPanelRequest(
  request: Request | PanelRequest,
): request is PanelRequest {
  return PANEL_REQUESTS.has(request.type);
}

/**
 * The host of a page that sent a request.
 *
 * @param url The page's address, if known.
 * @returns Its host, or undefined if there's no address.
 */
function hostOf(url?: string): string | undefined {
  return url ? new URL(url).hostname : undefined;
}

/**
 * Handle one request from a content script.
 *
 * @param request The request.
 * @param tab The sending tab, if any.
 * @param host The sending page's host, which sets whether checking is on.
 * @returns The response to send back.
 */
async function handle(
  request: Request,
  tab?: chrome.tabs.Tab,
  host?: string,
): Promise<unknown> {
  const tabId = tab?.id;
  if (request.type === "apply") {
    if (!tab || tabId === undefined) throw coded("no_tab");
    return forwardVault({ ...request, tabId }, host);
  }
  if (request.type === "pseudonymize") {
    if (!tab || tabId === undefined) throw coded("no_tab");
    return forwardVault(
      {
        type: "pseudonymize",
        text: request.text,
        tabId,
        ...(request.previewId ? { previewId: request.previewId } : {}),
      },
      host,
    );
  }
  if (request.type === "settings-get") return forwardVault(request, host);
  if (request.type === "forget-draft") return forgetDraft(tabId);
  if (request.type === "always-flag") return savePolicy(request, host);
  if (request.type === "restore" && SCOPED_RESTORATION)
    throw coded("unverified_conversation");
  if (request.type === "restore") return forwardVault(request, host);
  if (request.type === "protection") {
    // A broken page may be fixed by an update that's waiting to install
    const updateReady = !request.protected && (await updateWaiting());
    // Toolbar "!" when the chat box can't be found (the page isn't protected)
    await chrome.action.setBadgeText({
      tabId,
      text: request.protected ? "" : "!",
    });
    await chrome.action.setTitle({
      tabId,
      title: request.protected
        ? "Open datafog"
        : updateReady
          ? NO_CHAT_BOX_UPDATE
          : NO_CHAT_BOX,
    });
    return { updateReady };
  }

  if (request.type === "block-sends") {
    return {
      blockSends: blockingSends(
        await forwardVault<Settings>({ type: "settings-get" }, host),
      ),
    };
  }

  if (request.type === "scan" || request.type === "select")
    return forwardVault({ ...request, tabId }, host);
  throw coded("not_allowed");
}

// Registered synchronously, as Manifest V3 requires
chrome.runtime.onMessage.addListener(
  (
    request:
      Request | PanelRequest | OffscreenRequest | PanelNotice | UsageRequest,
    sender,
    respond,
  ) => {
    // The vault's notices to the side panel also say when it locked

    // Messages for the offscreen document or the side panel aren't for us
    if ("target" in request) return false;
    if (request.type === "usage-record" || request.type === "usage-consent") {
      void handleUsage(request, sender).then(respond, () => respond(false));
      return true;
    }
    let pending: Promise<unknown>;
    if (!isPanelRequest(request))
      pending = handle(request, sender.tab, hostOf(sender.url));
    else if (fromExtensionPage(sender)) pending = handlePanel(request);
    else pending = Promise.reject(coded("not_allowed"));
    pending.then(respond, (error) => {
      const response = toError(error);
      // The code only: an error's message can quote prompt text. A check
      // replaced by a newer one didn't fail.
      if (response.error !== "scan_superseded")
        console.warn(`datafog ${request.type} failed: ${response.error}`);
      respond(response);
    });
    return true;
  },
);

// Saved for pages and the side panel, since this worker may stop before they ask
chrome.runtime.onUpdateAvailable.addListener(({ version }) => {
  void chrome.storage.local.set({ [PENDING_UPDATE]: version });
  const notice: PanelNotice = { target: "panel", type: "update-ready" };
  // No panel open means no one to tell
  chrome.runtime.sendMessage(notice).catch(() => {});
});

// The toolbar icon opens the side panel where the tab has one; elsewhere it
// shows a popup saying the panel doesn't open there
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true });

/** The hosts checking is turned off for, read once until settings change. */
let turnedOff: Promise<string[]> | undefined;

/**
 * The hosts checking is turned off for.
 *
 * @returns The hosts, or none if settings can't be read.
 */
function offHosts(): Promise<string[]> {
  turnedOff ??= forwardVault<Settings>({ type: "settings-get" }).then(
    ({ off }) => (Array.isArray(off) ? off : []),
    () => {
      // Try again next time rather than keep a failure
      turnedOff = undefined;
      return [];
    },
  );
  return turnedOff;
}

/**
 * Give a tab the side panel only on a supported site that checking is on
 * for, and the "not here" popup anywhere else.
 *
 * @param tabId The tab.
 * @param url The tab's address, if datafog may see it.
 */
async function syncTab(tabId: number, url?: string): Promise<void> {
  const allowed = panelAllowed(url, await offHosts());
  await chrome.sidePanel.setOptions(
    allowed
      ? { tabId, path: panelPath(tabId), enabled: true }
      : { tabId, enabled: false },
  );
  await chrome.action.setPopup({
    tabId,
    popup: allowed ? "" : UNAVAILABLE_POPUP,
  });
}

const MASK_SELECTION = "mask-selection";

/** Offer Mask selection only on the chat sites that checking is on for. */
async function syncMenu(): Promise<void> {
  const off = await offHosts();
  const sites = (
    chrome.runtime.getManifest().content_scripts?.[0]?.matches ?? []
  ).filter((pattern) => !off.some((host) => pattern.includes(`//${host}/`)));
  // No patterns would mean every page
  await chrome.contextMenus.update(
    MASK_SELECTION,
    sites.length
      ? { documentUrlPatterns: sites, visible: true }
      : { visible: false },
  );
}

/** Add the right-click menu item. Chrome keeps it until the next update. */
async function createMenu(): Promise<void> {
  await chrome.contextMenus.removeAll();
  chrome.contextMenus.create({
    id: MASK_SELECTION,
    title: "Mask selection with datafog",
    contexts: ["selection"],
    documentUrlPatterns:
      chrome.runtime.getManifest().content_scripts?.[0]?.matches,
  });
}

chrome.contextMenus.onClicked.addListener(({ menuItemId }, tab) => {
  if (menuItemId !== MASK_SELECTION || tab?.id === undefined) return;
  const request: TabRequest = { type: "mask-selection" };
  // The page reads its own selection, so no text passes through here
  void chrome.tabs.sendMessage(tab.id, request, { frameId: 0 }).catch(() => {});
});

/** Bring the menu and every open tab's side panel and popup up to date. */
async function syncTabs(): Promise<void> {
  await syncMenu().catch(() => {});
  const tabs = await chrome.tabs.query({});
  await Promise.all(
    tabs.flatMap(({ id, url }) =>
      id === undefined ? [] : [syncTab(id, url).catch(() => {})],
    ),
  );
}

// Chrome clears a tab's popup when it moves to another page, so set both
// again as each page loads
chrome.tabs.onUpdated.addListener((tabId, { url, status }, tab) => {
  if (url !== undefined || status !== undefined)
    void syncTab(tabId, tab.url).catch(() => {});
  if (url !== undefined) void forgetDraft(tabId).catch(() => {});
});

chrome.tabs.onRemoved.addListener(
  (tabId) => void forgetDraft(tabId).catch(() => {}),
);

// Turning a site off closes its panels; a new vault rereads which sites are off
chrome.storage.onChanged.addListener((changes, area) => {
  const deleted = "vault" in changes && changes.vault.newValue === undefined;
  if (
    area !== "local" ||
    !("policyVersion" in changes || "settings" in changes || deleted)
  )
    return;
  turnedOff = undefined;
  void syncTabs().catch(() => {});
});

chrome.runtime.onStartup.addListener(() => void syncTabs().catch(() => {}));

/**
 * Run the content script in chat tabs that were open before install or an
 * update; Chrome only runs it on pages that load afterwards. A tab that
 * already has a live copy keeps it (see single.ts).
 *
 * @returns The tabs it couldn't reach, which need a reload instead.
 */
async function protectOpenTabs(): Promise<number[]> {
  const matches = chrome.runtime.getManifest().content_scripts?.[0]?.matches;
  if (!matches?.length) return [];
  const tabs = await chrome.tabs.query({ url: matches });
  const unreached: number[] = [];
  await Promise.all(
    tabs.map(async ({ id, discarded }) => {
      // A discarded tab reloads when it's next shown, and gets it then
      if (id === undefined || discarded) return;
      try {
        await chrome.scripting.executeScript({
          target: { tabId: id },
          files: ["content.js"],
        });
      } catch {
        unreached.push(id);
      }
    }),
  );
  return unreached;
}

/**
 * Whether this is an unpacked developer build rather than an installed
 * release.
 *
 * @returns True for a developer build.
 */
async function isDevBuild(): Promise<boolean> {
  try {
    return (await chrome.management.getSelf()).installType === "development";
  } catch {
    return false;
  }
}

chrome.runtime.onInstalled.addListener(({ reason }) => {
  void (async () => {
    if (reason === "install") await newWelcome().catch(() => {});
    await createMenu().catch(() => {});
    const unreached = await protectOpenTabs().catch(() => []);
    await chrome.storage.local.set({ [UNREACHED_TABS]: unreached });
    await syncTabs().catch(() => {});
    // Welcome a new install. A developer build also shows it on every reload
    // and update, so onboarding can be tested; a release never does.
    if (reason === "install" || (reason === "update" && (await isDevBuild())))
      await chrome.tabs.create({ url: chrome.runtime.getURL("welcome.html") });
  })();
});
