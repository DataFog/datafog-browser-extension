/**
 * The vault host, with Core's real Workspace in place of the adapter's and a
 * stand-in for FogVault, which needs a browser Worker and IndexedDB.
 */

import { randomBytes } from "node:crypto";
import { expect, test, vi } from "vitest";

import { scanRules, workspaceFindings } from "./detect";
import { REMEMBER_MS } from "./device";
import { DEFAULT_SETTINGS } from "./settings";
import { IDLE_LOCK_MS, VaultHost } from "./vault";
import {
  TEXT,
  createVault,
  holdScans,
  setupVaultTest,
} from "./vault-test-helpers";

const env = setupVaultTest();

test("creates an unlocked vault without a recovery key", async () => {
  const created = await env.host.create("correct horse", null, false);

  expect(vi.mocked(env.vault.create)).toHaveBeenCalledWith(
    "datafog",
    "correct horse",
    expect.objectContaining({
      recovery: false,
      profile: "password-or-device",
    }),
  );
  expect(created.status.state).toBe("unlocked");
  expect(atob(created.routing.namespace)).toHaveLength(16);
});

test("won't create a second vault", async () => {
  const routing = await createVault(env);

  await expect(
    env.host.create("another", routing, false),
  ).rejects.toMatchObject({
    code: "vault_exists",
  });
});

test("prepares a review of each value and its marker", async () => {
  const routing = await createVault(env);

  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  const { review } = env.host.status(routing);
  expect(review?.map((item) => item.original)).toEqual([
    "jane@example.com",
    "al@example.org",
  ]);
  for (const item of review ?? []) {
    expect(item.marker).toMatch(/^\[\[EMAIL_[0-9A-Z]{6}\]\]$/);
  }
  expect(env.notify).toHaveBeenCalled();
});

test("saves an approved review and says how to edit the chat box", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  const markers = env.host.status(routing).review!.map((item) => item.marker);

  const saved = await env.host.approve(DEFAULT_SETTINGS);

  expect(saved.tabId).toBe(7);
  expect(saved.text).toBe(TEXT);
  expect(saved.response.text).toBe(`Ask ${markers[0]} or ${markers[1]} today`);
  expect(saved.response.edits).toEqual([
    { start: 4, end: 20, replacement: markers[0] },
    { start: 24, end: 38, replacement: markers[1] },
  ]);
  expect(env.host.status(routing).review).toBeNull();
});

test("gives a value the same marker the next time", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  const first = env.host.status(routing).review![0].marker;
  await env.host.approve(DEFAULT_SETTINGS);

  await env.host.pseudonymize("Write to jane@example.com", 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing).review).toEqual([
    {
      entityType: "EMAIL",
      original: "jane@example.com",
      marker: first,
      start: 9,
      end: 25,
    },
  ]);
});

test("remembers a value as not sensitive, and leaves it out of reviews", async () => {
  const routing = await createVault(env);

  await env.host.allowValue("EMAIL", "jane@example.com");
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing)).toMatchObject({
    review: [{ entityType: "EMAIL", original: "al@example.org" }],
    notSensitive: [{ entityType: "EMAIL", value: "jane@example.com" }],
  });
  await env.host.pseudonymize("Write to JANE@example.com", 7, DEFAULT_SETTINGS);
  expect(env.host.status(routing)).toMatchObject({
    review: null,
    reviewError: "nothing_found",
  });
});

test("replaces a value again once its choice is removed", async () => {
  const routing = await createVault(env);
  await env.host.allowValue("EMAIL", "jane@example.com");
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  await env.host.clearChoice({
    entityType: "EMAIL",
    value: "jane@example.com",
  });

  expect(env.host.status(routing).notSensitive).toEqual([]);
  expect(env.host.status(routing).review?.map((item) => item.original)).toEqual(
    ["jane@example.com", "al@example.org"],
  );
});

test("locks when a choice can't be saved, as for a review", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  env.owner.failNextSave = Object.assign(new Error(), {
    code: "vault.storage_failed",
    detail: "storage_failed",
  });

  await expect(
    env.host.allowValue("EMAIL", "jane@example.com"),
  ).rejects.toMatchObject({
    code: "vault.storage_failed",
  });
  expect(env.host.status(routing)).toMatchObject({
    state: "locked",
    review: null,
    waiting: false,
    notSensitive: [],
  });
});

test("says when there's nothing to pseudonymize", async () => {
  const routing = await createVault(env);

  await env.host.pseudonymize("nothing to see here", 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing)).toMatchObject({
    review: null,
    reviewError: "nothing_found",
  });
});

test("automatic access prepares a waiting review without a password", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.lock(routing);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  expect(env.host.status(routing)).toMatchObject({
    state: "locked",
    waiting: true,
  });
  await env.host.automaticAccess(routing);
  expect(env.host.status(routing)).toMatchObject({
    state: "unlocked",
    waiting: false,
  });
  expect(env.host.status(routing).review).toHaveLength(2);
});

