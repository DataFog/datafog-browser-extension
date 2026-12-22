/**
 * Offscreen document: runs DataFog Core and the vault, so they stay loaded
 * while the side panel is closed and the service worker is stopped.
 */

import { FogVaultWorkspace } from "@datafog/core-fogvault-browser";
import { FogVault, randomId } from "@datafog/fogvault-browser";
import { Workspace } from "@datafog/wasm";
import { CnnSession } from "@datafog/wasm/cnn";

import {
  checkFindings,
  maskFindings,
  unresolvedSpans,
  ready,
  skipChoices,
  workspaceFindings,
} from "./detect";
import { DeviceKeys } from "./device";
import { MaskOnly, MaskOnlyPdf, pdfChunksValid } from "./mask-only";
import {
  coded,
  toError,
  type OffscreenRequest,
  type PanelNotice,
  type PreviewResponse,
  type Request,
} from "./messages";
import { documentScanner } from "./document-scan";
import { IdleTabs } from "./idle-tabs";
import { MaskedEdits } from "./masked-edit";
import { ModelScanner } from "./model";
import { RampartSession } from "./rampart";
import { ScanOnce } from "./scan-once";
import {
  blockingSends,
  forSite,
  normalizeSettings,
  type Settings,
} from "./settings";
import type { VaultRouting, ReviewItem } from "./messages";
import { VaultHost } from "./vault";

// Start loading Core right away; requests wait on it
const engine = ready();

// The model loads on the first scan that needs it
const openCnn = () =>
  CnnSession.open({
    // Its Worker loads from Core's own unbundled files
    workerUrl: chrome.runtime.getURL("datafog/wasm/cnn/worker.js"),
  });
// The draft check running now, which a newer one for its tab can stop
let activeScan:
  { message: OffscreenRequest; controller: AbortController } | undefined;
const openRampart = () =>
  RampartSession.open(() => activeScan?.controller.signal);
const model = new ModelScanner(openRampart);
// A draft DataFog just masked reuses the model's findings
const maskedEdits = new MaskedEdits(model.scan, () => !model.unavailable);

/**
 * Forget a draft that's gone, and what the model read in it.
 *
 * @param tab The tab it was in, or undefined for every tab.
 */
function forgetDraft(tab?: number): void {
  maskedEdits.forget(tab);
  model.forget(tab);
}
const idleTabs = new IdleTabs(forgetDraft);

// A draft's review and its counts use the same scan
const draftScan = new ScanOnce(maskedEdits.scan);
const scanDocument = documentScanner(model.scan);
const selectModel = (settings: Settings) =>
  model.selectModel(settings.detector === "cnn" ? openCnn : openRampart);

const devices = new DeviceKeys();
// Device keys load once; requests wait on them, as on Core
const loaded = devices.load();

const host = new VaultHost({
  devices,
  now: Date.now,
  newVault: (providers) =>
    new FogVault({
      // Room for one workspace; FogVault rejects anything larger
      limits: {
        payload: 16 * 1024 * 1024,
        metadata: 88,
        records: 64,
        staging: 32 * 1024 * 1024,
      },
      kdfProfiles: [{ memory_kib: 65_536, passes: 3 }],
      storageProfile: "arraybuffer",
      // Password, or a remembered device; room for a device key a month
      access: {
        profiles: ["password", "password-or-device"],
        maxDescriptorBytes: 4096,
        maxDeviceSlots: 16,
        maxProviderBlobBytes: 256,
      },
      providers,
      // The Worker loads from its own unbundled files
      workerUrl: chrome.runtime.getURL("fogvault/worker.mjs"),
    }),
  createOwner: (vault, route) =>
    FogVaultWorkspace.create({
      Workspace,
      vault,
      ...route,
    }),
  openOwner: (vault, { recordId, namespace }) =>
    FogVaultWorkspace.open({
      Workspace,
      vault,
      recordId,
      expectedNamespace: namespace,
    }),
  findings: (text, settings) =>
    workspaceFindings(text, settings, draftScan.scan),
  pdfFindings: (text, settings) =>
    workspaceFindings(text, settings, scanDocument),
  randomId,
  storeExists: async (name) =>
    (await indexedDB.databases()).some((database) => database.name === name),
  deleteStore: (name) =>
    new Promise((resolve, reject) => {
      const request = indexedDB.deleteDatabase(name);
      request.addEventListener("success", () => resolve());
      request.addEventListener("blocked", () =>
        reject(coded("delete_blocked")),
      );
      request.addEventListener("error", () => reject(coded("delete_failed")));
    }),
  notify: () => {
    const notice: PanelNotice = { target: "panel", type: "vault-changed" };
    // No panel open means no one to tell
    chrome.runtime.sendMessage(notice).catch(() => {});
  },
  // A locked vault keeps no draft around
  locked: () => forgetDraft(),
});

