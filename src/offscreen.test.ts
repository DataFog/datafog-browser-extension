/** The offscreen boundary serializes encrypted state and fails closed. */
import { beforeEach, expect, test, vi } from "vitest";
import { checkFindings, maskFindings, workspaceFindings } from "./detect";
import type { OffscreenRequest, PdfFinding, Request } from "./messages";
import { DEFAULT_SETTINGS, type Settings } from "./settings";

const state = vi.hoisted(() => ({
  route: { recordId: "record", namespace: "namespace" },
  open: false,
  readRouting:
    vi.fn<() => Promise<{ recordId: string; namespace: string } | null>>(),
  preferences: null as unknown,
  read: vi.fn<() => Promise<unknown>>(),
  write: vi.fn<(value: unknown) => Promise<void>>(),
  access: vi.fn<() => Promise<void>>(),
  deleteVault: vi.fn(async () => ({ state: "none", notSensitive: [] })),
  create: vi.fn(),
  replace: vi.fn(async () => ({ text: "[[EMAIL_A]]", edits: [], saved: true })),
  apply: vi.fn(async () => ({
    text: "[EMAIL]",
    edits: [],
    applied: true,
    saved: false,
    replaced: 0,
    redacted: 1,
  })),
  select: vi.fn(async () => ({ findings: [], previewId: "selected" })),
  unresolvedIn: vi.fn((_text: string): unknown[] => []),
  modelDown: false,
  modelScan: vi.fn(async () => []),
  modelForget: vi.fn(),
  locked: undefined as (() => void) | undefined,
  findings: undefined as
    ((text: string, settings: Settings) => Promise<unknown>) | undefined,
  forget: vi.fn(async () => {}),
  preview: vi.fn(async () => ({
    findings: [
      { entityType: "EMAIL", original: "a@b.co", marker: "[[EMAIL_A]]" },
    ],
    previewId: "preview-a",
  })),
}));
vi.mock("./detect", () => ({
  ready: vi.fn(async () => {}),
  checkFindings: vi.fn(async () => ({ counts: { EMAIL: 1 }, unresolved: [] })),
  unresolvedSpans: vi.fn((spans: unknown[]) => spans),
  maskFindings: vi.fn(async (text: string) => ({
    findings: text.includes("a@b.co")
      ? [
          {
            start: text.indexOf("a@b.co"),
            end: text.indexOf("a@b.co") + 6,
            original: "a@b.co",
            entityType: "EMAIL",
            marker: "[EMAIL]",
            action: "redact",
            kept: false,
          },
        ]
      : [],
    unresolved: [],
  })),
  workspaceFindings: vi.fn(async () => []),
  skipChoices: vi.fn((scanner: unknown) => scanner),
}));
vi.mock("@datafog/wasm/cnn", () => ({ CnnSession: { open: vi.fn() } }));
vi.mock("./model", () => ({
  ModelScanner: class {
    scan = state.modelScan;
    forget = state.modelForget;
    selectModel = vi.fn(async () => {});
    get unavailable() {
      return state.modelDown;
    }
  },
}));
vi.mock("./device", () => ({
  DeviceKeys: class {
    async load() {}
    async readRouting() {
      return state.readRouting();
    }
    async writeRouting() {}
    async readPreferences() {
      return state.read();
    }
    async writePreferences(value: unknown) {
      return state.write(value);
    }
  },
}));
vi.mock("./vault", () => ({
  VaultHost: class {
    constructor(deps: {
      findings: typeof state.findings;
      locked: typeof state.locked;
    }) {
      state.findings = deps.findings;
      state.locked = deps.locked;
    }
    automaticAccess = state.access;
    deleteVault = state.deleteVault;
    create = state.create;
    replace = state.replace;
    apply = state.apply;
    preview = state.preview;
    select = state.select;
    forget = state.forget;
    unresolvedIn = state.unresolvedIn;
    isOpen = () => state.open;
    manualAvailable = () => false;
    pdfReview = vi.fn(async () => ({ findings: [], unresolved: [] }));
    status() {
      return { state: "locked", notSensitive: [] };
    }
    notSensitive() {
      return [];
    }
  },
}));