test("discards the plan when the review is replaced or locked", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  expect(env.owner.discards).toBe(1);

  await env.host.lock(routing);
  expect(env.owner.discards).toBe(2);
  expect(env.host.status(routing).review).toBeNull();
});

test("drops a review when what's checked for changes before approval", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  const changed = { ...DEFAULT_SETTINGS, allowlist: ["jane@example.com"] };
  await expect(env.host.approve(changed)).rejects.toMatchObject({
    code: "settings_changed",
  });
  expect(env.owner.discards).toBe(1);
  expect(env.host.status(routing)).toMatchObject({
    review: null,
    reviewError: "settings_changed",
  });
});

test("drops a review superseded while its values are found", async () => {
  const routing = await createVault(env);
  const release = holdScans(env);
  const pending = env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  env.scanning = Promise.resolve();
  await env.host.pseudonymize("nothing to see here", 7, DEFAULT_SETTINGS);
  release();
  await pending;
  expect(env.host.status(routing).review).toBeNull();
  expect(env.host.status(routing).waiting).toBe(false);
});

test("keeps Pseudonymize waiting if the vault locks meanwhile", async () => {
  const routing = await createVault(env);
  const release = holdScans(env);
  const pending = env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  await env.host.lock(routing);
  release();
  await pending;
  expect(env.host.status(routing)).toMatchObject({
    state: "locked",
    waiting: true,
    review: null,
  });
});

test("locks after 15 minutes without use", async () => {
  vi.useFakeTimers();
  const routing = await createVault(env);

  await vi.advanceTimersByTimeAsync(IDLE_LOCK_MS - 1);
  expect(env.host.status(routing).state).toBe("unlocked");

  await vi.advanceTimersByTimeAsync(1);
  expect(env.host.status(routing).state).toBe("locked");
  expect(env.owner.closed).toBe(true);
  expect(env.notify).toHaveBeenCalled();
  expect(env.locked).toHaveBeenCalledOnce();
});

test("stays unlocked without use while the device is remembered", async () => {
  vi.useFakeTimers();
  const routing = (await env.host.create("correct horse", null, true)).routing;

  await vi.advanceTimersByTimeAsync(IDLE_LOCK_MS * 4);
  expect(env.host.status(routing).state).toBe("unlocked");

  // Locks once the 30 days are up
  env.now += REMEMBER_MS;
  await vi.advanceTimersByTimeAsync(REMEMBER_MS);
  expect(env.host.status(routing).state).toBe("locked");
});

test("locks after a lost save, and settles it with automatic access", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  const requestId = new Uint8Array([9]);
  env.owner.failNextSave = Object.assign(new Error(), {
    code: "OutcomeUnknown",
    requestId,
  });

  await expect(env.host.approve(DEFAULT_SETTINGS)).rejects.toMatchObject({
    code: "OutcomeUnknown",
  });
  expect(env.host.status(routing)).toMatchObject({
    state: "locked",
    reviewError: "OutcomeUnknown",
  });
  expect(vi.mocked(env.vault.lock)).toHaveBeenCalled();

  await env.host.automaticAccess(routing);
  expect(vi.mocked(env.vault.reconcileLatest)).toHaveBeenCalledWith(requestId);
});

test("deletes the vault without its password", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  const status = await env.host.deleteVault(routing);

  expect(vi.mocked(env.vault.close)).toHaveBeenCalled();
  expect(env.deleteStore).toHaveBeenCalledWith("datafog");
  expect(status).toMatchObject({ state: "none", review: null });
  expect(env.owner.closed).toBe(true);
});

test("deletes a vault that was never unlocked", async () => {
  const routing = { recordId: "AA==", namespace: "AA==" };
  expect((await env.host.deleteVault(routing)).state).toBe("none");
  expect(env.deleteStore).toHaveBeenCalledWith("datafog");
});

test("restores the markers it issued", async () => {
  const routing = await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  const { response } = await env.host.approve(DEFAULT_SETTINGS);

  const restored = env.host.restore(`Sure: ${response.text}`);

  const [first, second] = response.edits.map((edit) => edit.replacement);
  expect(restored).toEqual({
    text: `Sure: ${TEXT}`,
    restored: 2,
    unrestored: 0,
    values: [
      { marker: first, original: "jane@example.com" },
      { marker: second, original: "al@example.org" },
    ],
  });
  expect(env.host.status(routing).state).toBe("unlocked");
});

test("leaves markers it can't restore as they are", async () => {
  await createVault(env);
  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);
  const { response } = await env.host.approve(DEFAULT_SETTINGS);
  const [first] = response.edits;

  const restored = env.host.restore(
    `${first.replacement} and [[EMAIL_ZZZZZZ]] and ${first.replacement}`,
  );

  expect(restored).toEqual({
    text: "jane@example.com and [[EMAIL_ZZZZZZ]] and jane@example.com",
    restored: 2,
    unrestored: 1,
    values: [{ marker: first.replacement, original: "jane@example.com" }],
  });
});

