import { readFileSync } from "node:fs";
import { check } from "prettier";
import { test, expect } from "vitest";
import { releaseFiles } from "./release-files.mjs";
import { changelogSection } from "./check-release.mjs";

const date = "2026-12-14";
const note = "src/feature-release.json";
const pending = "next-feature.json";
const schema = "src/usage-schema.ts";
const log = "CHANGELOG.md";
const lock = "package-lock.json";
const initial = {
  "manifest.json":
    '{\n  "version": "1.3.0",\n  "permissions": ["storage", "alarms"]\n}\n',
  "package.json": '{"version":"1.3.0"}',
  [lock]:
    '{"version":"1.3.0","packages":{"":{"version":"1.3.0"},"node_modules/a":{"version":"1.3.0"}}}',
  [log]:
    "# Changelog\n\n## [Unreleased]\n\n- Review a PDF.\n\n## [1.3.0] - 2026-12-09\n\n- Previous note.\n",
  [schema]: 'export const RELEASE_VERSIONS = ["1.3.0"] as const;\n',
  [note]: JSON.stringify({
    version: "1.4.0",
    summary: "Review a PDF.",
    clip: "upload",
    label: "Play demo",
  }),
  [pending]: "{}\n",
};
function plan(version, files = initial, day = date) {
  return releaseFiles(version, day, (path) => files[path]);
}
function next(files) {
  return {
    ...files,
    [log]: files[log].replace(
      "## [Unreleased]",
      "## [Unreleased]\n\n- Another change.",
    ),
  };
}

test("the initial minor bump keeps the exact PDF note and rolls reviewed text once", () => {
  const updated = plan("1.4.0");
  expect(updated).toEqual(plan("1.4.0"));
  const files = { ...initial, ...updated };
  expect(JSON.parse(files[note])).toMatchObject({
    version: "1.4.0",
    clip: "upload",
  });
  expect(files[schema]).toContain('["1.4.0", "1.3.0"]');
  expect(files[log]).toContain("## [Unreleased]\n\n## [1.4.0] - 2026-12-14");
  expect(changelogSection(files[log], "1.4.0")).toBe("- Review a PDF.");
  expect(files[log].match(/Review a PDF/g)).toHaveLength(1);
  expect(changelogSection(files[log], "1.3.0")).toBe("- Previous note.");
  expect(JSON.parse(files[lock]).packages["node_modules/a"].version).toBe(
    "1.3.0",
  );
  for (const path of ["manifest.json", "package.json", lock])
    expect(JSON.parse(files[path]).version).toBe("1.4.0");
  expect(JSON.parse(files[lock]).packages[""].version).toBe("1.4.0");
});

test("a patch stays quiet, and only the next feature consumes a new note", () => {
  const scheduled = {
    summary: "A new feature.",
    clip: "replace",
    label: "Watch it",
  };
  const base = next({
    ...initial,
    ...plan("1.4.0"),
    [pending]: JSON.stringify(scheduled),
  });
  const patch = { ...base, ...plan("1.4.1", base) };
  expect(JSON.parse(patch[note])).toEqual({});
  expect(JSON.parse(patch[pending])).toEqual(scheduled);
  const major = { ...patch, ...plan("2.0.0", next(patch)) };
  expect(JSON.parse(major[note])).toEqual({ version: "2.0.0", ...scheduled });
  expect(JSON.parse(major[pending])).toEqual({});
  expect(JSON.parse(plan("2.1.0", next(major))[note])).toEqual({});
});

test("rejects unreviewed releases and ambiguous inputs", () => {
  for (const v of ["1.3.0", "1.2.0", "1.4.65536", "1.04.0", "1.4.0-dev"])
    expect(() => plan(v)).toThrow(/higher/);
  expect(() => plan("1.4.0", initial, "2026-02-30")).toThrow(/date/);
  expect(() => plan("1.4.0", { ...initial, [lock]: "{}" })).toThrow(
    /package-lock/,
  );
  for (const text of [
    "",
    "## [Unreleased]\n",
    "## [Unreleased]\n## [1.4.0]",
    "## [Unreleased]\n## [Unreleased]",
  ])
    expect(() => plan("1.4.0", { ...initial, [log]: text })).toThrow();
  for (const value of [
    { summary: " " },
    { summary: "test", clip: "external", label: "video" },
    { summary: "test", version: "2.0.0" },
  ])
    expect(() =>
      plan("1.4.0", { ...initial, [pending]: JSON.stringify(value) }),
    ).toThrow(/summary/);
});

test("release output stays formatted through repeated updates without dropping old versions", async () => {
  let files = initial;
  for (let minor = 4; minor <= 18; minor++) {
    const update = plan("1." + minor + ".0", files);
    if (minor === 4) {
      for (const [filepath, text] of Object.entries(update))
        if (filepath !== lock)
          expect(await check(text, { filepath }), filepath).toBe(true);
    }
    expect(
      await check(update[schema], { filepath: schema }),
      update[schema],
    ).toBe(true);
    files = next({ ...files, ...update });
  }
  expect(() => plan("2.0.0", files)).toThrow(/retire/);
});

test("the bundled feature metadata always uses an exact feature version and local assets", () => {
  const current = JSON.parse(readFileSync(note, "utf8"));
  if (!Object.keys(current).length) return;
  expect(current.version).toMatch(/^\d+\.\d+\.0$/);
  expect(current.summary.trim()).toBeTruthy();
  if (current.clip) {
    expect(current.clip).toMatch(/^(replace|copy|originals|upload)$/);
    expect(current.label.trim()).toBeTruthy();
  }
});
