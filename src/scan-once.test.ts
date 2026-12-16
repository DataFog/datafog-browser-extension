/**
 * A scan is shared only for the same text, types and phrases, until cleared.
 */

import { beforeEach, expect, test, vi } from "vitest";

import type { Scanner } from "./detect";
import { ScanOnce } from "./scan-once";

const scanner = vi.fn<Scanner>(async () => []);
let once: ScanOnce;

beforeEach(() => {
  scanner.mockClear();
  once = new ScanOnce(scanner);
});

test("shares one scan, even while it's still running", async () => {
  const first = once.scan("Ann", ["PERSON"], ["Acme"]);
  const second = once.scan("Ann", ["PERSON"], ["Acme"]);
  expect(await second).toBe(await first);
  expect(scanner).toHaveBeenCalledOnce();
  expect(scanner).toHaveBeenCalledWith("Ann", ["PERSON"], ["Acme"]);
});

test("scans again for different text, types or phrases", async () => {
  await once.scan("Ann", ["PERSON"]);
  await once.scan("Bob", ["PERSON"]);
  await once.scan("Bob", ["PERSON", "EMAIL"]);
  await once.scan("Bob", ["PERSON", "EMAIL"], ["Acme"]);
  expect(scanner).toHaveBeenCalledTimes(4);
});

test("scans again once cleared", async () => {
  await once.scan("Ann", ["PERSON"]);
  once.clear();
  await once.scan("Ann", ["PERSON"]);
  expect(scanner).toHaveBeenCalledTimes(2);
});