// The badge and Redact skip values remembered as not sensitive, while unlocked
const scanner = skipChoices(draftScan.scan, () => host.notSensitive());
const pdfScanner = skipChoices(scanDocument, () => host.notSensitive());

// Masking for good while the vault can't be reached
const maskOnly = new MaskOnly();
const maskOnlyPdf = new MaskOnlyPdf();
/** Requests that still work, Mask only, while the vault can't be reached. */
const WITHOUT_VAULT = new Set([
  "scan",
  "select",
  "apply",
  "settings-get",
  "pdf-scan",
  "pdf-preview",
  "pdf-apply",
  "pdf-preview-cancel",
]);

/**
 * Answer one request forwarded by the service worker.
 *
 * @param message The forwarded request, the settings and the vault's routing.
 * @returns The response to send back.
 */
interface Preferences {
  version: 1;
  policyVersion: string;
  settings: Settings;
  markers: string[];
}
type PolicyState =
  | { phase: "unloaded" | "reading" }
  | { phase: "ready"; value: Preferences }
  | { phase: "saving"; operationId: string }
  | { phase: "uncertain"; operationId: string; error: string }
  | { phase: "unavailable"; error: string };
let policyState: PolicyState = { phase: "unloaded" };

/** The cache is revoked before a write, including an ambiguous readback failure. */
async function commitPreferences(next: Preferences): Promise<void> {
  const operationId = crypto.randomUUID();
  policyState = { phase: "saving", operationId };
  try {
    await devices.writePreferences(next);
    policyState = { phase: "ready", value: next };
  } catch (error) {
    policyState = {
      phase: "uncertain",
      operationId,
      error: toError(error).error,
    };
    throw error;
  }
}
type AccessState =
  | { phase: "unloaded" | "initializing" }
  | { phase: "ready"; routing: VaultRouting }
  | { phase: "unavailable"; error: string };
let accessState: AccessState = { phase: "unloaded" };

function sameRouting(
  a: VaultRouting | null | undefined,
  b: VaultRouting | null | undefined,
): boolean {
  if (!a || !b) return false;
  return (
    a.recordId === b.recordId &&
    a.namespace === b.namespace &&
    Boolean(a.automatic) === Boolean(b.automatic) &&
    a.preferences === b.preferences
  );
}

