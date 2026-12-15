/**
 * Zip the built extension in dist/ as
 * release/datafog-<display-version>.zip. Run `npm run build` first; `npm run package`
 * does both. Needs the `zip` command, as on macOS and Linux.
 *
 * Use DATAFOG_RELEASE=1 npm run package for a clean Store ZIP.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { archiveVersion } from "./build-version.mjs";

const version = archiveVersion(
  JSON.parse(readFileSync("dist/manifest.json", "utf8")),
  process.env.DATAFOG_RELEASE === "1",
);
// Required notices must ship with every copy of the extension.
for (const notice of [
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "licenses/lucide-LICENSE.txt",
  "fonts/OFL.txt",
  "PDF_NOTICES.md",
  "licenses/rampart/LICENSE",
]) {
  if (!existsSync(`dist/${notice}`))
    throw new Error(`dist/${notice} is missing.`);
}
const out = path.resolve("release", `datafog-${version}.zip`);

mkdirSync("release", { recursive: true });
rmSync(out, { force: true });
// From inside dist/, so manifest.json sits at the zip's root as the store
// requires; -X leaves out file owners and other extra attributes
execFileSync("zip", ["-r", "-X", "-q", out, "."], {
  cwd: "dist",
  stdio: "inherit",
});
if (!existsSync(out)) throw new Error(`Packaging didn't create ${out}.`);
console.log(`Packaged ${path.relative(process.cwd(), out)}`);
