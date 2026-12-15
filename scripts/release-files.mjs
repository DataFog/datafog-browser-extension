/** Generate one release PR from a single immutable main snapshot. */
import { newerVersion } from "../src/update.ts";
import {
  checkLock,
  checkVersions,
  changelogSection,
} from "./check-release.mjs";

const json = (value) => JSON.stringify(value, null, 2) + "\n";

function validVersion(version) {
  return (
    typeof version === "string" &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(version) &&
    version.split(".").every((part) => Number(part) <= 65535)
  );
}

function rollChangelog(text, version, date) {
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(date) ||
    !Number.isFinite(Date.parse(date)) ||
    new Date(date).toISOString().slice(0, 10) !== date
  )
    throw new Error("Expected a valid YYYY-MM-DD release date.");
  const header = /^## \[Unreleased\]$/gm;
  if (text.match(header)?.length !== 1 || text.includes("## [" + version + "]"))
    throw new Error(
      "Expected one Unreleased section and no duplicate release.",
    );
  // Reuse the reviewed text, including links and nested headings.
  const updated = text.replace(
    header,
    `## [Unreleased]\n\n## [${version}] - ${date}`,
  );
  changelogSection(updated, version);
  return updated;
}

function approveVersion(schema, version) {
  const pattern = /export const RELEASE_VERSIONS = (\[[^\]]*\]) as const;/g;
  const matches = [...schema.matchAll(pattern)];
  if (matches.length !== 1) throw new Error("Cannot locate RELEASE_VERSIONS.");
  const approved = JSON.parse(matches[0][1].replace(/,\s*\]$/, "]"));
  if (!approved.every(validVersion))
    throw new Error("Invalid approved release version.");
  const versions = [version, ...approved.filter((v) => v !== version)];
  if (versions.length > 16)
    throw new Error(
      "Review usage and retire old RELEASE_VERSIONS before adding another release.",
    );
  const values = versions.map((v) => JSON.stringify(v));
  const line = `export const RELEASE_VERSIONS = [${values.join(", ")}] as const;`;
  const wrapped = `export const RELEASE_VERSIONS = [\n  ${values.join(",\n  ")},\n] as const;`;
  return schema.replace(pattern, line.length <= 80 ? line : wrapped);
}

const nonempty = (value) => typeof value === "string" && Boolean(value.trim());
function validateNote(note) {
  if (
    !note ||
    typeof note !== "object" ||
    Array.isArray(note) ||
    !Object.keys(note).every((key) =>
      ["summary", "clip", "label"].includes(key),
    ) ||
    (Object.keys(note).length && !nonempty(note.summary)) ||
    (("clip" in note || "label" in note) &&
      (!["upload", "replace", "copy", "originals"].includes(note.clip) ||
        !nonempty(note.label)))
  )
    throw new Error(
      "Expected a summary and optional bundled demo clip and label.",
    );
}

function announcements(version, current, next) {
  validateNote(next);
  const patch = !version.endsWith(".0");
  if (!patch && next.summary) {
    return {
      "src/feature-release.json": json({ version, ...next }),
      "next-feature.json": json({}),
    };
  }
  // An exact, preplanned announcement (initially 1.4.0) can survive an
  // intervening patch. Never carry its text forward under another version.
  const { version: target, ...note } = current;
  if (target && (newerVersion(target, version) || target === version)) {
    if (!validVersion(target) || !target.endsWith(".0"))
      throw new Error("Invalid feature note target.");
    validateNote(note);
    return {};
  }
  return target ? { "src/feature-release.json": json({}) } : {};
}

/** read(path) synchronously returns UTF-8 text from the same base commit. */
export function releaseFiles(version, date, read) {
  const manifestText = read("manifest.json");
  const manifest = JSON.parse(manifestText);
  const pkg = JSON.parse(read("package.json"));
  const lock = JSON.parse(read("package-lock.json"));
  const current = manifest.version;
  if (
    !validVersion(current) ||
    !validVersion(version) ||
    !newerVersion(version, current)
  )
    throw new Error("The release must be a higher three-part Chrome version.");
  checkVersions(current, manifest, pkg);
  checkLock(current, lock);

  // Keep compact manifest arrays intact. Only the root package changes.
  const updated = manifestText.replace(
    /^  "version": "[^"]+"/m,
    `  "version": "${version}"`,
  );
  pkg.version = lock.version = lock.packages[""].version = version;
  checkVersions(version, JSON.parse(updated), pkg);
  return {
    "manifest.json": updated,
    "package.json": json(pkg),
    "package-lock.json": json(lock),
    "CHANGELOG.md": rollChangelog(read("CHANGELOG.md"), version, date),
    "src/usage-schema.ts": approveVersion(read("src/usage-schema.ts"), version),
    ...announcements(
      version,
      JSON.parse(read("src/feature-release.json")),
      JSON.parse(read("next-feature.json")),
    ),
  };
}
