/** PDF review, batch preview reservation, and commit logic for the vault host. */

import type {
  SavedWorkspaceChange,
  WorkspaceVaultPlan,
} from "@datafog/core-fogvault-browser";
import {
  transform,
  type WorkspaceFinding,
  type WorkspaceReviewResult,
} from "@datafog/wasm";

import { isolateFailures } from "./isolate";
import {
  applyEdits,
  coded,
  type PdfDraft,
  type PdfFinding,
  type PdfPreviewChunk,
  type PdfPreviewResponse,
  type RedactEdit,
  type UnresolvedSpan,
} from "./messages";
import { customEdit } from "./pdf-custom";
import { covers, validateManual } from "./pdf-manual";
import { manualCapable, manualFinding } from "./pdf-reversible";
import { prepareAround } from "./placeholders";
import { recognitionWriter } from "./recognition";
import { sameChecks, type Settings } from "./settings";
import { editsOf, spanIn, type Owner } from "./vault-shared";

/** Callbacks the PDF review coordinator needs from the vault host. */
export interface VaultPdfDeps {
  getOwner: () => Owner | null;
  findings: (text: string, settings: Settings) => Promise<WorkspaceFinding[]>;
  randomId: () => Uint8Array;
  drop: () => void;
  save: (
    owner: Owner,
    plan: WorkspaceVaultPlan,
  ) => Promise<SavedWorkspaceChange>;
}

/** Coordinates PDF read-only review and exact batch reservation on the vault. */
export class VaultPdf {
  private pdfReservation: {
    plan: WorkspaceVaultPlan;
    response: PdfPreviewResponse;
    draftKey: string;
    settings: Settings;
    replaced: number;
  } | null = null;

  constructor(private readonly deps: VaultPdfDeps) {}

  /** Discard any active PDF batch reservation. */
  drop(): void {
    this.pdfReservation?.plan.discard();
    this.pdfReservation = null;
  }

  /**
   * Read-only review that includes remembered originals without occupying
   * Core's plan slot. Findings the review won't take with the rest, such as
   * two that conflict, are set aside instead of failing the whole text.
   *
   * @param text The text.
   * @param settings The current settings.
   * @returns The reviewed findings, and where each finding set aside is.
   */
  async pdfReview(
    text: string,
    settings: Settings,
  ): Promise<{ findings: PdfFinding[]; unresolved: UnresolvedSpan[] }> {
    const owner = this.deps.getOwner();
    if (!owner || owner.closed) throw coded("vault_unavailable");
    const found = await this.deps.findings(text, settings);
    if (owner !== this.deps.getOwner() || owner.closed)
      throw coded("vault_unavailable");
    // Core selects nothing while any conflict remains, so treat one as failing
    const review = async (items: WorkspaceFinding[]) => {
      const result = owner.review({
        text,
        scannerFindings: items,
        userSelections: [],
      });
      if (result.conflicts.length) throw coded("pdf_conflicting_findings");
      return result;
    };
    const { result, failed } = await isolateFailures(found, review);
    return {
      findings: this.pdfFindings(text, result),
      unresolved: failed.map((item) => spanIn(text, item)),
    };
  }

  /**
   * The findings a PDF review selected.
   *
   * @param text The reviewed text.
   * @param review The review.
   * @returns Each selected finding, placed in UTF-16 units.
   */
  private pdfFindings(
    text: string,
    review: WorkspaceReviewResult,
  ): PdfFinding[] {
    return review.candidates
      .filter((item) => item.selected)
      .map((item) => ({
        start: item.utf16Range.start,
        end: item.utf16Range.end,
        original: text.slice(item.utf16Range.start, item.utf16Range.end),
        entityType: item.finding.entityType,
        action: "replace",
      }));
  }

  private reserveManual(
    owner: Owner,
    inputs: Parameters<Owner["prepareBatch"]>[0],
  ) {
    if (!manualCapable(owner)) throw coded("pdf_review_expired");
    return owner.prepareRestoreOnlyBatch(inputs, this.deps.randomId());
  }