async function access(routing: VaultRouting | null): Promise<VaultRouting> {
  if (
    accessState.phase === "ready" &&
    host.isOpen() &&
    (!routing || sameRouting(routing, accessState.routing))
  )
    return accessState.routing;
  accessState = { phase: "initializing" };
  try {
    const backup = await devices.readRouting();
    if (
      routing &&
      backup &&
      (routing.recordId !== backup.recordId ||
        routing.namespace !== backup.namespace)
    )
      throw coded("vault_routing_conflict");
    let currentRouting =
      routing && backup
        ? {
            ...backup,
            ...routing,
            automatic: routing.automatic || backup.automatic,
            preferences: routing.preferences ?? backup.preferences,
          }
        : (routing ?? backup);
    if (!currentRouting) {
      // Existing data without its routing is an access failure, never a new store.
      const databases = await indexedDB.databases();
      if (
        databases.some(({ name }) => name === "datafog") ||
        devices.existing()
      )
        throw coded("vault_bootstrap_incomplete");
      const password = crypto.getRandomValues(new Uint8Array(32));
      try {
        const created = await host.create(
          Array.from(password, (byte) =>
            byte.toString(16).padStart(2, "0"),
          ).join(""),
          null,
          true,
        );
        currentRouting = { ...created.routing, automatic: true };
        await devices.writeRouting(currentRouting);
      } finally {
        password.fill(0);
      }
    }
    await host.automaticAccess(currentRouting);
    accessState = { phase: "ready", routing: currentRouting };
    return currentRouting;
  } catch (error) {
    const code = toError(error).error;
    accessState = {
      phase: "unavailable",
      error: code,
    };
    throw error;
  }
}

function isPreferences(value: unknown): value is Preferences {
  if (
    typeof value !== "object" ||
    value === null ||
    !("version" in value) ||
    value.version !== 1 ||
    !("policyVersion" in value) ||
    typeof value.policyVersion !== "string" ||
    !("markers" in value) ||
    !Array.isArray(value.markers) ||
    !value.markers.every((item) => typeof item === "string") ||
    !("settings" in value) ||
    typeof value.settings !== "object" ||
    value.settings === null
  )
    return false;
  const settings = value.settings;
  return (
    "off" in settings &&
    Array.isArray(settings.off) &&
    settings.off.every((item) => typeof item === "string") &&
    "entities" in settings &&
    Array.isArray(settings.entities) &&
    settings.entities.every((item) => typeof item === "string") &&
    "allowlist" in settings &&
    Array.isArray(settings.allowlist) &&
    settings.allowlist.every((item) => typeof item === "string") &&
    "denylist" in settings &&
    Array.isArray(settings.denylist) &&
    settings.denylist.every((item) => typeof item === "string") &&
    "blockSends" in settings &&
    typeof settings.blockSends === "boolean" &&
    (!("keyboardShortcuts" in settings) ||
      typeof settings.keyboardShortcuts === "boolean") &&
    (!("autoReplaceOnPaste" in settings) ||
      typeof settings.autoReplaceOnPaste === "boolean")
  );
}