test("won't restore while locked", async () => {
  const routing = await createVault(env);
  await env.host.lock(routing);

  expect(() => env.host.restore("[[EMAIL_7KQ4ZM]]")).toThrow(
    expect.objectContaining({ code: "vault_locked" }),
  );
});

test("creates every vault ready for a device, forgetting it unless asked", async () => {
  const routing = await createVault(env);

  expect(env.slots).toHaveLength(1);
  expect(env.host.status(routing).rememberedUntil).toBeNull();
  await env.host.lock(routing);
  await env.host.unlockWithDevice(routing);
  expect(env.host.status(routing).state).toBe("locked");
});

test("unlocks with a remembered device on use, for 30 days", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  expect(env.host.status(routing).rememberedUntil).toBe(env.now + REMEMBER_MS);
  await env.host.lock(routing);

  await env.host.unlockWithDevice(routing);
  expect(vi.mocked(env.vault.unlockDevice)).toHaveBeenCalledWith(
    new Uint8Array(16).fill(env.slots[0].charCodeAt(0)),
  );
  expect(env.host.status(routing).state).toBe("unlocked");
  expect(env.notify).toHaveBeenCalled();

  await env.host.lock(routing);
  env.now += REMEMBER_MS;
  await env.host.unlockWithDevice(routing);
  expect(env.host.status(routing)).toMatchObject({
    state: "locked",
    rememberedUntil: null,
  });
  expect(env.devices.records.every((record) => record.key === null)).toBe(true);
});

test("automatic access preserves a failing existing key and never creates a replacement", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.lock(routing);
  const keys = env.devices.records.map((record) => record.key);
  vi.mocked(env.vault.unlockDevice).mockRejectedValueOnce(
    Object.assign(new Error(), { code: "ProviderFailure" }),
  );
  await expect(env.host.automaticAccess(routing)).rejects.toMatchObject({
    code: "vault_access_failed",
  });
  expect(env.devices.records.map((record) => record.key)).toEqual(keys);
  expect(env.vault.create).toHaveBeenCalledTimes(1);
  expect(env.host.status(routing).state).toBe("locked");
  await env.host.automaticAccess(routing);
  expect(env.host.status(routing).state).toBe("unlocked");
});

test("automatic access reconciles an uncertain replacement before another edit", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.automaticAccess(routing);
  const requestId = new Uint8Array([8]);
  env.owner.failNextSave = Object.assign(new Error(), {
    code: "OutcomeUnknown",
    requestId,
  });
  await expect(
    env.host.replace(TEXT, 7, DEFAULT_SETTINGS),
  ).rejects.toMatchObject({
    code: "OutcomeUnknown",
  });
  await env.host.automaticAccess(routing);
  expect(env.vault.reconcileLatest).toHaveBeenCalledWith(requestId);
  const result = await env.host.replace(TEXT, 7, DEFAULT_SETTINGS);
  expect(result.saved).toBe(true);
  expect(env.host.restore(result.text).text).toBe(TEXT);
});

test("failed database deletion retains keys and supports cleanup retry", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  const keys = env.devices.records.map((record) => record.key);
  env.deleteStore.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "delete_failed" }),
  );
  await expect(env.host.deleteVault(routing)).rejects.toMatchObject({
    code: "delete_failed",
  });
  expect(env.devices.records.map((record) => record.key)).toEqual(keys);
  expect((await env.host.deleteVault(routing)).state).toBe("none");
  expect(env.devices.records).toEqual([]);
});

test("automatic access does not idle-lock or require a second approval for replacement", async () => {
  vi.useFakeTimers();
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.automaticAccess(routing);
  await vi.advanceTimersByTimeAsync(IDLE_LOCK_MS * 2);
  expect(env.host.status(routing).state).toBe("unlocked");
  const result = await env.host.replace(TEXT, 7, DEFAULT_SETTINGS);
  expect(result.saved).toBe(true);
  expect(env.host.restore(result.text).text).toBe(TEXT);
});

test("partial key cleanup retains its deletion stage and retries without deleting twice", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  vi.spyOn(env.devices, "clear").mockRejectedValueOnce(
    Object.assign(new Error(), { code: "device_storage" }),
  );
  await expect(env.host.deleteVault(routing)).rejects.toMatchObject({
    code: "device_storage",
  });
  expect(env.host.status(routing).deletion).toBe("partial-failure");
  expect((await env.host.deleteVault(routing)).deletion).toBe("complete");
  expect(env.deleteStore).toHaveBeenCalledTimes(1);
  expect(env.devices.records).toEqual([]);
});

