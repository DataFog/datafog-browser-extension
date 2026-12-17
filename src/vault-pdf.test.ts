/** PDF review, batch reservation, and manual masking tests for VaultHost. */

import { expect, test, vi } from "vitest";

import { DEFAULT_SETTINGS } from "./settings";
import {
  TEXT,
  createVault,
  holdScans,
  setupVaultTest,
} from "./vault-test-helpers";

const env = setupVaultTest();

const PDF_DRAFT = {
  tabId: 7,
  url: "https://chatgpt.com/c/test",
  text: "Existing draft",
  revision: 1,
  documentId: "document",
};

async function pdfChunksForTest() {
  const texts = [
    "Email jane@example.com and redact al@example.org.",
    "Keep zoe@example.org and repeat jane@example.com.",
  ];
  return Promise.all(
    texts.map(async (text, index) => ({
      id: String(index),
      text,
      policyVersion: "policy",
      findings: (await env.host.pdfReview(text, DEFAULT_SETTINGS)).findings.map(
        (item) => ({
          ...item,
          action:
            item.original === "al@example.org"
              ? ("redact" as const)
              : item.original === "zoe@example.org"
                ? ("keep" as const)
                : ("replace" as const),
        }),
      ),
    })),
  );
}

/**
 * Make Core report a conflict whenever a PDF review includes any of these
 * values, selecting nothing, as it does for overlapping findings.
 *
 * @param conflicting The values.
 */
function conflictOnReviewOf(conflicting: string[]): void {
  const original = env.owner.review;
  env.owner.review = (input) => {
    const result = original(input);
    const index = input.scannerFindings.findIndex((finding) =>
      conflicting.includes(finding.matchedText),
    );
    if (index < 0) return result;
    const range = input.scannerFindings[index].range;
    return {
      ...result,
      candidates: result.candidates.map((item) => ({
        ...item,
        selected: false,
      })),
      conflicts: [
        {
          kind: "type_conflict",
          findingIndex: index,
          byteRange: range,
          codepointRange: range,
          utf16Range: range,
        },
      ],
    };
  };
}

test("PDF read-only review preserves an interactive paste reservation", async () => {
  await env.host.create("correct horse", null, true);
  const paste = await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  const pdf = await env.host.pdfReview("🙂 zoe@example.org", DEFAULT_SETTINGS);
  expect(pdf.findings).toMatchObject([
    { start: 3, end: 18, original: "zoe@example.org", action: "replace" },
  ]);
  const saved = await env.host.replace(
    TEXT,
    7,
    DEFAULT_SETTINGS,
    paste.previewId,
    "policy",
  );
  expect(env.host.restore(saved.text).text).toBe(TEXT);
});

test("PDF review includes remembered originals when fresh detection is disabled", async () => {
  await env.host.create("correct horse", null, true);
  const first = await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  await env.host.replace(TEXT, 7, DEFAULT_SETTINGS, first.previewId, "policy");
  const { findings: review } = await env.host.pdfReview(TEXT, {
    ...DEFAULT_SETTINGS,
    entities: [],
  });
  expect(review).toHaveLength(2);
  expect(review.map((item) => item.original)).toEqual(
    first.findings.map((item) => item.original),
  );
});