type Listener = (
  message:
    | OffscreenRequest
    | Request
    | {
        target: "offscreen";
        request: { type: string; [key: string]: unknown };
        settings: Settings;
        routing?: unknown;
        host?: string;
      },
  sender: object,
  respond: (response: unknown) => void,
) => boolean;
let listener: Listener;
function sendMessage(
  message: Omit<OffscreenRequest, "target" | "settings">,
  settings = DEFAULT_SETTINGS,
): Promise<unknown> {
  return new Promise((resolve) =>
    listener(
      {
        target: "offscreen",
        settings,
        host: "chatgpt.com",
        ...message,
      },
      {},
      resolve,
    ),
  );
}
function forward(
  request: OffscreenRequest["request"],
  settings = DEFAULT_SETTINGS,
): Promise<unknown> {
  return sendMessage({ request, legacySettings: settings }, settings);
}
beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  state.open = false;
  state.readRouting.mockImplementation(async () => state.route);
  state.preferences = null;
  state.access.mockImplementation(async () => {
    state.open = true;
  });
  state.deleteVault.mockImplementation(async () => {
    state.open = false;
    return { state: "none", notSensitive: [] };
  });
  state.read.mockImplementation(async () => state.preferences);
  state.write.mockImplementation(async (value) => {
    state.preferences = value;
  });
  vi.stubGlobal("chrome", {
    runtime: {
      onMessage: {
        addListener: (added: Listener) => {
          listener = added;
        },
      },
    },
  });
  await import("./offscreen");
});
test("leaves unforwarded content messages to the service worker", () => {
  const respond = vi.fn();
  expect(listener({ type: "scan", seq: 1, text: "a@b.co" }, {}, respond)).toBe(
    false,
  );
  expect(respond).not.toHaveBeenCalled();
});
test("initializes encrypted policy before reporting scan and preview results", async () => {
  expect(await forward({ type: "scan", seq: 3, text: "a@b.co" })).toMatchObject(
    {
      result: {
        seq: 3,
        enabled: true,
        counts: { EMAIL: 1 },
        blockSends: false,
        findings: [{ original: "a@b.co", marker: "[[EMAIL_A]]" }],
        policyVersion: expect.any(String),
      },
      storage: { routing: state.route, migrated: true },
    },
  );
  expect(state.write).toHaveBeenCalledOnce();
});
test("keeps legacy global off semantics after encrypted migration", async () => {
  expect(
    await forward(
      { type: "scan", seq: 4, text: "a@b.co" },
      { ...DEFAULT_SETTINGS, enabled: false, off: ["chatgpt.com"] },
    ),
  ).toMatchObject({
    result: { enabled: false, counts: {}, blockSends: false },
  });
  expect(checkFindings).not.toHaveBeenCalled();
});
test("missing existing key checks Mask only without resetting the store", async () => {
  state.access.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "vault_key_missing" }),
  );
  const response = await forward({ type: "scan", seq: 4, text: "a@b.co" });
  expect(response).toEqual({
    result: expect.objectContaining({
      seq: 4,
      maskOnly: true,
      counts: { EMAIL: 1 },
      findings: [expect.objectContaining({ marker: "[EMAIL]" })],
    }),
  });
  expect(state.create).not.toHaveBeenCalled();
  expect(state.write).not.toHaveBeenCalled();
  expect(state.preview).not.toHaveBeenCalled();
});

/**
 * The preview ID in a scan or selection's response.
 *
 * @param response The response.
 * @returns Its preview ID.
 */
function previewIdOf(response: unknown): string {
  const result =
    typeof response === "object" && response !== null && "result" in response
      ? response.result
      : undefined;
  if (
    typeof result !== "object" ||
    result === null ||
    !("previewId" in result) ||
    typeof result.previewId !== "string"
  )
    throw new Error("no preview");
  return result.previewId;
}

/** Make every request find the vault out of reach. */
function vaultDown(): void {
  state.access.mockRejectedValue(
    Object.assign(new Error(), { code: "vault_key_missing" }),
  );
}

test("without the vault, choices and Apply mask for good and save nothing", async () => {
  vaultDown();
  const text = "mail a@b.co";
  const scanned = await forward({ type: "scan", seq: 1, text, tabId: 3 });
  const kept = await forward({
    type: "select",
    seq: 2,
    text,
    tabId: 3,
    previewId: previewIdOf(scanned),
    keep: [{ start: 5, end: 11 }],
    // Reversible mask can't be chosen without the vault
    redact: [],
  });
  expect(kept).toMatchObject({
    result: { findings: [{ kept: true, action: "keep" }] },
  });
  const masked = await forward({
    type: "select",
    seq: 3,
    text,
    tabId: 3,
    previewId: previewIdOf(kept),
    keep: [],
  });
  expect(
    await forward({
      type: "apply",
      text,
      tabId: 3,
      previewId: previewIdOf(masked),
    }),
  ).toEqual({
    result: expect.objectContaining({
      text: "mail [EMAIL]",
      saved: false,
      replaced: 0,
      redacted: 1,
    }),
  });
  expect(state.apply).not.toHaveBeenCalled();
  expect(state.write).not.toHaveBeenCalled();
});

/**
 * A PDF scan's result.
 *
 * @param response The response.
 * @returns Its result.
 */