/** The token describes only committed policy, including legacy typed choices. */
async function policyVersion(stored: Preferences): Promise<string> {
  const bytes = new TextEncoder().encode(
    JSON.stringify([stored.policyVersion, host.notSensitive()]),
  );
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  bytes.fill(0);
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

async function policy(
  legacy?: Partial<Settings>,
  required = false,
): Promise<Preferences> {
  if (policyState.phase === "ready") return policyState.value;
  // Every retry after an uncertain write decrypts durable state before any scan.
  policyState = { phase: "reading" };
  try {
    const saved = await devices.readPreferences();
    if (saved) {
      if (!isPreferences(saved)) throw coded("preferences_invalid");
      policyState = { phase: "ready", value: saved };
      return saved;
    }
    if (required) throw coded("preferences_missing");
    const migrated: Preferences = {
      version: 1,
      policyVersion: crypto.randomUUID(),
      settings: normalizeSettings(legacy ?? {}),
      markers: [],
    };
    if (!isPreferences(migrated)) throw coded("preferences_invalid");
    await commitPreferences(migrated);
    return migrated;
  } catch (error) {
    // commitPreferences owns an uncertain write; reads own unavailable state.
    if (policyState.phase === "reading")
      policyState = { phase: "unavailable", error: toError(error).error };
    throw error;
  }
}

/**
 * The settings while the vault can't be reached: the last ones loaded, else
 * the saved ones if they can still be read, else the defaults. Nothing is
 * written.
 *
 * @param legacy Settings from before they moved to encrypted storage.
 * @returns The settings to check with.
 */
async function settingsWithoutVault(
  legacy?: Partial<Settings>,
): Promise<Preferences> {
  if (policyState.phase === "ready") return policyState.value;
  try {
    const saved = await devices.readPreferences();
    if (isPreferences(saved)) {
      policyState = { phase: "ready", value: saved };
      return saved;
    }
  } catch {
    // Unreadable without the vault; fall through to the defaults
  }
  return {
    version: 1,
    policyVersion: "defaults",
    settings: normalizeSettings(legacy ?? {}),
    markers: [],
  };
}

/** One-time flags are part of the reserved preview, never the stored policy. */
function reviewSettings(base: Settings, message: OffscreenRequest) {
  const request = message.request;
  const settings = forSite(normalizeSettings(base), message.host);
  if (
    request.type !== "always-flag" &&
    "phrases" in request &&
    request.phrases?.length
  ) {
    if (
      !Array.isArray(request.phrases) ||
      request.phrases.some((p) => typeof p !== "string" || !p.trim())
    )
      throw new Error("Invalid phrase");
    settings.denylist = [
      ...new Set([...settings.denylist, ...request.phrases]),
    ];
  }
  return settings;
}

/**
 * Answer a request that doesn't need the vault, masking values for good since
 * originals can't be saved.
 *
 * @param message The forwarded request.
 * @returns The response.
 */
async function handleWithoutVault(message: OffscreenRequest): Promise<unknown> {
  const { request } = message;
  const stored = await settingsWithoutVault(message.legacySettings);
  const settings = reviewSettings(stored.settings, message);
  await selectModel(settings);
  const version = await policyVersion(stored);
  switch (request.type) {
    case "scan":
    case "select": {
      const tabId = request.tabId ?? -1;
      if (!settings.enabled) {
        maskOnly.drop();
        return {
          seq: request.seq,
          enabled: false,
          counts: {},
          unresolved: [],
          findings: [],
          policyVersion: version,
          blockSends: blockingSends(settings),
          maskOnly: true,
        };
      }
      const checked =
        request.type === "select" && request.previewOnly === true
          ? undefined
          : await checkFindings(request.text, settings, scanner);
      const preview =
        request.type === "select"
          ? maskOnly.select(
              request.text,
              tabId,
              request.previewId,
              version,
              request.keep,
            )
          : maskOnly.preview(
              request.text,
              (await maskFindings(request.text, settings, scanner)).findings,
              tabId,
              version,
              request.keep,
            );
      const reservation: PreviewResponse = {
        seq: request.seq,
        enabled: true,
        ...preview,
        policyVersion: version,
        maskOnly: true,
      };
      if (!checked) return reservation;
      return {
        ...reservation,
        counts: checked.counts,
        unresolved: unresolvedSpans(checked.unresolved),
        blockSends: blockingSends(settings),
      };
    }
    case "apply":
      return maskOnly.apply(
        request.text,
        request.tabId,
        request.previewId,
        version,
      );
    case "settings-get":
      return { ...settings, policyVersion: version };
    case "pdf-scan": {
      if (!settings.enabled) throw coded("protection_disabled");
      if (request.text.length > 10000) throw coded("pdf_chunk_too_large");
      const found = await maskFindings(request.text, settings, pdfScanner);
      return {
        policyVersion: version,
        findings: found.findings.map((item) => ({
          start: item.start,
          end: item.end,
          original: item.original,
          entityType: item.entityType,
          action: "redact",
        })),
        unresolved: found.unresolved,
        blockSends: blockingSends(settings),
        modelUnavailable: model.unavailable,
        maskOnly: true,
      };
    }
    case "pdf-preview": {
      if (!settings.enabled) throw coded("protection_disabled");
      // Checked before any scan, so an oversized file isn't scanned
      if (!pdfChunksValid(request.chunks, version))
        throw coded("pdf_review_expired");
      const found = [];
      for (const chunk of request.chunks)
        found.push(
          (await maskFindings(chunk.text, settings, pdfScanner)).findings,
        );
      return maskOnlyPdf.preview(request.chunks, found, request.draft, version);
    }
    case "pdf-apply":
      if (!settings.enabled || request.policyVersion !== version)
        throw coded("pdf_review_expired");
      return maskOnlyPdf.apply(request.previewId, request.draft, version);
    case "pdf-preview-cancel":
      maskOnlyPdf.cancel(request.previewId);
      return { cancelled: true };
    default:
      throw coded("obsolete_request");
  }
}

function originals(stored: Preferences): ReviewItem[] {
  return stored.markers.flatMap((marker) => {
    const value = host.localOriginal(marker);
    return value
      ? [
          {
            entityType: /^\[\[(.+)_[A-Z0-9]+\]\]$/.exec(marker)?.[1] ?? "Value",
            original: value.original,
            marker,
          },
        ]
      : [];
  });
}

async function handle(message: OffscreenRequest): Promise<unknown> {
  await engine;
  await loaded;
  const { request } = message;
  const incomingRouting = message.routing ?? null;
  if (request.type === "vault-delete") {
    const routing = incomingRouting ?? (await devices.readRouting());
    // Settings outlive the vault: the next vault takes them in like old ones
    const { settings } = await settingsWithoutVault(message.legacySettings);
    const result = await host.deleteVault(routing);
    policyState = { phase: "unloaded" };
    accessState = { phase: "unloaded" };
    return { result, storage: { deleted: true, settings } };
  }
  let routing: VaultRouting;
  try {
    routing = await access(incomingRouting);
  } catch (error) {
    if (request.type === "vault-status") {
      const known =
        incomingRouting ?? (await devices.readRouting().catch(() => null));
      return {
        result: {
          ...host.status(known),
          access: "unavailable",
          reviewError: toError(error).error,
        },
      };
    }
    // No storage changes: nothing was read or migrated through the vault
    if (WITHOUT_VAULT.has(request.type))
      return { result: await handleWithoutVault(message) };
    throw error;
  }
  maskOnly.drop();
  maskOnlyPdf.drop();
  const stored = await policy(
    message.legacySettings,
    routing.preferences === 1,
  );
  if (routing.preferences !== 1) {
    routing = { ...routing, preferences: 1 };
    await devices.writeRouting(routing);
    accessState = { phase: "ready", routing };
  }
  const settings = reviewSettings(stored.settings, message);
  await selectModel(settings);
  let result: unknown;
  switch (request.type) {
    case "pdf-preview-cancel":
      host.pdfCancel(request.previewId);
      result = { cancelled: true };
      break;
    case "pdf-preview": {
      if (!settings.enabled) throw coded("protection_disabled");
      result = await host.pdfPreview(
        request.chunks,
        request.draft,
        settings,
        await policyVersion(stored),
      );
      break;
    }
    case "pdf-apply": {
      const version = await policyVersion(stored);
      if (!settings.enabled || request.policyVersion !== version)
        throw coded("pdf_review_expired");
      const response = await host.pdfApply(
        request.previewId,
        request.draft,
        settings,
        version,
      );
      if (response.saved) {
        try {
          await commitPreferences({
            ...stored,
            markers: [
              ...new Set([
                ...stored.markers,
                ...response.chunks.flatMap(
                  (chunk) => chunk.text.match(/\[\[[A-Z0-9_]+\]\]/g) ?? [],
                ),
              ]),
            ],
          });
        } catch {
          result = { ...response, warning: "originals_index_unavailable" };
          break;
        }
      }
      result = response;
      break;
    }
    case "pdf-scan": {
      if (!settings.enabled) throw coded("protection_disabled");
      if (request.text.length > 10000) throw coded("pdf_chunk_too_large");
      result = {
        policyVersion: await policyVersion(stored),
        ...(await host.pdfReview(request.text, settings)),
        reversibleManual: host.manualAvailable(),
        blockSends: blockingSends(settings),
        modelUnavailable: model.unavailable,
      };
      break;
    }
    case "scan":
    case "select": {
      const version = await policyVersion(stored);
      const preview = settings.enabled
        ? request.type === "select"
          ? await host.select(
              request.text,
              settings,
              request.tabId ?? -1,
              request.previewId,
              version,
              request.keep,
              request.redact,
            )
          : await host.preview(
              request.text,
              settings,
              request.tabId ?? -1,
              request.seq,
              version,
              request.keep,
              request.redact,
            )
        : { findings: [] };
      const reservation: PreviewResponse = {
        seq: request.seq,
        enabled: settings.enabled,
        ...preview,
        policyVersion: version,
      };
      // Inline Apply needs the validated reservation only. The badge and
      // post-edit scan still need fresh counts and unresolved findings.
      if (request.type === "select" && request.previewOnly === true) {
        result = reservation;
        break;
      }
      const checked = settings.enabled
        ? await checkFindings(request.text, settings, scanner)
        : { counts: {}, unresolved: [] };
      result = {
        ...reservation,
        counts: checked.counts,
        unresolved: settings.enabled
          ? unresolvedSpans([
              ...checked.unresolved,
              ...host.unresolvedIn(request.text),
            ])
          : [],
        modelUnavailable: settings.enabled && model.unavailable,
        blockSends: blockingSends(settings),
      };
      break;
    }
    case "settings-get":
      result = { ...settings, policyVersion: await policyVersion(stored) };
      break;
    case "settings-save": {
      const next = {
        ...stored,
        settings: normalizeSettings({
          ...request.settings,
          policyVersion: undefined,
        }),
        policyVersion: crypto.randomUUID(),
      };
      if (!isPreferences(next)) throw coded("preferences_invalid");
      await commitPreferences(next);
      await selectModel(next.settings);
      result = { saved: true, policyVersion: await policyVersion(next) };
      break;
    }
    case "always-allow":
      await host.allowValue(request.entityType, request.value);
      result = { saved: true, policyVersion: await policyVersion(stored) };
      break;
    case "always-flag": {
      if (
        !Array.isArray(request.phrases) ||
        request.phrases.length === 0 ||
        request.phrases.some((p) => typeof p !== "string" || !p.trim())
      )
        throw coded("invalid_phrase");
      const phrases = request.phrases.map((p) => p.trim());
      const next = {
        ...stored,
        settings: normalizeSettings({
          ...stored.settings,
          denylist: [...new Set([...stored.settings.denylist, ...phrases])],
          policyVersion: undefined,
        }),
        policyVersion: crypto.randomUUID(),
      };
      if (!isPreferences(next)) throw coded("preferences_invalid");
      await commitPreferences(next);
      result = { saved: true, policyVersion: await policyVersion(next) };
      break;
    }
    case "forget-original":
      await host.forget(request.marker);
      if (stored.markers.includes(request.marker)) {
        try {
          await commitPreferences({
            ...stored,
            markers: stored.markers.filter(
              (marker) => marker !== request.marker,
            ),
          });
        } catch {
          // The mapping retirement already succeeded; keep the response truthful.
        }
      }
      result = { saved: true };
      break;
    case "vault-status":
      result = {
        ...host.status(routing),
        access: accessState.phase === "ready" ? "ready" : "unavailable",
        originals: originals(stored),
      };
      break;
    case "apply":
    case "pseudonymize": {
      const response =
        request.type === "apply"
          ? await host.apply(
              request.text,
              request.tabId,
              settings,
              request.previewId,
              await policyVersion(stored),
            )
          : await host.replace(
              request.text,
              request.tabId,
              settings,
              request.previewId,
              await policyVersion(stored),
            );
      result = response;
      if (!response.saved) break;
      const markers = [
        ...new Set([
          ...stored.markers,
          ...(response.text.match(/\[\[[A-Z0-9_]+\]\]/g) ?? []),
        ]),
      ];
      const next = { ...stored, markers };
      try {
        await commitPreferences(next);
      } catch {
        // The mapping commit already succeeded. An auxiliary index failure
        // must never be mislabeled as a failed save of originals.
        result = { ...response, warning: "originals_index_unavailable" };
      }
      break;
    }
    case "restore":
      result = host.restore(request.text);
      break;
    case "choice-clear":
      await host.clearChoice({
        entityType: request.entityType,
        value: request.value,
      });
      result = {
        ...host.status(routing),
        policyVersion: await policyVersion(stored),
      };
      break;
    default:
      throw coded("obsolete_request");
  }
  const needsRoutingWrite = !sameRouting(incomingRouting, routing);
  const migrated = message.legacySettings !== undefined;
  if (!needsRoutingWrite && !migrated) return { result };
  return {
    result,
    storage: { routing, ...(migrated ? { migrated: true } : {}) },
  };
}

// Serialize ownership of Core's single prepared-change slot and policy commits.
let queue: Promise<unknown> = Promise.resolve();

/** Each tab's latest draft check to arrive. */
const latestScans = new Map<number, OffscreenRequest>();

/**
 * Whether a newer check for the same tab arrived while this one waited or
 * ran. The badge only shows the newest answer, so an older check needn't
 * start or finish.
 *
 * @param message The forwarded request.
 * @returns True if a newer check replaces it.
 */
function superseded(message: OffscreenRequest): boolean {
  const { request } = message;
  if (request.type !== "scan" || request.tabId === undefined) return false;
  const latest = latestScans.get(request.tabId);
  // Compared by seq too, in case the two arrived out of order
  return (
    latest !== undefined &&
    latest !== message &&
    latest.request.type === "scan" &&
    latest.request.seq > request.seq
  );
}

/**
 * Note a draft check as its tab's latest, until it's answered.
 *
 * @param message The forwarded request.
 * @returns Forgets it once it's no longer the latest.
 */
function noteScan(message: OffscreenRequest): () => void {
  const { request } = message;
  if (request.type !== "scan" || request.tabId === undefined) return () => {};
  const { tabId } = request;
  latestScans.set(tabId, message);
  return () => {
    if (latestScans.get(tabId) === message) latestScans.delete(tabId);
  };
}

// Content script messages reach every extension page; answer forwarded ones only
chrome.runtime.onMessage.addListener(
  (message: OffscreenRequest | Request | PanelNotice, _sender, respond) => {
    if (!("target" in message) || message.target !== "offscreen") return false;
    const answered = noteScan(message);
    // Stop the check that's running if this one replaces it, never a commit
    // or another tab's check
    if (activeScan && superseded(activeScan.message))
      activeScan.controller.abort();
    const { request } = message;
    // Which tab's draft it's about
    const tab =
      "tabId" in request && typeof request.tabId === "number"
        ? request.tabId
        : undefined;
    const pending = queue
      .then(() => {
        if (tab !== undefined) idleTabs.stop(tab);
        if (superseded(message)) return { error: "scan_superseded" };
        if (request.type === "forget-draft") {
          forgetDraft(tab);
          return { cleared: true };
        }
        maskedEdits.tab = tab;
        if (request.type === "scan")
          activeScan = { message, controller: new AbortController() };
        return handle(message);
      })
      .finally(() => {
        activeScan = undefined;
        draftScan.clear();
        answered();
        if (tab !== undefined && request.type !== "forget-draft")
          idleTabs.start(tab);
      });
    queue = pending.catch(() => {});
    pending.then(respond, (error) => {
      const response = toError(error);
      // The code only: an error's message can quote prompt text. A check
      // replaced by a newer one didn't fail.
      if (response.error !== "scan_superseded")
        console.warn(
          `datafog ${message.request.type} failed: ${response.error}`,
        );
      respond(response);
    });
    return true;
  },
);