  /** Reserve a whole file in one Core batch; this does not commit any mapping. */
  async pdfPreview(
    chunks: PdfPreviewChunk[],
    draft: PdfDraft,
    settings: Settings,
    policyVersion: string,
  ): Promise<PdfPreviewResponse> {
    const owner = this.deps.getOwner();
    if (!owner || owner.closed) throw coded("vault_unavailable");
    if (
      !Array.isArray(chunks) ||
      !chunks.length ||
      chunks.length > 200 ||
      new Set(chunks.map((chunk) => chunk.id)).size !== chunks.length ||
      chunks.some(
        (chunk) =>
          typeof chunk.id !== "string" ||
          typeof chunk.text !== "string" ||
          chunk.text.length > 10000 ||
          chunk.policyVersion !== policyVersion,
      ) ||
      chunks.reduce((total, chunk) => total + chunk.text.length, 0) > 1_000_000
    )
      throw coded("pdf_review_expired");
    const inputs: { text: string; findings: WorkspaceFinding[] }[] = [];
    validateManual(chunks);
    const redactions: RedactEdit[][] = [];
    let replaced = 0;
    for (const chunk of chunks) {
      const authoritative = (await this.pdfReview(chunk.text, settings))
        .findings;
      if (
        !Array.isArray(chunk.findings) ||
        authoritative.length !== chunk.findings.length ||
        new Set(chunk.findings.map((item) => `${item.start}:${item.end}`))
          .size !== chunk.findings.length ||
        authoritative.some(
          (item) =>
            !chunk.findings.some(
              (chosen) =>
                chosen.start === item.start &&
                chosen.end === item.end &&
                chosen.original === item.original &&
                chosen.entityType === item.entityType &&
                ["replace", "redact", "keep"].includes(chosen.action),
            ),
        )
      )
        throw coded("pdf_review_expired");
      const manual = chunk.manual ?? [];
      const active = chunk.findings.filter(
        (f) => !manual.some((m) => covers(m, f)),
      );
      const findings = active
        .filter((item) => item.action === "replace")
        .map((item) => ({
          entityType: item.entityType,
          matchedText: item.original,
          range: {
            unit: "utf8_bytes" as const,
            start: new TextEncoder().encode(chunk.text.slice(0, item.start))
              .length,
            end: new TextEncoder().encode(chunk.text.slice(0, item.end)).length,
          },
          detectorName: "workspace-review",
        }));
      const selected = manual.filter((m) => m.action === "replace");
      if (selected.length && !manualCapable(owner))
        throw coded("pdf_review_expired");
      replaced += findings.length + selected.length;
      inputs.push({
        text: chunk.text,
        findings: [
          ...findings,
          ...selected.map((m) => manualFinding(chunk.text, m)),
        ].toSorted((a, b) => a.range.start - b.range.start),
      });
      redactions.push([
        ...manual.filter((m) => m.action !== "replace").map(customEdit),
        ...active
          .filter((item) => item.action === "redact")
          .map((item) => ({
            start: item.start,
            end: item.end,
            replacement: transform(
              item.original,
              [
                {
                  entityType: item.entityType,
                  matchedText: item.original,
                  byteRange: {
                    start: 0,
                    end: new TextEncoder().encode(item.original).length,
                  },
                  codepointRange: {
                    start: 0,
                    end: Array.from(item.original).length,
                  },
                  detectorName: "workspace-review",
                },
              ],
              { default: { strategy: "redact" } },
            ).text,
          })),
      ]);
    }
    if (owner !== this.deps.getOwner() || owner.closed)
      throw coded("vault_unavailable");
    this.deps.drop();
    const reversible = chunks.some((c) =>
      c.manual?.some((m) => m.action === "replace"),
    );
    // A reversible manual batch is already restoration-only
    const plan = prepareAround(
      inputs.map((input) => input.text),
      (texts) => {
        const safe = inputs.map((input, index) => ({
          ...input,
          text: texts[index],
        }));
        return reversible
          ? this.reserveManual(owner, safe)
          : recognitionWriter(owner).prepareBatch(safe, this.deps.randomId());
      },
    );
    try {
      const previews = plan.previews();
      if (previews.length !== chunks.length) throw coded("pdf_review_expired");
      const response: PdfPreviewResponse = {
        previewId: crypto.randomUUID(),
        policyVersion,
        chunks: previews.map((preview, index) => {
          const edits = [
            ...editsOf(preview, chunks[index].text).edits,
            ...redactions[index],
          ].toSorted((a, b) => a.start - b.start);
          return {
            id: chunks[index].id,
            text: applyEdits(chunks[index].text, edits),
            edits,
          };
        }),
      };
      this.pdfReservation = {
        plan,
        response,
        draftKey: JSON.stringify(draft),
        settings,
        replaced,
      };
      return response;
    } catch (error) {
      plan.discard();
      throw error;
    }
  }

  /** Commit the exact displayed batch; never regenerate a token at insertion. */
  async pdfApply(
    previewId: string,
    draft: PdfDraft,
    settings: Settings,
    policyVersion: string,
  ): Promise<PdfPreviewResponse & { saved: boolean }> {
    const reserved = this.pdfReservation;
    const owner = this.deps.getOwner();
    if (
      !reserved ||
      !owner ||
      owner.closed ||
      reserved.response.previewId !== previewId ||
      reserved.response.policyVersion !== policyVersion ||
      reserved.draftKey !== JSON.stringify(draft) ||
      !sameChecks(reserved.settings, settings)
    )
      throw coded("pdf_review_expired");
    this.pdfReservation = null;
    if (reserved.replaced) await this.deps.save(owner, reserved.plan);
    else reserved.plan.discard();
    return { ...reserved.response, saved: reserved.replaced > 0 };
  }

  /** An old panel cannot cancel another panel's or a paste's reservation. */
  pdfCancel(previewId: string): void {
    if (this.pdfReservation?.response.previewId !== previewId) return;
    this.pdfReservation.plan.discard();
    this.pdfReservation = null;
  }
}