test("Replace commits exactly the reserved preview markers without reallocating", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.automaticAccess(routing);
  const preview = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy-a",
  );
  expect(preview.findings).toHaveLength(2);
  const saved = await env.host.replace(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    preview.previewId,
    "policy-a",
  );
  for (const item of preview.findings)
    expect(saved.text).toContain(item.marker);
  expect(env.host.restore(saved.text).text).toBe(TEXT);
});

test("another tab invalidates a reservation instead of silently applying different markers", async () => {
  await env.host.create("correct horse", null, true);
  const first = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy-a",
  );
  await env.host.preview(
    "other@example.com",
    DEFAULT_SETTINGS,
    8,
    1,
    "policy-a",
  );
  await expect(
    env.host.replace(TEXT, 7, DEFAULT_SETTINGS, first.previewId, "policy-a"),
  ).rejects.toMatchObject({ code: "preview_expired" });
  expect(env.host.restore(first.findings[0].marker).restored).toBe(0);
  const refreshed = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    2,
    "policy-a",
  );
  const saved = await env.host.replace(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    refreshed.previewId,
    "policy-a",
  );
  expect(saved.text).toContain(refreshed.findings[0].marker);
});

test("changed policy or draft cannot consume an old preview reservation", async () => {
  await env.host.create("correct horse", null, true);
  const preview = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy-a",
  );
  await expect(
    env.host.replace(TEXT, 7, DEFAULT_SETTINGS, preview.previewId, "policy-b"),
  ).rejects.toMatchObject({ code: "preview_expired" });
  await expect(
    env.host.replace(
      TEXT + " edited",
      7,
      DEFAULT_SETTINGS,
      preview.previewId,
      "policy-a",
    ),
  ).rejects.toMatchObject({ code: "preview_expired" });
  expect(env.host.restore(preview.findings[0].marker).restored).toBe(0);
});

test("selection keeps only one repeated occurrence and commits refreshed exact tokens", async () => {
  await env.host.create("correct horse", null, true);
  const text = "🙂 jane@example.com and jane@example.com";
  const first = await env.host.preview(text, DEFAULT_SETTINGS, 7, 1, "policy");
  const place = {
    start: first.findings[0].start!,
    end: first.findings[0].end!,
  };
  const selected = await env.host.select(
    text,
    DEFAULT_SETTINGS,
    7,
    first.previewId!,
    "policy",
    [place],
  );
  expect(selected.previewId).not.toBe(first.previewId);
  expect(selected.findings[0]).toMatchObject({ kept: true, marker: "" });
  expect(selected.findings[1].marker).toMatch(/^\[\[EMAIL_/);
  await expect(
    env.host.replace(text, 7, DEFAULT_SETTINGS, first.previewId, "policy"),
  ).rejects.toMatchObject({ code: "preview_expired" });
  const saved = await env.host.replace(
    text,
    7,
    DEFAULT_SETTINGS,
    selected.previewId,
    "policy",
  );
  expect(saved.text).toBe(
    "🙂 jane@example.com and " + selected.findings[1].marker,
  );
  expect(saved.edits).toHaveLength(1);
  expect(env.host.restore(saved.text).text).toBe(text);
});

test("all-kept reservations cannot save and can select again after a rescan", async () => {
  await env.host.create("correct horse", null, true);
  const first = await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  const keep = first.findings.map((item) => ({
    start: item.start!,
    end: item.end!,
  }));
  const none = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    first.previewId!,
    "policy",
    keep,
  );
  await expect(
    env.host.replace(TEXT, 7, DEFAULT_SETTINGS, none.previewId, "policy"),
  ).rejects.toMatchObject({ code: "nothing_found" });
  const rescanned = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    2,
    "policy",
    keep,
  );
  expect(rescanned.findings.every((item) => item.kept)).toBe(true);
  const one = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    rescanned.previewId!,
    "policy",
    [keep[1]],
  );
  const saved = await env.host.replace(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    one.previewId,
    "policy",
  );
  expect(saved.edits).toHaveLength(1);
  expect(saved.text).toContain(one.findings[0].marker);
});

test("selection rejects stale draft policy tab and malformed occurrences before discarding valid plan", async () => {
  await env.host.create("correct horse", null, true);
  const first = await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  for (const [text, tab, policy] of [
    [TEXT + "x", 7, "policy"],
    [TEXT, 8, "policy"],
    [TEXT, 7, "new"],
  ] as const)
    await expect(
      env.host.select(
        text,
        DEFAULT_SETTINGS,
        tab,
        first.previewId!,
        policy,
        [],
      ),
    ).rejects.toMatchObject({ code: "preview_expired" });
  await expect(
    env.host.select(TEXT, DEFAULT_SETTINGS, 7, first.previewId!, "policy", [
      { start: 0, end: 1 },
    ]),
  ).rejects.toMatchObject({ code: "selection_invalid" });
  const selected = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    first.previewId!,
    "policy",
    [],
  );
  await env.host.preview(TEXT, DEFAULT_SETTINGS, 8, 2, "policy");
  await expect(
    env.host.select(
      TEXT,
      DEFAULT_SETTINGS,
      7,
      selected.previewId,
      "policy",
      [],
    ),
  ).rejects.toMatchObject({ code: "preview_expired" });
});

