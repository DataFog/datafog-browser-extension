// Run from the repository root. Preview by default, write only in a clean CI checkout.
import { execFileSync } from "node:child_process";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { nextVersion } from "./plan.mjs";
import { releaseFiles } from "../../scripts/release-files.mjs";
import { newerVersion } from "../../src/update.ts";
import {
  checkVersions,
  checkLock,
  changelogSection,
} from "../../scripts/check-release.mjs";

function git(...args) {
  return execFileSync("git", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  }).trimEnd();
}

const read = (file) => readFileSync(file, "utf8");
const readJson = (file) => JSON.parse(read(file));
const versionAt = (ref) =>
  JSON.parse(git("show", ref + ":manifest.json")).version;

// A release commit is generated only in the release PR. Refuse unrelated tags
// on other branches and never let a stale main checkout publish an older build.
export function prepare(before, date) {
  const current = readJson("manifest.json").version;
  nextVersion(current, []);
  checkVersions(current, readJson("manifest.json"), readJson("package.json"));
  checkLock(current, readJson("package-lock.json"));
  const tags = git("tag", "--list", "--sort=-version:refname", "v*")
    .split("\n")
    .filter((tag) => /^v\d+\.\d+\.\d+$/.test(tag));
  const latest = tags[0];
  if (!latest) throw new Error("No published version tag. Fetch full history.");
  git("merge-base", "--is-ancestor", "refs/tags/" + latest, "HEAD");
  if (versionAt("refs/tags/" + latest) !== latest.slice(1))
    throw new Error("Tagged manifest mismatch.");
  if (before && !/^[a-f0-9]{40}$/.test(before))
    throw new Error("Invalid previous main SHA.");
  const previous = before ? versionAt(before) : current;
  if (previous !== current) {
    if (
      latest === "v" + current &&
      git("rev-parse", "refs/tags/" + latest + "^{}") ===
        git("rev-parse", "HEAD")
    )
      return { action: "skip" };
    if (latest !== "v" + previous || !newerVersion(current, previous))
      throw new Error("Release does not advance the last published version.");
    git("merge-base", "--is-ancestor", before, "HEAD");
    const subjects = git(
      "log",
      "--no-merges",
      "--format=%s",
      before + "..HEAD",
    ).split("\n");
    if (!subjects.includes("chore: release " + current))
      throw new Error(
        "Expected a generated release PR commit. No tag was created.",
      );
    changelogSection(read("CHANGELOG.md"), current);
    return { action: "tag", version: current };
  }

  if (latest !== "v" + current)
    throw new Error(
      "Main and latest release tag disagree. Check the previous main CI run.",
    );
  const messages = git(
    "log",
    "--no-merges",
    "--format=%B",
    "-z",
    "refs/tags/" + latest + "..HEAD",
  )
    .split("\0")
    .filter(Boolean);
  const version = nextVersion(current, messages);
  if (!version) return { action: "skip" };
  return {
    action: "propose",
    version,
    files: releaseFiles(version, date, read),
  };
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const write = process.argv.includes("--write");
  if (write && git("status", "--porcelain"))
    throw new Error("Use a clean checkout.");
  const plan = prepare(
    process.env.MAIN_BEFORE,
    new Date().toISOString().slice(0, 10),
  );
  const { action, version = "" } = plan;
  console.log(action, version, Object.keys(plan.files ?? {}).join(" "));
  if (write) {
    for (const [file, text] of Object.entries(plan.files ?? {}))
      writeFileSync(file, text);
    if (process.env.GITHUB_OUTPUT)
      appendFileSync(
        process.env.GITHUB_OUTPUT,
        `action=${action}\nversion=${version}\n`,
      );
  }
}