function pdfScanOf(response: unknown): {
  policyVersion: string;
  findings: PdfFinding[];
} {
  const result =
    typeof response === "object" && response !== null && "result" in response
      ? response.result
      : undefined;
  if (
    typeof result !== "object" ||
    result === null ||
    !("policyVersion" in result) ||
    typeof result.policyVersion !== "string" ||
    !("findings" in result) ||
    !Array.isArray(result.findings)
  )
    throw new Error("no scan");
  return { policyVersion: result.policyVersion, findings: result.findings };
}

test("without the vault, a PDF review masks for good and saves nothing", async () => {
  vaultDown();
  const draft = {
    tabId: 1,
    url: "https://chatgpt.com/",
    text: "",
    revision: 1,
    documentId: "doc",
  };
  const text = "mail a@b.co";
  const scanned = await forward({ type: "pdf-scan", text, draft });
  expect(scanned).toMatchObject({
    result: {
      maskOnly: true,
      findings: [{ start: 5, end: 11, action: "redact" }],
    },
  });
  const { policyVersion, findings } = pdfScanOf(scanned);
  const chunk = { id: "c1", text, findings, policyVersion };

  // Reversible mask can't be chosen without the vault
  expect(
    await forward({
      type: "pdf-preview",
      draft,
      chunks: [{ ...chunk, findings: [{ ...findings[0], action: "replace" }] }],
    }),
  ).toEqual({ error: "pdf_review_expired" });

  const previewed = await forward({
    type: "pdf-preview",
    draft,
    chunks: [chunk],
  });
  expect(previewed).toMatchObject({
    result: {
      policyVersion,
      chunks: [{ id: "c1", text: "mail [EMAIL]" }],
    },
  });
  const applied = await forward({
    type: "pdf-apply",
    draft,
    previewId: previewIdOf(previewed),
    policyVersion,
  });
  expect(applied).toMatchObject({
    result: { saved: false, chunks: [{ text: "mail [EMAIL]" }] },
  });
  // The same preview can't be inserted twice
  expect(
    await forward({
      type: "pdf-apply",
      draft,
      previewId: previewIdOf(previewed),
      policyVersion,
    }),
  ).toEqual({ error: "pdf_review_expired" });
  expect(state.write).not.toHaveBeenCalled();
});

test("without the vault, an old preview can't be applied", async () => {
  vaultDown();
  expect(
    await forward({ type: "apply", text: "a@b.co", tabId: 3, previewId: "x" }),
  ).toEqual({ error: "preview_expired" });
});

test("without the vault, reversible masking and restore still fail", async () => {
  vaultDown();
  expect(
    await forward({ type: "pseudonymize", text: "a@b.co", tabId: 3 }),
  ).toEqual({ error: "vault_key_missing" });
  expect(await forward({ type: "restore", text: "[[EMAIL_A]]" })).toEqual({
    error: "vault_key_missing",
  });
});

test("without the vault, saved settings are read but never written", async () => {
  state.preferences = {
    version: 1,
    policyVersion: "saved",
    settings: { ...DEFAULT_SETTINGS, blockSends: true },
    markers: [],
  };
  vaultDown();
  expect(await forward({ type: "settings-get" })).toEqual({
    result: expect.objectContaining({ blockSends: true }),
  });
  expect(state.write).not.toHaveBeenCalled();
});

test("without the vault, unreadable settings fall back to the defaults", async () => {
  state.read.mockRejectedValue(
    Object.assign(new Error(), { code: "preferences_key_missing" }),
  );
  vaultDown();
  expect(
    await forward(
      { type: "settings-get" },
      { ...DEFAULT_SETTINGS, blockSends: true },
    ),
  ).toEqual({
    result: expect.objectContaining({ blockSends: true, enabled: true }),
  });
  expect(state.write).not.toHaveBeenCalled();
});
test("migration write failure retains legacy source and prevents scanning", async () => {
  state.write.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "preferences_verification_failed" }),
  );
  expect(await forward({ type: "scan", seq: 1, text: "a@b.co" })).toEqual({
    error: "preferences_verification_failed",
  });
  expect(checkFindings).not.toHaveBeenCalled();
  expect(
    await forward({ type: "scan", seq: 2, text: "a@b.co" }),
  ).toHaveProperty("storage.migrated", true);
});
test("encrypted corruption does not fall back to defaults or overwrite data", async () => {
  state.read.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "preferences_unavailable" }),
  );
  expect(await forward({ type: "settings-get" })).toEqual({
    error: "preferences_unavailable",
  });
  expect(state.write).not.toHaveBeenCalled();
});
test("logs codes without prompt content", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.mocked(checkFindings).mockRejectedValueOnce(
    Object.assign(new Error("a@b.co"), {
      code: "scan.invalid_settings",
      detail: "invalid_configuration",
    }),
  );
  expect(await forward({ type: "scan", seq: 1, text: "a@b.co" })).toEqual({
    error: "scan.invalid_settings (invalid_configuration)",
  });
  expect(warn).toHaveBeenCalledWith(
    "datafog scan failed: scan.invalid_settings (invalid_configuration)",
  );
  expect(JSON.stringify(warn.mock.calls)).not.toContain("a@b.co");
  warn.mockRestore();
});