test("forget retires only the confirmed marker and rejects malformed markers", async () => {
  await env.host.create("correct horse", null, true);
  const saved = await env.host.replace(TEXT, 7, DEFAULT_SETTINGS);
  const markers = saved.text.match(/\[\[[A-Z0-9_]+\]\]/g)!;
  await expect(env.host.forget("prefix" + markers[0])).rejects.toMatchObject({
    code: "invalid_marker",
  });
  await env.host.forget(markers[0]);
  expect(env.host.restore(markers[0]).restored).toBe(0);
  expect(env.host.restore(markers[1]).restored).toBe(1);
});

test("a forgotten marker left in the draft doesn't stop other values from being masked", async () => {
  await env.host.create("correct horse", null, true);
  const saved = await env.host.replace(TEXT, 7, DEFAULT_SETTINGS);
  const [gone, kept] = saved.text.match(/\[\[[A-Z0-9_]+\]\]/g)!;
  await env.host.forget(gone);
  const draft = `é ${gone} and ${kept}, [[MADE_UP]], then bob@example.net`;
  const preview = await env.host.preview(
    draft,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  expect(preview.findings.map((item) => item.original)).toEqual([
    "bob@example.net",
  ]);
  expect(env.host.unresolvedIn(draft)).toEqual([]);
  const at = draft.indexOf("bob@example.net");
  const redacted = await env.host.select(
    draft,
    DEFAULT_SETTINGS,
    7,
    preview.previewId!,
    "policy",
    [],
    [{ start: at, end: at + "bob@example.net".length }],
  );
  const chosen = await env.host.select(
    draft,
    DEFAULT_SETTINGS,
    7,
    redacted.previewId,
    "policy",
    [],
  );
  const applied = await env.host.apply(
    draft,
    7,
    DEFAULT_SETTINGS,
    chosen.previewId,
    "policy",
  );
  expect(applied.text).toBe(
    draft.replace("bob@example.net", chosen.findings[0].marker),
  );
  expect(env.host.restore(chosen.findings[0].marker).text).toBe(
    "bob@example.net",
  );
});

test("a direct replace keeps an unknown marker exactly as typed", async () => {
  await env.host.create("correct horse", null, true);
  const saved = await env.host.replace(
    "[[EMAIL_ABCDEF]] jane@example.com",
    7,
    DEFAULT_SETTINGS,
  );
  expect(saved.text).toMatch(
    /^\[\[EMAIL_ABCDEF\]\] \[\[EMAIL_[A-Z0-9]{6}\]\]$/,
  );
});

test("uncertain forget reconciles before access and never reports an unconfirmed retirement", async () => {
  const { routing } = await env.host.create("correct horse", null, true);
  await env.host.automaticAccess(routing);
  const saved = await env.host.replace(TEXT, 7, DEFAULT_SETTINGS);
  const marker = saved.text.match(/\[\[[A-Z0-9_]+\]\]/g)![0];
  env.owner.failNextSave = Object.assign(new Error(), {
    code: "OutcomeUnknown",
    requestId: new Uint8Array([4]),
  });
  await expect(env.host.forget(marker)).rejects.toMatchObject({
    code: "OutcomeUnknown",
  });
  expect(env.host.status(routing).commit).toBe("uncertain");
  await env.host.automaticAccess(routing);
  expect(env.vault.reconcileLatest).toHaveBeenCalledWith(new Uint8Array([4]));
  expect(env.host.restore(marker).restored).toBe(1);
  await env.host.forget(marker);
  expect(env.host.restore(marker).restored).toBe(0);
});

test("mixed apply preserves repeated occurrences and UTF16 offsets while storing only Replace", async () => {
  await env.host.create("correct horse", null, true);
  const text = "🙂 jane@example.com then jane@example.com and al@example.org";
  const initial = await env.host.preview(
    text,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  const place = (index: number) => ({
    start: initial.findings[index].start!,
    end: initial.findings[index].end!,
  });
  const selected = await env.host.select(
    text,
    DEFAULT_SETTINGS,
    7,
    initial.previewId!,
    "policy",
    [place(2)],
    [place(0)],
  );
  expect(selected.findings.map((item) => item.action)).toEqual([
    "redact",
    "replace",
    "keep",
  ]);
  const result = await env.host.apply(
    text,
    7,
    DEFAULT_SETTINGS,
    selected.previewId,
    "policy",
  );
  expect(result).toMatchObject({
    applied: true,
    saved: true,
    replaced: 1,
    redacted: 1,
  });
  expect(result.text).toBe(
    `🙂 ${selected.findings[0].marker} then ${selected.findings[1].marker} and al@example.org`,
  );
  expect(result.edits.map((edit) => edit.start)).toEqual([3, 25]);
  expect(env.host.restore(result.text).text).toBe(
    `🙂 ${selected.findings[0].marker} then jane@example.com and al@example.org`,
  );
  expect(env.host.restore(selected.findings[1].marker).restored).toBe(1);
});

test("all-redact applies authoritative detector labels without a commit", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  const places = initial.findings.map((item) => ({
    start: item.start!,
    end: item.end!,
  }));
  const selected = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    initial.previewId!,
    "policy",
    [],
    places,
  );
  const commit = vi.spyOn(env.owner, "commit");
  const result = await env.host.apply(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    selected.previewId,
    "policy",
  );
  expect(result).toMatchObject({
    applied: true,
    saved: false,
    replaced: 0,
    redacted: 2,
  });
  expect(result.text).not.toContain("@");
  expect(commit).not.toHaveBeenCalled();
  await expect(
    env.host.apply(TEXT, 7, DEFAULT_SETTINGS, selected.previewId, "policy"),
  ).rejects.toMatchObject({ code: "preview_expired" });
});

