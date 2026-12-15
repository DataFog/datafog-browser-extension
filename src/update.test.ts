import { expect, test } from "vitest";
import { newerVersion } from "./update";

test.each([
  ["1.10.0", "1.9.1", true],
  ["1.4.0.1", "1.4", true],
  ["2", "1.999.0", true],
  ["1.4", "1.4.0", false],
  ["1.3.0", "1.4.0", false],
  ["1.4.1", "2", false],
  ["1..4", "1.3.0", false],
  ["1.4.0-beta", "1.3.0", false],
  [null, "1.3.0", false],
  ["1.4.0", undefined, false],
] as const)("compares %s against %s", (candidate, running, expected) => {
  expect(newerVersion(candidate, running)).toBe(expected);
});