test("PDF batch preview uses exact tokens without saving and commits the displayed mixed actions once", async () => {
  await env.host.create("correct horse", null, true);
  const commit = vi.spyOn(env.owner, "commit");
  const preview = await env.host.pdfPreview(
    await pdfChunksForTest(),
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(commit).not.toHaveBeenCalled();
  expect(preview.chunks[0].text).toMatch(
    /^Email \[\[EMAIL_[A-Z0-9]+\]\] and redact \[EMAIL\]\.$/,
  );
  expect(preview.chunks[1].text).toContain("Keep zoe@example.org");
  const token = preview.chunks[0].edits[0].replacement;
  expect(preview.chunks[1].text).toContain(token);
  expect(env.host.restore(token).text).toBe(token);
  const applied = await env.host.pdfApply(
    preview.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(applied.chunks).toEqual(preview.chunks);
  expect(applied.saved).toBe(true);
  expect(commit).toHaveBeenCalledOnce();
  expect(env.host.restore(token).text).toBe("jane@example.com");
  expect(env.host.restore("[EMAIL]").text).toBe("[EMAIL]");
  await expect(
    env.host.pdfApply(preview.previewId, PDF_DRAFT, DEFAULT_SETTINGS, "policy"),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
});

test("PDF exact preview expires after a competing paste and cannot be cancelled by an old id", async () => {
  await env.host.create("correct horse", null, true);
  const preview = await env.host.pdfPreview(
    await pdfChunksForTest(),
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  env.host.pdfCancel("stale-id");
  await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  await expect(
    env.host.pdfApply(preview.previewId, PDF_DRAFT, DEFAULT_SETTINGS, "policy"),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
});

test("PDF preview rejects changed draft or policy and returns no output after a failed commit", async () => {
  await env.host.create("correct horse", null, true);
  const preview = await env.host.pdfPreview(
    await pdfChunksForTest(),
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  await expect(
    env.host.pdfApply(
      preview.previewId,
      { ...PDF_DRAFT, revision: 2 },
      DEFAULT_SETTINGS,
      "policy",
    ),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
  await expect(
    env.host.pdfApply(
      preview.previewId,
      PDF_DRAFT,
      DEFAULT_SETTINGS,
      "new-policy",
    ),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
  env.owner.failNextSave = { code: "vault_write_failed" };
  await expect(
    env.host.pdfApply(preview.previewId, PDF_DRAFT, DEFAULT_SETTINGS, "policy"),
  ).rejects.toMatchObject({ code: "vault_write_failed" });
});

test("PDF all-Keep and Redact-only previews allocate no durable mappings", async () => {
  await env.host.create("correct horse", null, true);
  const chunks = await pdfChunksForTest();
  for (const chunk of chunks)
    for (const item of chunk.findings) item.action = "keep";
  const commit = vi.spyOn(env.owner, "commit");
  const preview = await env.host.pdfPreview(
    chunks,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  const kept = await env.host.pdfApply(
    preview.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(kept.chunks.map((chunk) => chunk.text)).toEqual(
    chunks.map((chunk) => chunk.text),
  );
  expect(kept.saved).toBe(false);
  for (const chunk of chunks)
    for (const item of chunk.findings) item.action = "redact";
  const redacted = await env.host.pdfPreview(
    chunks,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(redacted.chunks[0].text).toBe("Email [EMAIL] and redact [EMAIL].");
  await env.host.pdfApply(
    redacted.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(commit).not.toHaveBeenCalled();
});

test("PDF preview rejects omitted or duplicated findings", async () => {
  await env.host.create("correct horse", null, true);
  const chunks = await pdfChunksForTest();
  chunks[0].findings.pop();
  await expect(
    env.host.pdfPreview(chunks, PDF_DRAFT, DEFAULT_SETTINGS, "policy"),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
});

test("a PDF review sets aside a value that conflicts, and reviews the rest", async () => {
  await env.host.create("correct horse", null, true);
  conflictOnReviewOf(["al@example.org"]);

  const { findings, unresolved } = await env.host.pdfReview(
    TEXT,
    DEFAULT_SETTINGS,
  );

  expect(findings.map((item) => item.original)).toEqual(["jane@example.com"]);
  const at = TEXT.indexOf("al@example.org");
  expect(unresolved).toEqual([
    { start: at, end: at + "al@example.org".length, entityType: "EMAIL" },
  ]);
});

test("a PDF review with no conflicts sets nothing aside", async () => {
  await env.host.create("correct horse", null, true);

  const { findings, unresolved } = await env.host.pdfReview(
    TEXT,
    DEFAULT_SETTINGS,
  );

  expect(findings).toHaveLength(2);
  expect(unresolved).toEqual([]);
});

test("a PDF preview accepts findings once conflicting ones are set aside", async () => {
  await env.host.create("correct horse", null, true);
  conflictOnReviewOf(["al@example.org"]);
  const { findings } = await env.host.pdfReview(TEXT, DEFAULT_SETTINGS);

  const preview = await env.host.pdfPreview(
    [{ id: "0", text: TEXT, policyVersion: "policy", findings }],
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );

  expect(preview.chunks[0].text).toContain("al@example.org");
  expect(preview.chunks[0].text).not.toContain("jane@example.com");
});

test("one-time manual ranges bypass recall and suppress covered reversible choices before saving", async () => {
  await env.host.create("correct horse", null, true);
  const commit = vi.spyOn(env.owner, "commit");
  const text = "16 Garden Road";
  const numeric = {
    id: "p0:0",
    text,
    policyVersion: "policy",
    findings: (await env.host.pdfReview(text, DEFAULT_SETTINGS)).findings,
    manual: [{ id: "p0:0/a", start: 0, end: 2, original: "16" }],
  };
  const first = await env.host.pdfPreview(
    [numeric],
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(first.chunks[0].text).toBe("[CUSTOM] Garden Road");
  await env.host.pdfApply(
    first.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(commit).not.toHaveBeenCalled();
  expect(env.workspace.recall("$16.22").findings).toEqual([]);
  const [source] = await pdfChunksForTest();
  const original = "Email jane@example.com";
  const chunk = {
    ...source,
    id: "p0:0",
    manual: [{ id: "p0:0/b", start: 0, end: original.length, original }],
  };
  chunk.findings[1].action = "replace";
  const preview = await env.host.pdfPreview(
    [chunk],
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(preview.chunks[0].text).toMatch(/^\[CUSTOM\] and redact \[\[EMAIL_/);
  expect(commit).not.toHaveBeenCalled();
  await env.host.pdfApply(
    preview.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(commit).toHaveBeenCalledOnce();
  expect(env.host.restore(preview.chunks[0].text).text).toBe(
    "[CUSTOM] and redact al@example.org.",
  );
  expect(env.workspace.recall(original).findings).toEqual([]);
});

test("manual masking honors a one-time request despite a saved exception", async () => {
  const routing = await createVault(env);
  await env.host.allowValue("EMAIL", "jane@example.com");
  const text = "jane@example.com";
  const findings = (await env.host.pdfReview(text, DEFAULT_SETTINGS)).findings;
  expect(findings).toEqual([]);
  const chunk = {
    text,
    id: "p0:0",
    policyVersion: "policy",
    findings,
    manual: [{ id: "p0:0/c", start: 0, end: text.length, original: text }],
  };
  const before = env.workspace.head();
  const preview = await env.host.pdfPreview(
    [chunk],
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(preview.chunks[0].text).toBe("[CUSTOM]");
  env.host.pdfCancel(preview.previewId);
  await expect(
    env.host.pdfApply(preview.previewId, PDF_DRAFT, DEFAULT_SETTINGS, "policy"),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
  const again = await env.host.pdfPreview(
    [chunk],
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  await env.host.pdfApply(
    again.previewId,
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );
  expect(env.workspace.head()).toEqual(before);
  expect(env.host.status(routing).notSensitive).toEqual([
    { entityType: "EMAIL", value: text },
  ]);
});

test("unsupported scopes reject a manual reversible preview before preparing any mapping", async () => {
  await env.host.create("correct horse", null, true);
  const batch = vi.spyOn(env.owner, "prepareBatch");
  const text = "🙂 Netflix Monthly $17.99";
  const manual = {
    id: "p0:0/a",
    action: "replace" as const,
    start: 3,
    end: 18,
    original: "Netflix Monthly",
  };
  const { manualFinding } = await import("./pdf-reversible");
  expect(manualFinding(text, manual).range).toMatchObject({
    start: 5,
    end: 20,
  });
  expect(env.host.manualAvailable()).toBe(false);
  await expect(
    env.host.pdfPreview(
      [
        {
          id: "p0:0",
          text,
          manual: [manual],
          findings: [],
          policyVersion: "p",
        },
      ],
      PDF_DRAFT,
      DEFAULT_SETTINGS,
      "p",
    ),
  ).rejects.toMatchObject({ code: "pdf_review_expired" });
  expect(batch).not.toHaveBeenCalled();
  expect(env.workspace.recall(text).findings).toEqual([]);
});

test("PDF review fails if the vault locks while scanning", async () => {
  const routing = await createVault(env);
  const release = holdScans(env);
  const pending = env.host.pdfReview(TEXT, DEFAULT_SETTINGS);

  await env.host.lock(routing);
  release();
  await expect(pending).rejects.toMatchObject({ code: "vault_unavailable" });
});

test("PDF preview discards an open chat review", async () => {
  const routing = await createVault(env);
  await env.host.preview(TEXT, DEFAULT_SETTINGS, 7, 1, "policy");
  expect(env.host.status(routing).review).not.toBeNull();
  const discardsBefore = env.owner.discards;

  await env.host.pdfPreview(
    await pdfChunksForTest(),
    PDF_DRAFT,
    DEFAULT_SETTINGS,
    "policy",
  );

  expect(env.owner.discards).toBe(discardsBefore + 1);
  expect(env.host.status(routing).review).toBeNull();
});
