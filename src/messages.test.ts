/**
 * Failures reduce to a code that can be shown and reported, never to text.
 */

import { expect, test } from "vitest";

import { coded, codeOf, toError } from "./messages";

test("reports a Core error's catalog code with its specific failure", () => {
  const error = Object.assign(new Error("The findings overlap."), {
    code: "review.overlapping_findings",
    detail: "review_conflict",
  });

  expect(codeOf(error)).toBe("review.overlapping_findings (review_conflict)");
  expect(toError(error)).toEqual({
    error: "review.overlapping_findings (review_conflict)",
  });
});

test("reports the extension's own codes unchanged", () => {
  expect(codeOf({ code: "vault_unavailable" })).toBe("vault_unavailable");
  expect(codeOf({ code: "vault_locked", detail: "vault_locked" })).toBe(
    "vault_locked",
  );
});

test("reports a generic code for anything without one", () => {
  expect(codeOf(new Error("jane@example.com"))).toBe("datafog_failed");
  expect(codeOf({ code: 7 })).toBe("datafog_failed");
  expect(codeOf("review_conflict")).toBe("datafog_failed");
  expect(codeOf(null)).toBe("datafog_failed");
});

test("coded builds an Error carrying only the given code", () => {
  const error = coded("vault_locked");
  expect(error).toBeInstanceOf(Error);
  expect(error.message).toBe("vault_locked");
  expect(error.code).toBe("vault_locked");
  expect(codeOf(error)).toBe("vault_locked");
  expect(toError(error)).toEqual({ error: "vault_locked" });
});
