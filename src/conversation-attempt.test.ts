import { readFileSync } from "node:fs";
import { beforeAll, test, expect } from "vitest";
import { Workspace, init, type PreparedWorkspaceChange } from "@datafog/wasm";
import { ConversationAttempt, restoreScoped } from "./conversation-attempt";
import { scopedRestorationAvailable } from "./scoped-restoration";
beforeAll(async () => {
  const wasm = readFileSync(
    "node_modules/@datafog/wasm/dist/datafog_wasm_bg.wasm",
  );
  const original = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(wasm, { headers: { "Content-Type": "application/wasm" } });
  try {
    await init();
  } finally {
    globalThis.fetch = original;
  }
});
const id = (n: number) => new Uint8Array(16).fill(n);
const target = {
  provider: "chatgpt.com",
  account: "a".repeat(64),
  thread: "b".repeat(64),
  documentId: "doc",
};
/** Real WASM, synthetic in-memory persistence. No browser or delivery emulation. */
function fixture() {
  let w = Workspace.create(id(1), id(2));
  let bytes: Uint8Array;
  const owner = {
    closed: false,
    async commit(plan: PreparedWorkspaceChange) {
      const { expectedHead, candidateHead } = plan.heads();
      bytes = plan.exportCandidateBundle();
      w.activateSaved(plan, expectedHead, candidateHead);
    },
    prepareConversationSend: w.prepareConversationSend.bind(w),
    prepareObservedSend: w.prepareObservedSend.bind(w),
    prepareDefinitelyNotSent: w.prepareDefinitelyNotSent.bind(w),
    sendIntentStatus: w.sendIntentStatus.bind(w),
    conversationForSite: (surface: string, site: string) =>
      w.conversationForSite(surface, site),
    restoreReportInConversation: (text: string, key: Uint8Array) =>
      w.restoreReportInConversation(text, key),
  };
  const plan = w.prepare(
    "Orchid Delta",
    [
      {
        entityType: "CUSTOM",
        matchedText: "Orchid Delta",
        range: { unit: "utf8_bytes", start: 0, end: 12 },
      },
    ],
    id(3),
  );
  const text = plan.preview().text;
  return {
    owner,
    text,
    save: () => owner.commit(plan),
    reopen() {
      w.close();
      w = Workspace.openBundle(bytes);
    },
    close() {
      w.close();
    },
  };
}
test("pre-masked send requires a single matching acknowledgment and survives reopen", async () => {
  const f = fixture();
  try {
    await f.save();
    const { owner, text } = f;
    const read = () => restoreScoped(owner, target, text);
    expect(() => read()).toThrow();
    const send = new ConversationAttempt(owner, target, text);
    await expect(send.begin(target, text + "!")).rejects.toThrow();
    await send.begin(target, text);
    expect(() => read()).toThrow();
    const receipt = {
      ...target,
      text,
      attemptId: send.attemptId,
      outcome: "delivered" as const,
    };
    for (const change of [
      { account: "c".repeat(64) },
      { thread: null },
      { provider: "claude.ai" },
      { text: "changed" },
      { documentId: "new" },
      { attemptId: "wrong" },
    ]) {
      await expect(send.resolve({ ...receipt, ...change })).rejects.toThrow();
    }
    await send.resolve(receipt);
    await expect(send.resolve(receipt)).rejects.toThrow();
    f.reopen();
    expect(read()).toBe("Orchid Delta");
    for (const change of [
      { account: "c".repeat(64) },
      { thread: "c".repeat(64) },
      { provider: "claude.ai" },
      { thread: null },
    ]) {
      expect(() =>
        restoreScoped(owner, { ...target, ...change }, text),
      ).toThrow();
    }
    expect(() =>
      restoreScoped(owner, target, text + " [[CUSTOM_UNKNOWN]]"),
    ).toThrow();
    owner.closed = true;
    expect(() => read()).toThrow();
  } finally {
    f.close();
  }
});
test("definite non-delivery never issues a marker", async () => {
  const f = fixture();
  try {
    expect(scopedRestorationAvailable()).toBe(false);
    await f.save();
    const { owner, text } = f;
    const send = new ConversationAttempt(owner, target, text);
    await send.begin(target, text);
    await send.resolve({
      ...target,
      text,
      attemptId: send.attemptId,
      outcome: "definitely_not_sent",
    });
    f.reopen();
    expect(() => restoreScoped(owner, target, text)).toThrow();
  } finally {
    f.close();
  }
});
