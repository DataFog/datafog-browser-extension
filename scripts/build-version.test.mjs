import { expect, test } from "vitest";
import { archiveVersion, buildManifest } from "./build-version.mjs";

const source = Object.freeze({ name: "datafog", version: "1.4.0" });

test("only the display version and development ZIP name include the commit", () => {
  const built = buildManifest(source, false, "acae245");
  expect(built).toEqual({ ...source, version_name: "1.4.0-dev.acae245" });
  expect(archiveVersion(built, false)).toBe("1.4.0-dev.acae245");
  expect(archiveVersion(buildManifest(source, false, "local"), false)).toBe(
    "1.4.0-dev.local",
  );
});

test("release builds and archives retain the clean source version", () => {
  const built = buildManifest(source, true, "acae245");
  expect(built).toEqual(source);
  expect(archiveVersion(built, true)).toBe("1.4.0");
  expect(() => buildManifest({ ...source, version_name: "dev" }, true)).toThrow(
    /source manifest/,
  );
});

test("packaging refuses a stale or mislabeled build", () => {
  expect(() => archiveVersion(source, false)).toThrow(/Rebuild/);
  expect(() =>
    archiveVersion(buildManifest(source, false, "acae245"), true),
  ).toThrow(/cannot be released/);
  for (const label of [
    "1.3.0-dev.acae245",
    "1.4.0-dev.",
    "1.4.0-dev.acae245/other",
  ]) {
    expect(() =>
      archiveVersion({ ...source, version_name: label }, false),
    ).toThrow(/Rebuild/);
  }
});