test("mixed selection rejects overlapping modes, duplicate and malformed ranges without consuming the plan", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  const place = {
    start: initial.findings[0].start!,
    end: initial.findings[0].end!,
  };
  for (const [keep, redact] of [
    [[place], [place]],
    [[], [place, place]],
    [[], [{ start: place.start + 1, end: place.end }]],
  ]) {
    await expect(
      env.host.select(
        TEXT,
        DEFAULT_SETTINGS,
        7,
        initial.previewId!,
        "policy",
        keep,
        redact,
      ),
    ).rejects.toMatchObject({ code: "selection_invalid" });
  }
  const selected = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    initial.previewId!,
    "policy",
    [],
    [place],
  );
  for (const [text, tab, policy] of [
    [TEXT + " edit", 7, "policy"],
    [TEXT, 8, "policy"],
    [TEXT, 7, "changed"],
  ] as const) {
    await expect(
      env.host.apply(text, tab, DEFAULT_SETTINGS, selected.previewId, policy),
    ).rejects.toMatchObject({ code: "preview_expired" });
  }
  const result = await env.host.apply(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    selected.previewId,
    "policy",
  );
  expect(result.replaced).toBe(1);
});

test("a mixed save failure returns no editor patch and commits no originals", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  const selected = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    initial.previewId!,
    "policy",
    [],
    [{ start: initial.findings[0].start!, end: initial.findings[0].end! }],
  );
  env.owner.failNextSave = new Error("write failed");
  await expect(
    env.host.apply(TEXT, 7, DEFAULT_SETTINGS, selected.previewId, "policy"),
  ).rejects.toThrow();
  expect(env.workspace.counts().transformedSpans).toBe(0);
});

test("mixed selection supplies Core only the Replace findings and refuses stale cross-tab apply", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  const prepare = vi.spyOn(env.owner, "prepare");
  const selected = await env.host.select(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    initial.previewId!,
    "policy",
    [],
    [{ start: initial.findings[0].start!, end: initial.findings[0].end! }],
  );
  expect(prepare).toHaveBeenLastCalledWith(
    TEXT,
    [expect.objectContaining({ matchedText: "al@example.org" })],
    expect.any(Uint8Array),
  );
  expect(prepare.mock.calls.at(-1)![1]).toHaveLength(1);
  await env.host.preview(TEXT, DEFAULT_SETTINGS, 8, 1, "policy");
  await expect(
    env.host.apply(TEXT, 7, DEFAULT_SETTINGS, selected.previewId, "policy"),
  ).rejects.toMatchObject({ code: "preview_expired" });
  expect(env.workspace.counts().transformedSpans).toBe(0);
});

test("Redact can label a trusted recalled original without a fresh detector match", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    7,
    1,
    "policy",
  );
  await env.host.replace(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    initial.previewId,
    "policy",
  );
  const noDetectors = { ...DEFAULT_SETTINGS, entities: [] };
  const recalled = await env.host.preview(
    TEXT,
    noDetectors,
    7,
    2,
    "policy-next",
  );
  expect(recalled.findings).toHaveLength(2);
  const selected = await env.host.select(
    TEXT,
    noDetectors,
    7,
    recalled.previewId!,
    "policy-next",
    [],
    recalled.findings.map((item) => ({ start: item.start!, end: item.end! })),
  );
  const commit = vi.spyOn(env.owner, "commit");
  const result = await env.host.apply(
    TEXT,
    7,
    noDetectors,
    selected.previewId,
    "policy-next",
  );
  expect(result.text).toBe("Ask [EMAIL] or [EMAIL] today");
  expect(commit).not.toHaveBeenCalled();
});

/**
 * Make the review refuse any set of findings that includes certain values,
 * as Core does for findings it can't review together.
 *
 * @param refused The values it refuses.
 */
