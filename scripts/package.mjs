/**
 * Build the extension into a fresh temporary directory, zip its dist/ for
 * the Chrome Web Store as release/datafog-<version>.zip, verify the finished
 * zip, and remove the temporary directory. Leaves any local dist/ untouched.
 * Needs the `zip` and `unzip` commands, as on macOS and Linux.
 *
 * Usage: node scripts/package.mjs
 */

import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/** Required extension files and legal notices that must ship in every zip. */
export const REQUIRED_ENTRIES = [
  "manifest.json",
  "panel.js",
  "whats-new.css",
  "LICENSE",
  "THIRD_PARTY_NOTICES.md",
  "licenses/lucide-LICENSE.txt",
  "fonts/OFL.txt",
  "PDF_NOTICES.md",
  "licenses/rampart/LICENSE",
  "licenses/liteparse/README.md",
  "fogvault/third-party/README.md",
];

/** Single shared Core WebAssembly binary shipped in the extension zip. */
export const CORE_WASM_ENTRY = "datafog/wasm/dist/datafog_wasm_bg.wasm";

/**
 * List the file paths inside a zip archive.
 *
 * @param archive Path to the zip file.
 * @returns Normalized archive entry names.
 */
export function listArchiveEntries(archive) {
  return execFileSync("unzip", ["-Z1", archive], { encoding: "utf8" })
    .split(/\r?\n/)
    .filter(Boolean);
}

/**
 * Verify that the finished zip holds all required notices, ships a single
 * Core WebAssembly binary at the shared path, and omits dev files.
 *
 * @param entries File paths inside the finished zip.
 */
export function verifyArchiveEntries(entries) {
  const present = new Set(entries);
  for (const required of REQUIRED_ENTRIES) {
    if (!present.has(required))
      throw new Error(`Archive is missing required file: ${required}`);
  }
  const coreWasmFiles = entries.filter(
    (entry) => path.posix.basename(entry) === "datafog_wasm_bg.wasm",
  );
  if (coreWasmFiles.length !== 1 || coreWasmFiles[0] !== CORE_WASM_ENTRY)
    throw new Error(
      `Archive must contain exactly one datafog_wasm_bg.wasm at ${CORE_WASM_ENTRY}, found: ${coreWasmFiles.join(", ") || "none"}`,
    );
  const typeFiles = entries.filter((entry) => entry.endsWith(".d.ts"));
  if (typeFiles.length)
    throw new Error(
      `Archive contains TypeScript declaration files: ${typeFiles.join(", ")}`,
    );
  if (present.has("assets/onboarding/README.md"))
    throw new Error("Archive contains assets/onboarding/README.md.");
}

/**
 * Code that isn't in the package: a CDN that serves scripts, or the web
 * address of a script or WebAssembly file.
 */
const REMOTE_CODE =
  /https?:\/\/(?:[\w.-]*(?:jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|esm\.sh|esm\.run|skypack\.dev|jspm\.io)\b|[^\s"'`<>()]+\.(?:m?js|wasm)(?=["'`?#\s<>)]|$))/i;

/**
 * Check that no script or page refers to remotely hosted code. The Chrome Web
 * Store rejects it even when it never runs.
 *
 * @param dist The built extension's directory.
 * @throws When a file refers to remote code.
 */
export function verifyNoRemoteCode(dist) {
  for (const name of readdirSync(dist, { recursive: true, encoding: "utf8" })) {
    if (!/\.(?:m?js|html)$/.test(name)) continue;
    const match = REMOTE_CODE.exec(readFileSync(path.join(dist, name), "utf8"));
    if (match)
      throw new Error(`${name} refers to remotely hosted code: ${match[0]}`);
  }
}

/**
 * List and verify the finished zip, removing it before rethrowing if either
 * step fails so release/ never keeps an unverified archive.
 *
 * @param archive Path to the zip file.
 * @param list Archive listing function.
 */
export function verifyArchive(archive, list = listArchiveEntries) {
  try {
    verifyArchiveEntries(list(archive));
  } catch (error) {
    rmSync(archive, { force: true });
    throw error;
  }
}

/**
 * Build into an isolated temporary root, package release/datafog-<version>.zip,
 * and verify the finished archive before removing the temporary root.
 *
 * @returns Absolute path to the created zip archive.
 */
export function packageExtension() {
  const stage = mkdtempSync(path.join(tmpdir(), "datafog-package-"));
  try {
    execFileSync(process.execPath, ["build.mjs", "--output-root", stage], {
      stdio: "inherit",
    });
    const dist = path.join(stage, "dist");
    verifyNoRemoteCode(dist);
    const { version } = JSON.parse(
      readFileSync(path.join(dist, "manifest.json"), "utf8"),
    );
    const out = path.resolve("release", `datafog-${version}.zip`);

    mkdirSync("release", { recursive: true });
    rmSync(out, { force: true });
    // From inside dist/, so manifest.json sits at the zip's root as the store
    // requires; -X leaves out file owners and other extra attributes
    execFileSync("zip", ["-r", "-X", "-q", out, "."], {
      cwd: dist,
      stdio: "inherit",
    });
    if (!existsSync(out)) throw new Error(`Packaging didn't create ${out}.`);
    verifyArchive(out);
    console.log(`Packaged ${path.relative(process.cwd(), out)}`);
    return out;
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  packageExtension();
}