test("missing previously initialized ciphertext is never silently replaced with defaults", async () => {
  const response = await new Promise((resolve) =>
    listener(
      {
        target: "offscreen",
        request: { type: "settings-get" },
        settings: DEFAULT_SETTINGS,
        routing: { ...state.route, preferences: 1 },
      },
      {},
      resolve,
    ),
  );
  expect(response).toEqual({ error: "preferences_missing" });
  expect(state.write).not.toHaveBeenCalled();
});

test("a lost automatic-only key does not advertise a nonexistent recovery password", async () => {
  state.access.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "vault_key_missing" }),
  );
  const response = await new Promise((resolve) =>
    listener(
      {
        target: "offscreen",
        request: { type: "vault-status" },
        settings: DEFAULT_SETTINGS,
        routing: { ...state.route, automatic: true },
      },
      {},
      resolve,
    ),
  );
  expect(response).toMatchObject({
    result: { access: "unavailable", reviewError: "vault_key_missing" },
  });
});

test("reports a saved mapping truthfully when only the sidebar index fails", async () => {
  await forward({ type: "settings-get" });
  state.write.mockRejectedValueOnce(new Error("disk"));
  expect(
    await forward({ type: "pseudonymize", text: "a@b.co", tabId: 7 }),
  ).toMatchObject({
    result: {
      text: "[[EMAIL_A]]",
      saved: true,
      warning: "originals_index_unavailable",
    },
  });
});

test("an ambiguously saved policy revokes its old cache until durable readback reconciles", async () => {
  await forward({ type: "scan", seq: 1, text: "a@b.co" });
  state.write.mockImplementationOnce(async (value) => {
    state.preferences = value; // The transaction committed; its readback failed.
    throw Object.assign(new Error(), {
      code: "preferences_verification_failed",
    });
  });
  expect(
    await forward({
      type: "settings-save",
      settings: { ...DEFAULT_SETTINGS, blockSends: true },
    }),
  ).toEqual({ error: "preferences_verification_failed" });
  vi.mocked(checkFindings).mockClear();
  state.read.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "preferences_unavailable" }),
  );
  expect(await forward({ type: "scan", seq: 2, text: "a@b.co" })).toEqual({
    error: "preferences_unavailable",
  });
  expect(checkFindings).not.toHaveBeenCalled();
  const reconciled = await forward({ type: "scan", seq: 3, text: "a@b.co" });
  expect(reconciled).toMatchObject({
    result: {
      blockSends: true,
      counts: { EMAIL: 1 },
      policyVersion: expect.any(String),
    },
  });

  expect(state.write).toHaveBeenCalledTimes(2); // Reconciliation reads, never overwrites.
});

test.each([false, true])(
  "inline selection validates the reservation without rerunning detection (vault down: %s)",
  async (down) => {
    if (down) vaultDown();
    const text = "a@b.co";
    const scanned = await forward({ type: "scan", seq: 1, text, tabId: 7 });
    const selection: Extract<Request, { type: "select" }> = {
      type: "select",
      seq: 2,
      text,
      tabId: 7,
      previewId: previewIdOf(scanned),
      previewOnly: true,
      keep: [],
      redact: [{ start: 0, end: 6 }],
    };
    const selected = await forward(selection);
    expect(selected).toMatchObject({
      result: {
        enabled: true,
        seq: 2,
        previewId: expect.any(String),
        findings: down ? [{ action: "redact" }] : [],
        policyVersion: expect.any(String),
        ...(down ? { maskOnly: true } : {}),
      },
    });
    expect(selected).not.toHaveProperty("result.counts");
    expect(selected).not.toHaveProperty("result.unresolved");
    expect(selected).not.toHaveProperty("result.blockSends");
    if (!down) {
      expect(state.select).toHaveBeenCalledWith(
        text,
        expect.any(Object),
        7,
        selection.previewId,
        expect.any(String),
        [],
        selection.redact,
      );
      state.select.mockRejectedValueOnce(
        Object.assign(new Error(), { code: "preview_expired" }),
      );
    }
    expect(
      await forward({
        ...selection,
        tabId: 8,
        previewId: previewIdOf(selected),
      }),
    ).toEqual({
      error: "preview_expired",
    });
    expect(checkFindings).toHaveBeenCalledOnce();
    await forward({ type: "scan", seq: 3, text: "[EMAIL]", tabId: 7 });
    expect(checkFindings).toHaveBeenCalledTimes(2);
  },
);

