// Which changes can affect how fast typing and inline review are in the chat
// box, so CI measures only the pull requests that make one.
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

// Everything src/content.ts bundles. The test fails if one is missing.
const page = [
  "answer-copy",
  "badge",
  "badge-preview",
  "badge-styles",
  "content",
  "editor-edits",
  "icons",
  "inline-controls",
  "inline-highlights",
  "inline-review",
  "inline-selection",
  "inline-tooltip",
  "logo",
  "mask-controls",
  "messages",
  "notices",
  "originals",
  "page",
  "scoped-restoration",
  "settings",
  "single",
  "site",
  "theme",
  "tokens",
  "update",
  "usage-errors",
  "usage-events",
].map((name) => `src/${name}.ts`);

// How the extension is built and loaded, and the benchmark itself
const setup = [
  ".github/workflows/ci.yml",
  ".nvmrc",
  "build.mjs",
  "e2e/browser-context.ts",
  "e2e/extension-installation.ts",
  "e2e/fixtures.ts",
  "e2e/inline-latency.spec.ts",
  "manifest.json",
  "package-lock.json",
  "package.json",
  "playwright.config.ts",
  "scripts/inline-benchmark-report.mjs",
  "scripts/inline-benchmark.mjs",
  "scripts/inline-timing-paths.mjs",
  // esbuild reads it, so it can change the JavaScript that ships
  "tsconfig.json",
];

const measured = new Set([...page, ...setup]);

/**
 * Whether any changed file can affect the inline timing.
 *
 * @param {string[]} files Changed paths, from the repository root.
 * @returns {boolean} True if the timing should be measured.
 */
export function affectsInlineTiming(files) {
  return files.some((file) => measured.has(file));
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  console.log(affectsInlineTiming(readFileSync(0, "utf8").split("\n")));
}
