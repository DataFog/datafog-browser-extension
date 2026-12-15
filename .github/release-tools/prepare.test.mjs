import { fixtureEnv } from "./fixture-env.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

function history(t) {
  const cwd = mkdtempSync(join(tmpdir(), "datafog-planner-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const run = (cmd, args, env = fixtureEnv(cwd)) =>
    execFileSync(cmd, args, {
      cwd,
      encoding: "utf8",
      env,
      stdio: "pipe",
    }).trim();
  const git = (...args) => run("git", args);
  const plan = (before = "", write = false) =>
    run(
      process.execPath,
      [
        fileURLToPath(new URL("prepare.mjs", import.meta.url)),
        ...(write ? ["--write"] : []),
      ],
      { ...fixtureEnv(cwd), MAIN_BEFORE: before },
    );
  const write = (path, text) => writeFileSync(join(cwd, path), text);
  const read = (path) => readFileSync(join(cwd, path), "utf8");
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "test@example.invalid");
  git("config", "commit.gpgSign", "false");
  const commit = (subject) => {
    git("add", ".");
    git("commit", "--allow-empty", "-m", subject);
    return git("rev-parse", "HEAD");
  };
  mkdirSync(join(cwd, "src"));
  for (const path of [
    "manifest.json",
    "package.json",
    "package-lock.json",
    "src/usage-schema.ts",
    "src/feature-release.json",
    "next-feature.json",
  ]) {
    write(
      path,
      readFileSync(new URL("../../" + path, import.meta.url), "utf8"),
    );
  }
  const version = JSON.parse(read("manifest.json")).version;
  const [major, minor] = version.split(".").map(Number);
  const next = `${major}.${minor + 1}.0`;
  write("CHANGELOG.md", "## [Unreleased]\n\n- Added review.\n");
  commit("chore: initial version");
  git("tag", "v" + version);
  return { git, plan, commit, next, read };
}

await test("merged features open one proposal, a merged release tags once, then the range resets", (t) => {
  const { git, plan, commit, next, read } = history(t);
  commit("chore: no user changes");
  assert.equal(plan(), "skip");
  git("switch", "-c", "feature");
  commit("feat(pdf): review selections");
  git("switch", "main");
  git("merge", "--no-ff", "feature", "-m", "Merge feature");
  const before = git("rev-parse", "HEAD");
  assert.ok(plan().startsWith("propose " + next + " "));
  assert.equal(git("status", "--porcelain"), "");
  git("switch", "-c", "release-please--main");
  plan("", true);
  assert.equal(JSON.parse(read("manifest.json")).version, next);
  commit("chore: release " + next);
  git("switch", "main");
  git("merge", "--no-ff", "release-please--main", "-m", "Merge release");
  assert.equal(plan(before), "tag " + next);
  assert.throws(() => plan(), /disagree/);
  git("tag", "v" + next);
  assert.equal(plan(before), "skip");
  assert.equal(plan(), "skip");
});

await test("a version edit outside the release flow cannot trigger publication", (t) => {
  const { plan, commit } = history(t);
  const before = commit("fix: repair the update prompt");
  plan("", true);
  commit("chore: unreviewed version edit");
  assert.throws(() => plan(before), /generated release PR/);
});