function refuseReviewOf(refused: string[]): void {
  const original = env.owner.prepareReview;
  env.owner.prepareReview = (inputs, operationId) => {
    if (
      inputs.some((input) =>
        input.scannerFindings.some((finding) =>
          refused.includes(finding.matchedText),
        ),
      )
    )
      throw Object.assign(new Error("review_conflict"), {
        code: "review.overlapping_findings",
        detail: "review_conflict",
      });
    return original(inputs, operationId);
  };
}

test("sets aside a value the review won't take, and reviews the rest", async () => {
  const routing = await createVault(env);
  refuseReviewOf(["al@example.org"]);

  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing).review?.map((item) => item.original)).toEqual(
    ["jane@example.com"],
  );
  const at = TEXT.indexOf("al@example.org");
  expect(env.host.unresolvedIn(TEXT)).toEqual([
    { start: at, end: at + "al@example.org".length, entityType: "EMAIL" },
  ]);
  expect(env.host.unresolvedIn("other text")).toEqual([]);
});

test("lists every value set aside when the review takes none", async () => {
  const routing = await createVault(env);
  refuseReviewOf(["jane@example.com", "al@example.org"]);

  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing)).toMatchObject({
    review: null,
    reviewError: "nothing_found",
  });
  expect(env.host.unresolvedIn(TEXT).map(({ start }) => start)).toEqual([
    TEXT.indexOf("jane@example.com"),
    TEXT.indexOf("al@example.org"),
  ]);
});

test("still reports a review failure no value causes", async () => {
  const routing = await createVault(env);
  env.owner.prepareReview = () => {
    throw Object.assign(new Error("internal_error"), {
      code: "internal.unexpected",
      detail: "internal_error",
    });
  };

  await env.host.pseudonymize(TEXT, 7, DEFAULT_SETTINGS);

  expect(env.host.status(routing)).toMatchObject({
    review: null,
    reviewError: "internal.unexpected (internal_error)",
  });
  expect(env.host.unresolvedIn(TEXT)).toEqual([]);
});

test("localOriginal reads a marker in one restoreReport call and isOpen tracks workspace state", async () => {
  expect(env.host.isOpen()).toBe(false);
  const { routing } = await env.host.create("correct horse", null, true);
  expect(env.host.isOpen()).toBe(true);
  const saved = await env.host.replace("a@b.co", 1, DEFAULT_SETTINGS);
  const marker = saved.text;

  const restore = vi.spyOn(env.owner, "restoreReport");
  expect(env.host.localOriginal(marker)).toEqual({
    marker,
    original: "a@b.co",
  });
  expect(restore).toHaveBeenCalledTimes(1);

  await env.host.forget(marker);
  restore.mockClear();
  expect(env.host.localOriginal(marker)).toBeUndefined();
  expect(restore).toHaveBeenCalledTimes(1);

  await env.host.lock(routing);
  expect(env.host.isOpen()).toBe(false);
});

test("discards the prepared plan if plan.preview throws in preview or select", async () => {
  await env.host.create("correct horse", null, true);
  let previewDiscard!: ReturnType<typeof vi.spyOn>;
  const originalPrepareReview = env.owner.prepareReview.bind(env.owner);
  vi.spyOn(env.owner, "prepareReview").mockImplementationOnce((...args) => {
    const plan = originalPrepareReview(...args);
    previewDiscard = vi.spyOn(plan, "discard");
    vi.spyOn(plan, "preview").mockImplementationOnce(() => {
      throw Object.assign(new Error("preview_failed"), {
        code: "preview_failed",
      });
    });
    return plan;
  });

  await expect(
    env.host.preview(TEXT, DEFAULT_SETTINGS, 1, 1, "v1"),
  ).rejects.toMatchObject({ code: "preview_failed" });
  expect(previewDiscard).toHaveBeenCalledTimes(1);

  // Core's single plan slot is free, so a follow-up preview succeeds.
  const shown = await env.host.preview(TEXT, DEFAULT_SETTINGS, 1, 2, "v1");
  expect(shown.findings).toHaveLength(2);

  let selectDiscard!: ReturnType<typeof vi.spyOn>;
  const originalPrepare = env.owner.prepare.bind(env.owner);
  vi.spyOn(env.owner, "prepare").mockImplementationOnce((...args) => {
    const plan = originalPrepare(...args);
    selectDiscard = vi.spyOn(plan, "discard");
    vi.spyOn(plan, "preview").mockImplementationOnce(() => {
      throw Object.assign(new Error("select_preview_failed"), {
        code: "select_preview_failed",
      });
    });
    return plan;
  });

  await expect(
    env.host.select(TEXT, DEFAULT_SETTINGS, 1, shown.previewId!, "v1", [
      { start: shown.findings[0].start!, end: shown.findings[0].end! },
    ]),
  ).rejects.toMatchObject({ code: "select_preview_failed" });
  expect(selectDiscard).toHaveBeenCalledTimes(1);

  // Core's single plan slot is still free after the failed select.
  const recovered = await env.host.preview(TEXT, DEFAULT_SETTINGS, 1, 3, "v1");
  expect(recovered.findings).toHaveLength(2);
});

