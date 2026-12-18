/**
 * Shared test harness for the vault host and PDF vault coordinator, with
 * Core's real Workspace in place of the adapter's and a stand-in for FogVault.
 */

import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { Workspace, type PreparedWorkspaceChange } from "@datafog/wasm";
import { afterEach, beforeAll, beforeEach, vi } from "vitest";

import { ready, scanRules, workspaceFindings } from "./detect";
import { REMEMBER_MS, type DeviceRecord, type Devices } from "./device";
import type { VaultRouting } from "./messages";
import { VaultHost, type Owner, type Vault } from "./vault";

export const TEXT = "Ask jane@example.com or al@example.org today";
export const RECEIPT = {
  generation: 1n,
  request_id: new Uint8Array(16),
  head_digest: new Uint8Array(32),
};

/** A stand-in owner over one real workspace, as the adapter would be. */
export interface FakeOwner extends Owner {
  closed: boolean;
  discards: number;
  failNextSave: unknown;
}

/** Device keys in memory, as DeviceKeys keeps them in IndexedDB. */
export class FakeDevices implements Devices {
  records: DeviceRecord[] = [];
  pausedNow = false;
  private next = 0;
  async load(): Promise<void> {}
  providers(): never[] {
    return [];
  }
  active(at: number): DeviceRecord | null {
    return this.pausedNow ? null : this.current(at);
  }
  rememberedUntil(at: number): number | null {
    const record = this.current(at);
    return record ? record.rememberedAt + REMEMBER_MS : null;
  }
  async prune(at: number): Promise<void> {
    if (this.records.some((record) => record.key) && !this.current(at))
      await this.forget();
  }
  async create(at: number) {
    const keyId = btoa(String.fromCharCode(++this.next));
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    this.records.push({ keyId, key, rememberedAt: at });
    return {
      providerId: new Uint8Array(16),
      keyId: Uint8Array.from(atob(keyId), (char) => char.charCodeAt(0)),
      deviceBound: true as const,
      nonexportable: true as const,
    };
  }
  async forget(): Promise<void> {
    this.records = this.records.map((record) => ({ ...record, key: null }));
  }
  paused(): boolean {
    return this.pausedNow;
  }
  async setPaused(paused: boolean): Promise<void> {
    this.pausedNow = paused;
  }
  async clear(): Promise<void> {
    this.records = [];
    this.pausedNow = false;
  }
  private current(at: number): DeviceRecord | null {
    return (
      this.records.find(
        (record) => record.key && at - record.rememberedAt < REMEMBER_MS,
      ) ?? null
    );
  }
}

/** Mutable shared state reset before each vault test. */
export class VaultTestEnv {
  workspace!: Workspace;
  owner!: FakeOwner;
  vault!: Vault;
  notify!: ReturnType<typeof vi.fn<() => void>>;
  locked!: ReturnType<typeof vi.fn<() => void>>;
  storePresent = false;
  deleteStore!: ReturnType<typeof vi.fn<(name: string) => Promise<void>>>;
  host!: VaultHost;
  devices!: FakeDevices;
  now = 1_000_000;
  /** Holds finding values back until resolved, as a slow model would. */
  scanning: Promise<void> = Promise.resolve();
  /** Device identities the stand-in vault holds, base64, and its profile. */
  slots: string[] = [];
  profile: "password" | "password-or-device" = "password-or-device";
}

/**
 * A device identity's base64 key ID.
 *
 * @param identity The identity.
 * @returns Its key ID.
 */
function keyIdOf(identity: { keyId: Uint8Array }): string {
  return btoa(String.fromCharCode(...identity.keyId));
}

/**
 * Make an owner for the shared workspace, saving each approved plan.
 *
 * @param env Shared test state.
 * @returns The owner.
 */