test("selection uses the committed policy", async () => {
  const keep = [{ start: 0, end: 6 }];
  const response = await forward({
    type: "select",
    seq: 2,
    text: "a@b.co",
    tabId: 7,
    previewId: "old",
    keep,
  });
  expect(response).toMatchObject({
    result: { previewId: "selected", seq: 2, counts: { EMAIL: 1 } },
  });
  expect(state.select).toHaveBeenCalledWith(
    "a@b.co",
    expect.any(Object),
    7,
    "old",
    expect.any(String),
    keep,
    undefined,
  );
});

test("forget responds only after durable host retirement and exposes failures", async () => {
  let finish!: () => void;
  state.forget.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const respond = vi.fn();
  const pending = forward({
    type: "forget-original",
    marker: "[[EMAIL_123456]]",
  }).then(respond);
  await vi.waitFor(() => expect(state.forget).toHaveBeenCalled());
  expect(respond).not.toHaveBeenCalled();
  finish();
  await pending;
  expect(respond).toHaveBeenCalledWith(
    expect.objectContaining({ result: { saved: true } }),
  );
  state.forget.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "OutcomeUnknown" }),
  );
  expect(
    await forward({ type: "forget-original", marker: "[[EMAIL_123456]]" }),
  ).toEqual({ error: "OutcomeUnknown" });
});

test("older encrypted preferences default shortcuts on and paste replacement off without rewriting storage", async () => {
  const older: Partial<typeof DEFAULT_SETTINGS> = { ...DEFAULT_SETTINGS };
  delete older.autoReplaceOnPaste;
  delete older.keyboardShortcuts;
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: older,
    markers: [],
  };
  expect(await forward({ type: "settings-get" })).toMatchObject({
    result: { autoReplaceOnPaste: false, keyboardShortcuts: true },
  });
  expect(state.write).not.toHaveBeenCalled();
});

test.each(["keyboardShortcuts", "autoReplaceOnPaste"])(
  "rejects a non-boolean %s preference",
  async (key) => {
    state.preferences = {
      version: 1,
      policyVersion: "existing",
      settings: { ...DEFAULT_SETTINGS, [key]: "true" },
      markers: [],
    };
    expect(await forward({ type: "settings-get" })).toEqual({
      error: "preferences_invalid",
    });
  },
);

test("stores paste opt-in and shortcut opt-out with encrypted policy", async () => {
  const choices = { autoReplaceOnPaste: true, keyboardShortcuts: false };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };
  expect(
    await forward({
      type: "settings-save",
      settings: { ...DEFAULT_SETTINGS, ...choices },
    }),
  ).toMatchObject({ result: { saved: true } });
  expect(state.write).toHaveBeenCalledWith(
    expect.objectContaining({
      settings: expect.objectContaining(choices),
    }),
  );
  expect(await forward({ type: "settings-get" })).toMatchObject({
    result: choices,
  });
});

test("all-redact apply forwards reserved identity without persisting a mapping index", async () => {
  await forward({ type: "scan", text: "a@b.co", seq: 1, tabId: 7 });
  state.write.mockClear();
  const result = await forward({
    type: "apply",
    text: "a@b.co",
    tabId: 7,
    previewId: "reserved",
  });
  expect(state.apply).toHaveBeenCalledWith(
    "a@b.co",
    7,
    expect.any(Object),
    "reserved",
    expect.any(String),
  );
  expect(result).toMatchObject({
    result: { applied: true, saved: false, redacted: 1, replaced: 0 },
  });
  expect(state.write).not.toHaveBeenCalled();
});
test("reports values set aside by detection and by the review, alongside the rest", async () => {
  vi.mocked(checkFindings).mockResolvedValueOnce({
    counts: { EMAIL: 1 },
    unresolved: [{ start: 20, end: 25, entityType: "ZIP_CODE" }],
  });
  state.unresolvedIn.mockReturnValueOnce([
    { start: 2, end: 6, entityType: "PERSON" },
  ]);

  expect(await forward({ type: "scan", seq: 4, text: "a@b.co" })).toMatchObject(
    {
      result: {
        counts: { EMAIL: 1 },
        unresolved: [
          { start: 20, end: 25, entityType: "ZIP_CODE" },
          { start: 2, end: 6, entityType: "PERSON" },
        ],
        findings: [{ original: "a@b.co" }],
      },
    },
  );
  expect(state.unresolvedIn).toHaveBeenCalledWith("a@b.co");
});

