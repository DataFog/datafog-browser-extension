import { existsSync } from "node:fs";
import { build } from "esbuild";
import { expect, test } from "vitest";
import { affectsInlineTiming } from "./inline-timing-paths.mjs";

test("measures a change to any file the chat page loads", async () => {
  const { metafile } = await build({
    entryPoints: ["src/content.ts"],
    bundle: true,
    metafile: true,
    write: false,
    logLevel: "silent",
  });
  const files = Object.keys(metafile.inputs).filter(
    (file) => !file.startsWith("node_modules/"),
  );
  expect(files).toContain("src/content.ts");
  // Add a file listed here to scripts/inline-timing-paths.mjs
  expect(files.filter((file) => !affectsInlineTiming([file]))).toEqual([]);
});

test("measures changes to the build and the benchmark", () => {
  for (const file of [
    ".github/workflows/ci.yml",
    "package-lock.json",
    "e2e/inline-latency.spec.ts",
    "scripts/inline-benchmark.mjs",
    "tsconfig.json",
  ]) {
    expect(existsSync(file)).toBe(true);
    expect(affectsInlineTiming(["README.md", file])).toBe(true);
  }
});

test("skips changes that can't slow the chat box", () => {
  expect(
    affectsInlineTiming([
      "",
      "CHANGELOG.md",
      "docs/scoped.md",
      "src/content.test.ts",
      "src/offscreen.ts",
      "src/pdf-panel.ts",
      "src/rampart-worker.ts",
    ]),
  ).toBe(false);
});