function makeOwner(env: VaultTestEnv): FakeOwner {
  let pending: PreparedWorkspaceChange | null = null;
  /**
   * Hand out a change as the adapter does, one at a time.
   *
   * @param change Core's prepared change.
   * @returns The adapter's plan for it.
   */
  const wrap = (change: PreparedWorkspaceChange) => {
    pending = change;
    return {
      preview: () => change.preview(),
      previews: () => change.previews(),
      heads: () => change.heads(),
      snapshotFormat: () => change.snapshotFormat(),
      policyPreview: () => change.policyPreview(),
      sendIntents: () => change.sendIntents(),
      discard: () => {
        made.discards++;
        change.discard();
      },
    };
  };
  const made: FakeOwner = {
    closed: false,
    discards: 0,
    failNextSave: null,
    prepareBatch: (inputs, operationId) =>
      wrap(env.workspace.prepareBatch(inputs, operationId)),
    prepare: (text, findings, operationId) =>
      wrap(env.workspace.prepare(text, findings, operationId)),
    prepareForget: (codes, operationId) =>
      wrap(env.workspace.prepareForget(codes, operationId)),
    prepareReview: (inputs, operationId) =>
      wrap(env.workspace.prepareReview(inputs, operationId)),
    preparePolicyChanges: (edits, operationId) =>
      wrap(env.workspace.preparePolicyChanges(edits, operationId)),
    review: (input) => env.workspace.review(input),
    policy: () => env.workspace.policy(),
    commit: async () => {
      if (made.failNextSave) {
        made.closed = true;
        throw made.failNextSave;
      }
      const change = pending!;
      const previews = change.previews();
      const { expectedHead, candidateHead } = change.heads();
      env.workspace.activateSaved(change, expectedHead, candidateHead);
      return {
        previews,
        head: candidateHead,
        recordRevision: 1n,
        receipt: RECEIPT,
      };
    },
    lock: async () => {
      made.closed = true;
      return { locked: true };
    },
    restoreReport: (text) => env.workspace.restoreReport(text),
  };
  return made;
}

/**
 * Create the vault with a password, as the side panel would.
 *
 * @param env Shared test state.
 * @returns The new routing.
 */
export async function createVault(env: VaultTestEnv): Promise<VaultRouting> {
  return (await env.host.create("correct horse", null, false)).routing;
}

/**
 * Hold value scans back until the returned function is called.
 *
 * @param env Shared test state.
 * @returns Releases them.
 */
export function holdScans(env: VaultTestEnv): () => void {
  const held: { release?: () => void } = {};
  env.scanning = new Promise((resolve) => {
    held.release = resolve;
  });
  return () => held.release?.();
}

/**
 * Register shared Vitest lifecycle hooks for vault tests and return the
 * mutable state object reset before each test.
 *
 * @returns Shared test state.
 */
export function setupVaultTest(): VaultTestEnv {
  const env = new VaultTestEnv();

  beforeAll(async () => {
    const wasm = readFileSync(
      "node_modules/@datafog/wasm/dist/datafog_wasm_bg.wasm",
    );
    globalThis.fetch = async () =>
      new Response(wasm, { headers: { "Content-Type": "application/wasm" } });
    await ready();
  });

  beforeEach(() => {
    env.devices = new FakeDevices();
    env.now = 1_000_000;
    env.slots = [];
    env.profile = "password-or-device";
    env.storePresent = false;
    env.vault = {
      create: vi.fn(async (_name, _password, options) => {
        env.storePresent = true;
        env.slots = (options?.devices ?? []).map(keyIdOf);
        return { created: true as const, receipt: RECEIPT };
      }),
      describeAccess: vi.fn(async () => ({
        profile: env.profile,
        recovery: false,
        rootEpoch: 0n,
        devices: env.slots.map((keyId) => ({
          slotId: new Uint8Array(16).fill(keyId.charCodeAt(0)),
          identity: {
            providerId: new Uint8Array(16),
            keyId: Uint8Array.from(atob(keyId), (char) => char.charCodeAt(0)),
            deviceBound: true as const,
            nonexportable: true as const,
          },
        })),
      })),
      unlockDevice: vi.fn(async () => ({
        unlocked: true as const,
        receipt: RECEIPT,
      })),
      open: vi.fn(async () => ({ opened: true as const })),
      lock: vi.fn(async () => ({ locked: true as const })),
      close: vi.fn(async () => ({ closed: true as const })),
      reconcileLatest: vi.fn(async () => ({
        reconciled: true as const,
        receipt: RECEIPT,
      })),
    };
    env.scanning = Promise.resolve();
    env.notify = vi.fn<() => void>();
    env.locked = vi.fn<() => void>();
    env.deleteStore = vi.fn(async () => {
      env.storePresent = false;
    });
    env.host = new VaultHost({
      newVault: () => env.vault,
      devices: env.devices,
      now: () => env.now,
      createOwner: async (_vault, route) => {
        env.workspace = Workspace.create(route.namespace, randomBytes(16));
        env.owner = makeOwner(env);
        return env.owner;
      },
      openOwner: async () => {
        env.owner = makeOwner(env);
        return env.owner;
      },
      findings: async (text, settings) => {
        await env.scanning;
        return workspaceFindings(text, settings, scanRules);
      },
      randomId: () => randomBytes(16),
      storeExists: async () => env.storePresent,
      deleteStore: (name) => env.deleteStore(name),
      notify: () => env.notify(),
      locked: () => env.locked(),
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  return env;
}