test("scans a draft once for both its review and its counts", async () => {
  for (const scans of [1, 2]) {
    const text = scans === 1 ? "Ann" : "Bob";
    vi.mocked(workspaceFindings).mockImplementationOnce(
      async (draft, { entities, denylist }, scanner) => {
        await scanner(draft, entities, denylist);
        return [];
      },
    );
    vi.mocked(checkFindings).mockImplementationOnce(
      async (draft, { entities, denylist }, scanner) => {
        await scanner(draft, entities, denylist);
        return { counts: {}, unresolved: [] };
      },
    );
    state.preview.mockImplementationOnce(async () => {
      await state.findings?.(text, DEFAULT_SETTINGS);
      return { findings: [], previewId: "preview-a" };
    });
    await forward({ type: "scan", seq: scans, text });
    expect(workspaceFindings).toHaveBeenCalledTimes(scans);
    expect(state.modelScan).toHaveBeenCalledTimes(scans);
  }
});

/**
 * Check a draft from a tab.
 *
 * @param tabId The tab.
 * @param seq The check's number in that tab.
 * @returns The answer.
 */
function scan(tabId: number, seq: number): Promise<unknown> {
  return forward({ type: "scan", seq, text: `Ann ${seq}`, tabId });
}

test("skips a tab's draft check once a newer one arrives", async () => {
  const answers = await Promise.all([
    scan(7, 1),
    scan(7, 2),
    scan(8, 1),
    scan(7, 3),
  ]);

  expect(answers[0]).toEqual({ error: "scan_superseded" });
  expect(answers[1]).toEqual({ error: "scan_superseded" });
  expect(answers[2]).not.toHaveProperty("error");
  expect(answers[3]).not.toHaveProperty("error");
  expect(state.preview).toHaveBeenCalledTimes(2);
});

test("runs both draft checks when they arrive out of order", async () => {
  const answers = await Promise.all([
    forward({ type: "scan", seq: 5, text: "Ann", tabId: 7 }),
    forward({ type: "scan", seq: 4, text: "An", tabId: 7 }),
  ]);

  expect(answers.filter((answer) => "error" in Object(answer))).toEqual([]);
  expect(state.preview).toHaveBeenCalledTimes(2);
});

/**
 * Check a draft the way the badge does.
 *
 * @param text The draft.
 * @param tabId The tab it's in.
 */
async function check(text: string, tabId?: number): Promise<void> {
  vi.mocked(checkFindings).mockImplementationOnce(
    async (draft, { entities, denylist }, scanner) => {
      await scanner(draft, entities, denylist);
      return { counts: {}, unresolved: [] };
    },
  );
  await forward({ type: "scan", seq: 1, text, tabId });
}

test("tells the model which tab's draft to forget", async () => {
  await check("Ann", 7);
  expect(state.modelScan).toHaveBeenCalledWith(
    "Ann",
    expect.any(Array),
    expect.any(Array),
    7,
  );
  await forward({ type: "forget-draft", tabId: 7 });
  expect(state.modelForget.mock.calls).toEqual([[7]]);
});

test("reads a PDF without a tab, so nothing in it is kept", async () => {
  state.access.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "vault_key_missing" }),
  );
  vi.mocked(maskFindings).mockImplementationOnce(
    async (text, { entities, denylist }, scanner) => {
      await scanner(text, entities, denylist);
      return { findings: [], unresolved: [] };
    },
  );
  await forward({
    type: "pdf-scan",
    text: "Bob",
    draft: {
      tabId: 7,
      url: "https://chatgpt.com/",
      text: "",
      revision: 1,
      documentId: "doc",
    },
  });
  const calls: unknown[][] = state.modelScan.mock.calls;
  const reads = calls.filter(([text]) => text === "Bob");
  expect(reads.length).toBeGreaterThan(0);
  expect(reads.every((call) => call[3] === undefined)).toBe(true);
});

test("forgets a tab's draft a minute after its last check", async () => {
  vi.useFakeTimers();
  try {
    await check("Ann", 7);
    await vi.advanceTimersByTimeAsync(59_000);
    await check("Ann B", 7);
    await check("Bob", 8);
    await vi.advanceTimersByTimeAsync(59_000);
    expect(state.modelForget).not.toHaveBeenCalled();

    await forward({ type: "forget-draft", tabId: 8 });
    expect(state.modelForget.mock.calls).toEqual([[8]]);
    // Tab 8 has nothing left to expire
    await vi.advanceTimersByTimeAsync(120_000);
    expect(state.modelForget.mock.calls).toEqual([[8], [7]]);
  } finally {
    vi.useRealTimers();
  }
});

