// @vitest-environment happy-dom
import { afterEach, expect, test, vi } from "vitest";
import { InlineReview } from "./inline-review";
import { InlineControls } from "./inline-controls";
import { InlineHighlights } from "./inline-highlights";
import type { ScanResponse } from "./messages";

let review: InlineReview;
afterEach(() => {
  review.destroy();
  vi.useRealTimers();
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

function session(count = 3) {
  vi.useFakeTimers();
  const editor = document.createElement("textarea");
  document.body.append(editor);
  const items = Array.from({ length: count }, (_, i) => ({
    start: i * 5,
    end: i * 5 + 4,
    original: "Maya",
    entityType: "PERSON",
    marker: "[[PERSON_ABCDEF]]",
  }));
  editor.value = items.map((item) => item.original).join(" ");
  editor.setSelectionRange(0, 0);
  const draft = {
    editor,
    text: editor.value,
    items,
    previewId: "initial",
    maskOnly: false,
    phrases: [],
    policyVersion: "policy",
  };
  let finish!: (response: ScanResponse) => void;
  const pending = new Promise<ScanResponse>((resolve) => {
    finish = resolve;
  });
  const preview = vi.fn(() => pending);
  const commit = vi.fn(async () => []);
  const rescan = vi.fn(async () => {});
  const controls = vi.spyOn(InlineControls.prototype, "render");
  const highlights = vi.spyOn(InlineHighlights.prototype, "render");
  review = new InlineReview({
    current: () => draft,
    begin: vi.fn(),
    end: vi.fn(),
    preview,
    nextSeq: () => 1,
    commit,
    rescan,
    undo: vi.fn(),
    flag: vi.fn(),
  });
  const response: ScanResponse = {
    seq: 1,
    enabled: true,
    previewId: "partial",
    counts: { PERSON: count },
    blockSends: true,
    policyVersion: draft.policyVersion,
    findings: items.map((item, i) =>
      i === 0
        ? { ...item, action: "redact", marker: "[PERSON]" }
        : { ...item, action: "keep", marker: "", kept: true },
    ),
  };
  return { controls, highlights, preview, commit, rescan, finish, response };
}

function press(key: string) {
  expect(review.key(new KeyboardEvent("keydown", { key }))).toBe(true);
}

test("a long review stages decisions instantly, reserving only once on Enter", async () => {
  const { controls, highlights, preview, commit, finish, response } =
    session(185);
  review.start();
  expect(controls).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: undefined, count: 0 }),
  );
  press("m");
  press("r");
  press(" ");
  expect(
    highlights.mock.lastCall![2].slice(0, 4).map((item) => item.preview),
  ).toEqual(["[[PERSON_••••••]]", "[PERSON]", "Maya", undefined]);
  expect(controls).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: undefined, count: 2, index: 3 }),
  );
  press("Tab");
  review.start(0);
  expect(controls).toHaveBeenLastCalledWith(
    expect.objectContaining({ action: "replace" }),
  );
  press("r");
  press(" ");
  expect(preview).not.toHaveBeenCalled();
  press("Enter");
  press("Enter");
  press("m");
  expect(preview).toHaveBeenCalledOnce();
  expect(preview).toHaveBeenCalledWith(
    expect.objectContaining({
      previewOnly: true,
      previewId: "initial",
      redact: [{ start: 0, end: 4 }],
      keep: response
        .findings!.slice(1)
        .map(({ start, end }) => ({ start, end })),
    }),
  );
  expect(commit).not.toHaveBeenCalled();
  finish(response);
  await vi.advanceTimersByTimeAsync(0);
  expect(commit).toHaveBeenCalledOnce();
  expect(commit).toHaveBeenCalledWith(
    expect.objectContaining({
      previewId: "partial",
      items: response.findings,
      kept: [
        { start: 5, end: 9 },
        { start: 10, end: 14 },
      ],
    }),
  );
  expect(controls).toHaveBeenLastCalledWith({
    kind: "done",
    protected: 1,
    kept: 2,
  });
});

test.each([
  "Escape",
  "unexpected edits",
  "changed policy",
  "missing marker",
  "different type",
])("deferred reservation cannot commit after %s", async (reason) => {
  const { preview, commit, rescan, finish, response } = session();
  review.start();
  press("r");
  press("Enter");
  expect(preview).toHaveBeenCalledOnce();
  if (reason === "Escape") press("Escape");
  if (reason === "unexpected edits")
    Object.assign(response.findings![1], {
      kept: false,
      action: "replace",
      marker: "[[PERSON_ABCDEF]]",
    });
  if (reason === "changed policy") response.policyVersion = "new";
  if (reason === "missing marker") response.findings![0].marker = "";
  if (reason === "different type") response.findings![0].entityType = "EMAIL";
  finish(response);
  await vi.advanceTimersByTimeAsync(0);
  expect(review.active).toBe(false);
  expect(commit).not.toHaveBeenCalled();
  expect(rescan).toHaveBeenCalledOnce();
});