test("removes a newly created database if vault.create fails partway during key setup", async () => {
  vi.mocked(env.vault.create).mockImplementationOnce(async () => {
    // Database is created before key setup fails.
    env.storePresent = true;
    throw Object.assign(new Error("key_setup_failed"), {
      code: "key_setup_failed",
    });
  });

  await expect(
    env.host.create("correct horse", null, true),
  ).rejects.toMatchObject({
    code: "key_setup_failed",
  });
  expect(env.vault.close).toHaveBeenCalledTimes(1);
  expect(env.deleteStore).toHaveBeenCalledWith("datafog");
  expect(env.storePresent).toBe(false);
  expect(env.devices.records).toEqual([]);

  const retried = await env.host.create("correct horse", null, true);
  expect(retried.status.state).toBe("unlocked");
  expect(env.host.isOpen()).toBe(true);
});

test("cleans up a brand-new vault if createOwner fails, so retry succeeds", async () => {
  const createOwner = vi
    .fn()
    .mockRejectedValueOnce(
      Object.assign(new Error("owner_failed"), { code: "owner_failed" }),
    )
    .mockImplementation(async () => env.owner);
  env.host = new VaultHost({
    newVault: () => env.vault,
    devices: env.devices,
    now: () => env.now,
    createOwner,
    openOwner: async () => env.owner,
    findings: (text, settings) => workspaceFindings(text, settings, scanRules),
    randomId: () => randomBytes(16),
    storeExists: async () => env.storePresent,
    deleteStore: env.deleteStore,
    notify: env.notify,
  });

  await expect(
    env.host.create("correct horse", null, true),
  ).rejects.toMatchObject({
    code: "owner_failed",
  });
  expect(env.vault.close).toHaveBeenCalledTimes(1);
  expect(env.deleteStore).toHaveBeenCalledWith("datafog");
  expect(env.storePresent).toBe(false);
  expect(env.devices.records).toEqual([]);
  expect(env.host.isOpen()).toBe(false);

  const retried = await env.host.create("correct horse", null, true);
  expect(retried.status.state).toBe("unlocked");
  expect(env.host.isOpen()).toBe(true);
});

test("create failure keeps an existing database regardless of error code", async () => {
  env.storePresent = true;
  vi.mocked(env.vault.create).mockRejectedValueOnce(
    Object.assign(new Error("key_setup_failed"), { code: "key_setup_failed" }),
  );
  await expect(
    env.host.create("correct horse", null, true),
  ).rejects.toMatchObject({
    code: "key_setup_failed",
  });
  expect(env.vault.close).toHaveBeenCalledTimes(1);
  expect(env.deleteStore).not.toHaveBeenCalled();
  expect(env.storePresent).toBe(true);

  await env.devices.create(env.now);
  const existingKeys = env.devices.records.map((record) => record.keyId);
  const clear = vi.spyOn(env.devices, "clear");
  env.host = new VaultHost({
    newVault: () => env.vault,
    devices: env.devices,
    now: () => env.now,
    createOwner: async () => {
      throw Object.assign(new Error("owner_failed"), { code: "owner_failed" });
    },
    openOwner: async () => env.owner,
    findings: (text, settings) => workspaceFindings(text, settings, scanRules),
    randomId: () => randomBytes(16),
    storeExists: async () => env.storePresent,
    deleteStore: env.deleteStore,
    notify: env.notify,
  });

  await expect(
    env.host.create("correct horse", null, true),
  ).rejects.toMatchObject({
    code: "owner_failed",
  });
  expect(env.deleteStore).not.toHaveBeenCalled();
  expect(clear).not.toHaveBeenCalled();
  expect(env.devices.records.map((record) => record.keyId)).toContain(
    existingKeys[0],
  );
});

test("preview preserves overlapping outdated redact choices and ignores vanished ones", async () => {
  await env.host.create("correct horse", null, true);
  const initial = await env.host.preview(TEXT, DEFAULT_SETTINGS, 1, 1, "v1");
  const [first, second] = initial.findings;
  expect(first.start).toBeDefined();
  expect(second.start).toBeDefined();

  // Overlaps the first finding with shifted bounds; second range matches nothing.
  const overlapping = { start: first.start! + 2, end: first.end! + 2 };
  const vanished = { start: TEXT.length + 10, end: TEXT.length + 20 };

  const rescanned = await env.host.preview(
    TEXT,
    DEFAULT_SETTINGS,
    1,
    2,
    "v2",
    [{ start: second.start!, end: second.end! }],
    [overlapping, vanished],
  );
  expect(rescanned.findings).toMatchObject([
    { original: first.original, action: "redact" },
    { original: second.original, action: "keep", kept: true },
  ]);
});
