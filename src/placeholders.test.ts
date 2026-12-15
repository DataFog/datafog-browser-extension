import { expect, test, vi } from "vitest";

import { prepareAround } from "./placeholders";

function issue(start: number, end: number, inputIndex?: number): Error {
  return Object.assign(new Error("invalid_marker"), {
    code: "placeholder.invalid",
    inputIndex,
    markerIssues: [{ utf16Range: { start, end } }],
  });
}

test("hides each rejected placeholder in its own text, at the same length", () => {
  const prepare = vi
    .fn((texts: string[]) => texts)
    .mockImplementationOnce(() => {
      throw issue(0, 7, 1);
    })
    .mockImplementationOnce(() => {
      throw issue(2, 9, 0);
    });
  expect(prepareAround(["a [[X_Y]]", "[[X_Y]] b"], prepare)).toEqual([
    "a ~~~~~~~",
    "~~~~~~~ b",
  ]);
});

test("passes on other failures, and one that hiding can't fix", () => {
  const other = new Error("other");
  expect(() =>
    prepareAround(["a"], () => {
      throw other;
    }),
  ).toThrow(other);
  const stuck = vi.fn(() => {
    throw issue(0, 7);
  });
  expect(() => prepareAround(["[[X_Y]]"], stuck)).toThrow("invalid_marker");
  expect(stuck).toHaveBeenCalledTimes(2);
});