test("reuses the model's findings for a masked draft until it's forgotten", async () => {
  await check("Ann");
  await check("[[PERSON_AB12CD]]");
  expect(state.modelScan).toHaveBeenCalledOnce();

  expect(await forward({ type: "forget-draft" })).toEqual({ cleared: true });
  expect(state.modelForget).toHaveBeenCalledOnce();
  await check("[[PERSON_AB12CD]]");
  expect(state.modelScan).toHaveBeenCalledTimes(2);
});

test("forgets the masked draft and the model's reads when the vault locks", async () => {
  await check("Ann");
  await check("[[PERSON_AB12CD]]");
  expect(state.modelScan).toHaveBeenCalledOnce();

  state.locked?.();
  expect(state.modelForget).toHaveBeenCalledOnce();
  await check("[[PERSON_AB12CD]]");
  expect(state.modelScan).toHaveBeenCalledTimes(2);
});

test("says when names and addresses weren't checked because the model is down", async () => {
  state.modelDown = true;
  try {
    expect(
      await forward({ type: "scan", seq: 5, text: "Ann on Elm St" }),
    ).toMatchObject({
      result: { modelUnavailable: true, counts: { EMAIL: 1 } },
    });
  } finally {
    state.modelDown = false;
  }
  expect(
    await forward({ type: "scan", seq: 6, text: "Ann on Elm St" }),
  ).toMatchObject({ result: { modelUnavailable: false } });
});

test("says when a PDF part was checked without the model", async () => {
  const draft = {
    tabId: 1,
    url: "https://chatgpt.com/",
    text: "",
    revision: 1,
    documentId: "doc",
  };
  state.modelDown = true;
  try {
    expect(
      await forward({ type: "pdf-scan", text: "Ann on Elm St", draft }),
    ).toMatchObject({ result: { modelUnavailable: true } });
  } finally {
    state.modelDown = false;
  }
  expect(
    await forward({ type: "pdf-scan", text: "Ann on Elm St", draft }),
  ).toMatchObject({ result: { modelUnavailable: false } });
});

test("skips access and storage writes on repeat checks with the vault open", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };

  const first = await sendMessage({
    request: { type: "scan", seq: 1, text: "a@b.co" },
    routing,
  });
  expect(first).not.toHaveProperty("storage");
  expect(state.readRouting).toHaveBeenCalledTimes(1);
  expect(state.access).toHaveBeenCalledTimes(1);

  const second = await sendMessage({
    request: { type: "scan", seq: 2, text: "a@b.co" },
    routing,
  });
  expect(second).not.toHaveProperty("storage");
  expect(state.readRouting).toHaveBeenCalledTimes(1);
  expect(state.access).toHaveBeenCalledTimes(1);
});

test("still returns routing when the service worker's copy is missing", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  state.readRouting.mockResolvedValue(routing);
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };

  await sendMessage({
    request: { type: "scan", seq: 1, text: "a@b.co" },
    routing,
  });
  state.readRouting.mockClear();
  state.access.mockClear();

  const missing = await sendMessage({
    request: { type: "scan", seq: 2, text: "a@b.co" },
    routing: null,
  });
  expect(missing).toMatchObject({ storage: { routing } });
  expect(state.readRouting).not.toHaveBeenCalled();
  expect(state.access).not.toHaveBeenCalled();
});

test("does not shortcut access when the vault is closed or deleted", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };

  await sendMessage({
    request: { type: "scan", seq: 1, text: "a@b.co" },
    routing,
  });
  expect(state.access).toHaveBeenCalledTimes(1);

  // A closed workspace must re-run access instead of using the ready cache.
  state.open = false;
  await sendMessage({
    request: { type: "scan", seq: 2, text: "a@b.co" },
    routing,
  });
  expect(state.access).toHaveBeenCalledTimes(2);
  expect(state.readRouting).toHaveBeenCalledTimes(2);

  // Deleting the vault also clears accessState so the next request runs access.
  await sendMessage({ request: { type: "vault-delete" }, routing });
  await sendMessage({
    request: { type: "scan", seq: 3, text: "a@b.co" },
    routing,
  });
  expect(state.access).toHaveBeenCalledTimes(3);
  expect(state.readRouting).toHaveBeenCalledTimes(3);
});

test("keeps the settings when the vault is deleted", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  const settings = {
    ...DEFAULT_SETTINGS,
    off: ["chatgpt.com"],
    blockSends: true,
  };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings,
    markers: ["[[EMAIL_111111]]"],
  };

  expect(
    await sendMessage({ request: { type: "vault-delete" }, routing }),
  ).toEqual({
    result: { state: "none", notSensitive: [] },
    storage: { deleted: true, settings },
  });
});

