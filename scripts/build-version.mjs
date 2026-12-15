// Chrome compares the numeric version for updates. The optional version_name
// is display-only and must never enter a release archive.
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";

function revision() {
  // A source download can be extracted inside an unrelated Git checkout.
  if (!existsSync(".git")) return "local";
  try {
    return execFileSync("git", ["rev-parse", "--short=7", "HEAD"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return "local";
  }
}

export function buildManifest(manifest, release, commit) {
  if ("version_name" in manifest)
    throw new Error("The source manifest must not contain a build label.");
  if (release) return manifest;
  return {
    ...manifest,
    version_name: `${manifest.version}-dev.${commit ?? revision()}`,
  };
}

export function archiveVersion(manifest, release) {
  const { version, version_name: label } = manifest;
  if (!/^\d+\.\d+\.\d+$/.test(version))
    throw new Error("Expected a numeric extension version.");
  if (release) {
    if ("version_name" in manifest)
      throw new Error("A development build cannot be released.");
    return version;
  }
  const prefix = `${version}-dev.`;
  if (
    typeof label !== "string" ||
    !label.startsWith(prefix) ||
    !/^(?:[0-9a-f]{7,40}|local)$/.test(label.slice(prefix.length))
  )
    throw new Error("Rebuild the development extension before packaging.");
  return label;
}
