import { expect, test } from "vitest";

import type { PdfFinding, ReviewItem } from "./messages";
import { MaskOnly, MaskOnlyPdf } from "./mask-only";

const text = "a@b.co and c@d.co";
const found: ReviewItem[] = [
  {
    start: 0,
    end: 6,
    original: "a@b.co",
    entityType: "EMAIL",
    marker: "[EMAIL]",
    action: "redact",
  },
  {
    start: 11,
    end: 17,
    original: "c@d.co",
    entityType: "EMAIL",
    marker: "[EMAIL]",
    action: "redact",
  },
];

test("masks every value not left out, and saves nothing", () => {
  const review = new MaskOnly();
  const { previewId } = review.preview(text, found, 1, "v");
  const chosen = review.select(text, 1, previewId!, "v", [
    { start: 0, end: 6 },
  ]);
  expect(chosen.findings.map((item) => item.action)).toEqual([
    "keep",
    "redact",
  ]);
  expect(review.apply(text, 1, chosen.previewId, "v")).toEqual({
    text: "a@b.co and [EMAIL]",
    edits: [{ start: 11, end: 17, replacement: "[EMAIL]" }],
    applied: true,
    replaced: 0,
    redacted: 1,
    saved: false,
  });
});

test("a preview is used once, and only for its draft, tab, and settings", () => {
  const review = new MaskOnly();
  const { previewId } = review.preview(text, found, 1, "v");
  for (const [draft, tab, version] of [
    [`${text}!`, 1, "v"],
    [text, 2, "v"],
    [text, 1, "w"],
  ] as const)
    expect(() => review.apply(draft, tab, previewId!, version)).toThrow(
      expect.objectContaining({ code: "preview_expired" }),
    );
  review.apply(text, 1, previewId!, "v");
  expect(() => review.apply(text, 1, previewId!, "v")).toThrow(
    expect.objectContaining({ code: "preview_expired" }),
  );
});

test("refuses places that aren't values, and an Apply with every value left out", () => {
  const review = new MaskOnly();
  const { previewId } = review.preview(text, found, 1, "v");
  expect(() =>
    review.select(text, 1, previewId!, "v", [{ start: 1, end: 6 }]),
  ).toThrow(expect.objectContaining({ code: "selection_invalid" }));
  const none = review.select(text, 1, previewId!, "v", [
    { start: 0, end: 6 },
    { start: 11, end: 17 },
  ]);
  expect(() => review.apply(text, 1, none.previewId, "v")).toThrow(
    expect.objectContaining({ code: "nothing_found" }),
  );
});

test("nothing found gives no preview to choose from", () => {
  expect(new MaskOnly().preview(text, [], 1, "v")).toEqual({ findings: [] });
});

test("sorts edits before applying even if findings are out of order", () => {
  const review = new MaskOnly();
  const { previewId } = review.preview(text, [found[1], found[0]], 1, "v");
  expect(review.apply(text, 1, previewId!, "v")).toEqual({
    text: "[EMAIL] and [EMAIL]",
    edits: [
      { start: 0, end: 6, replacement: "[EMAIL]" },
      { start: 11, end: 17, replacement: "[EMAIL]" },
    ],
    applied: true,
    replaced: 0,
    redacted: 2,
    saved: false,
  });
});

const draft = {
  tabId: 1,
  url: "https://chatgpt.com/",
  text: "",
  revision: 1,
  documentId: "doc",
};

/**
 * A PDF part with the given choices for its two values.
 *
 * @param first The first value's action.
 * @param second The second value's action.
 * @returns The part.
 */
function part(
  first: PdfFinding["action"],
  second: PdfFinding["action"],
): {
  id: string;
  text: string;
  policyVersion: string;
  findings: PdfFinding[];
} {
  return {
    id: "c1",
    text,
    policyVersion: "v",
    findings: found.map((item, index) => ({
      start: item.start!,
      end: item.end!,
      original: item.original,
      entityType: item.entityType,
      action: index === 0 ? first : second,
    })),
  };
}

test("a PDF review masks every value not left out, once", () => {
  const review = new MaskOnlyPdf();
  const shown = review.preview([part("keep", "redact")], [found], draft, "v");
  expect(shown.chunks).toEqual([
    {
      id: "c1",
      text: "a@b.co and [EMAIL]",
      edits: [{ start: 11, end: 17, replacement: "[EMAIL]" }],
    },
  ]);
  expect(review.apply(shown.previewId, draft, "v")).toEqual({
    ...shown,
    saved: false,
  });
  expect(() => review.apply(shown.previewId, draft, "v")).toThrow(
    expect.objectContaining({ code: "pdf_review_expired" }),
  );
});

test("a PDF review can't reversibly mask, or use values that weren't found", () => {
  const review = new MaskOnlyPdf();
  expect(() =>
    review.preview([part("replace", "redact")], [found], draft, "v"),
  ).toThrow(expect.objectContaining({ code: "pdf_review_expired" }));
  expect(() =>
    review.preview([part("redact", "redact")], [found.slice(1)], draft, "v"),
  ).toThrow(expect.objectContaining({ code: "pdf_review_expired" }));
  expect(() =>
    review.preview([part("redact", "redact")], [found], draft, "other"),
  ).toThrow(expect.objectContaining({ code: "pdf_review_expired" }));
});

test("a PDF review's preview is only for its draft, and can be cancelled", () => {
  const review = new MaskOnlyPdf();
  const shown = review.preview([part("redact", "redact")], [found], draft, "v");
  expect(() =>
    review.apply(shown.previewId, { ...draft, revision: 2 }, "v"),
  ).toThrow(expect.objectContaining({ code: "pdf_review_expired" }));
  review.cancel("another");
  review.cancel(shown.previewId);
  expect(() => review.apply(shown.previewId, draft, "v")).toThrow(
    expect.objectContaining({ code: "pdf_review_expired" }),
  );
});

test("fallback rejects a reversible manual selection instead of redacting it", () => {
  const chunk = part("keep", "keep");
  expect(() =>
    new MaskOnlyPdf().preview(
      [
        {
          ...chunk,
          manual: [
            {
              id: "c1/a",
              action: "replace",
              start: 0,
              end: 6,
              original: text.slice(0, 6),
            },
          ],
        },
      ],
      [found],
      draft,
      "v",
    ),
  ).toThrow(expect.objectContaining({ code: "pdf_review_expired" }));
});
