/**
 * Bundle the extension into dist/, ready for "Load unpacked", and the local
 * test page into harness/. Pass --output-root <dir> to write into another
 * directory without touching the local dist/.
 *
 * Usage: node build.mjs [--watch] [--output-root <dir>]
 */

import { context } from "esbuild";
import { buildPdf } from "./build-pdf.mjs";
import { buildRampart } from "./build-rampart.mjs";
import { cpSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";

const watch = process.argv.includes("--watch");
const outputFlag = process.argv.indexOf("--output-root");
const outputRoot = outputFlag < 0 ? "." : process.argv[outputFlag + 1];
if (!outputRoot || outputRoot.startsWith("--"))
  throw new Error("--output-root needs a directory");
const output = (name) => `${outputRoot}/${name}`;
const wasm = "node_modules/@datafog/wasm/dist/datafog_wasm_bg.wasm";
// FogVault runs in its own module Worker, loaded from these files unbundled
const fogvault = "node_modules/@datafog/fogvault-browser/dist";
// Core's name and address model runs in its own module Worker and imports Core
// beside it; offscreen.js shares this same datafog_wasm_bg.wasm copy
const core = "node_modules/@datafog/wasm";
const coreFiles = ["index.js", "errors.js", "dist", "cnn"];

const onboardingReadme = path.resolve("assets/onboarding/README.md");

/**
 * Update output files without removing a possibly installed extension directory.
 *
 * @param out The output folder.
 * @param files Static files and folders to copy alongside the bundles.
 */
function prepare(out, files) {
  mkdirSync(out, { recursive: true });
  for (const file of files)
    cpSync(file, `${out}/${file}`, {
      recursive: true,
      filter: (source) => path.resolve(source) !== onboardingReadme,
    });
}

/**
 * Point bundled @datafog/wasm in offscreen.js at the shared wasm binary under
 * dist/datafog/wasm/dist/, failing the build unless the original path appears
 * exactly once.
 */
function sharedCoreWasmPlugin() {
  const from = "./dist/datafog_wasm_bg.wasm";
  const to = "./datafog/wasm/dist/datafog_wasm_bg.wasm";
  let rewritten = 0;

  return {
    name: "shared-core-wasm",
    setup(build) {
      build.onStart(() => {
        rewritten = 0;
      });
      build.onLoad(
        { filter: /[\\/]@datafog[\\/]wasm[\\/]index\.js$/ },
        (args) => {
          const source = readFileSync(args.path, "utf8");
          const parts = source.split(from);
          const count = parts.length - 1;
          rewritten += count;
          if (count !== 1) {
            return {
              errors: [
                {
                  text: `Expected ${from} once in ${args.path}, found ${count}.`,
                },
              ],
            };
          }
          return {
            contents: parts.join(to),
            loader: "js",
          };
        },
      );
      build.onEnd((result) => {
        if (result.errors.length === 0 && rewritten !== 1) {
          return {
            errors: [
              {
                text: `Expected ${from} once in offscreen bundle, rewrote ${rewritten}.`,
              },
            ],
          };
        }
        return null;
      });
    },
  };
}

// The extension's license ships with it; it also covers Core's own code
prepare(output("dist"), [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "licenses",
  "fonts",
  "assets/onboarding",
  "icons",
  "manifest.json",
  "offscreen.html",
  "options.html",
  "panel.html",
  "pdf-viewer.html",
  "pdf-viewer.css",
  "pdf-panel.css",
  "pdf-controls.css",
  "theme.css",
  "unavailable.html",
  "welcome.html",
]);
// Its licenses, under third-party/, ship with it; types aren't needed at run time
cpSync(fogvault, output("dist/fogvault"), {
  recursive: true,
  filter: (source) => !source.endsWith(".d.ts"),
});
for (const file of coreFiles) {
  cpSync(`${core}/${file}`, output(`dist/datafog/wasm/${file}`), {
    recursive: true,
    // Types aren't needed at run time
    filter: (source) => !source.endsWith(".d.ts"),
  });
}
prepare(output("harness"), ["harness.html"]);
// The local test page bundles @datafog/wasm unpatched, so it loads ./dist/datafog_wasm_bg.wasm
mkdirSync(output("harness/dist"), { recursive: true });
cpSync(wasm, output("harness/dist/datafog_wasm_bg.wasm"));
await Promise.all([buildPdf(output("dist")), buildRampart(output("dist"))]);

const common = {
  define: {
    DATAFOG_EXPLICIT_RULES: String(process.argv.includes("--explicit-rules")),
    DATAFOG_SCOPED_RESTORATION: String(
      process.argv.includes("--scoped-restoration"),
    ),
  },
  bundle: true,
  target: "chrome120",
  logLevel: "info",
};
const builds = await Promise.all([
  context({
    ...common,
    entryPoints: ["src/pdf-viewer.ts"],
    outfile: output("dist/pdf-viewer.js"),
    format: "iife",
  }),
  // manifest.json registers the service worker with type: "module"
  context({
    ...common,
    entryPoints: ["src/background.ts"],
    outfile: output("dist/background.js"),
    format: "esm",
  }),
  // Module script so import.meta.url resolves ./datafog/wasm/dist/datafog_wasm_bg.wasm
  context({
    ...common,
    entryPoints: ["src/offscreen.ts"],
    outfile: output("dist/offscreen.js"),
    format: "esm",
    plugins: [sharedCoreWasmPlugin()],
  }),
  context({
    ...common,
    entryPoints: ["src/content.ts"],
    outfile: output("dist/content.js"),
    format: "iife",
  }),
  context({
    ...common,
    entryPoints: ["src/options.ts"],
    outfile: output("dist/options.js"),
    format: "iife",
  }),
  context({
    ...common,
    entryPoints: ["src/panel.ts"],
    outfile: output("dist/panel.js"),
    format: "iife",
  }),
  context({
    ...common,
    entryPoints: ["src/unavailable.ts"],
    outfile: output("dist/unavailable.js"),
    format: "iife",
  }),
  context({
    ...common,
    entryPoints: ["src/welcome.ts"],
    outfile: output("dist/welcome.js"),
    format: "iife",
  }),
  context({
    ...common,
    entryPoints: ["src/harness.ts"],
    outfile: output("harness/harness.js"),
    format: "esm",
  }),
]);

if (watch) {
  await Promise.all(builds.map((build) => build.watch()));
} else {
  await Promise.all(builds.map((build) => build.rebuild()));
  await Promise.all(builds.map((build) => build.dispose()));
}
