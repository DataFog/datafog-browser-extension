import { expect, test } from "vitest";

import type { ReviewItem } from "./messages";
import { MaskOnly } from "./mask-only";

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