test("forget-original prunes the marker from preferences without failing on index errors", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: ["[[EMAIL_111111]]", "[[EMAIL_222222]]"],
  };

  expect(
    await sendMessage({
      request: { type: "forget-original", marker: "[[EMAIL_111111]]" },
      routing,
    }),
  ).toEqual({ result: { saved: true } });
  expect(state.preferences).toMatchObject({
    markers: ["[[EMAIL_222222]]"],
  });

  // A failed index write must not misreport a committed retirement as failed.
  state.write.mockRejectedValueOnce(new Error("disk"));
  expect(
    await sendMessage({
      request: { type: "forget-original", marker: "[[EMAIL_222222]]" },
      routing,
    }),
  ).toEqual({ result: { saved: true } });
});

test("only a newer scan of the same tab may supersede an active scan", async () => {
  const abort = vi.spyOn(AbortController.prototype, "abort");
  let complete!: () => void;
  const waiting = new Promise<void>((done) => {
    complete = done;
  });
  const normal = state.preview.getMockImplementation()!;
  state.preview.mockImplementationOnce(async () => {
    await waiting;
    return normal();
  });
  const pending = [scan(1, 5)];
  try {
    await vi.waitFor(() => expect(state.preview).toHaveBeenCalled());
    pending.push(scan(2, 6), scan(1, 4));
    expect(abort).not.toHaveBeenCalled();
    pending.push(scan(1, 6));
    expect(abort).toHaveBeenCalledTimes(1);
  } finally {
    complete();
    await Promise.all(pending);
    abort.mockRestore();
  }
});

test("superseded model work returns a cancellation without a failure warning", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    vi.mocked(checkFindings).mockRejectedValueOnce(
      Object.assign(new Error(), { code: "scan_superseded" }),
    );
    expect(await forward({ type: "scan", seq: 1, text: "a@b.co" })).toEqual({
      error: "scan_superseded",
    });
    expect(warn).not.toHaveBeenCalled();
  } finally {
    warn.mockRestore();
  }
});

test("always-flag keeps every other saved setting, including sites turned off", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  const initialSettings: Settings = {
    ...DEFAULT_SETTINGS,
    off: ["claude.ai", "chatgpt.com"],
    entities: ["EMAIL"],
    allowlist: ["ok@example.com"],
    denylist: ["Existing Secret"],
    blockSends: true,
    autoReplaceOnPaste: true,
    detector: "cnn",
  };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: initialSettings,
    markers: ["[[EMAIL_111111]]"],
  };

  const response = await sendMessage({
    request: { type: "always-flag", phrases: ["Project Atlas"] },
    routing,
    host: "chatgpt.com",
  });

  expect(response).toMatchObject({
    result: { saved: true, policyVersion: expect.any(String) },
  });
  expect(state.preferences).toMatchObject({
    markers: ["[[EMAIL_111111]]"],
    settings: {
      ...initialSettings,
      enabled: true,
      denylist: ["Existing Secret", "Project Atlas"],
    },
  });
});

test("two always-flag requests in a row keep both phrases", async () => {
  const routing = { ...state.route, preferences: 1 as const };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };

  await sendMessage({
    request: { type: "always-flag", phrases: ["Project Atlas"] },
    routing,
  });
  await sendMessage({
    request: { type: "always-flag", phrases: ["Project Beacon"] },
    routing,
  });

  expect(state.preferences).toMatchObject({
    settings: {
      denylist: ["Project Atlas", "Project Beacon"],
    },
  });
});

test("always-flag refuses blank or non-string phrases and saves nothing", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const routing = { ...state.route, preferences: 1 as const };
  state.preferences = {
    version: 1,
    policyVersion: "existing",
    settings: DEFAULT_SETTINGS,
    markers: [],
  };
  const sendRaw = (phrases: unknown) =>
    new Promise((resolve) =>
      listener(
        {
          target: "offscreen",
          request: { type: "always-flag", phrases },
          settings: DEFAULT_SETTINGS,
          routing,
          host: "chatgpt.com",
        },
        {},
        resolve,
      ),
    );

  for (const bad of [[], [""], ["   "], [123], "Project Atlas"]) {
    expect(await sendRaw(bad)).toEqual({ error: "invalid_phrase" });
  }
  expect(state.write).not.toHaveBeenCalled();
  expect(state.preferences).toMatchObject({
    settings: { denylist: [] },
  });
  warn.mockRestore();
});

test("always-flag requires the vault and fails when vault access is unavailable", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  state.access.mockRejectedValueOnce(
    Object.assign(new Error(), { code: "vault_key_missing" }),
  );

  expect(
    await forward({ type: "always-flag", phrases: ["Project Atlas"] }),
  ).toEqual({ error: "vault_key_missing" });
  expect(state.write).not.toHaveBeenCalled();
  warn.mockRestore();
});
