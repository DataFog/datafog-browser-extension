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
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const script = (name) => fileURLToPath(new URL(name, import.meta.url));

await test("release branch has one draft, refreshes without piling up commits, and leaves manual edits alone", (t) => {
  const root = mkdtempSync(join(tmpdir(), "proposal-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const cwd = join(root, "source");
  mkdirSync(cwd);
  const env = {
    ...fixtureEnv(root),
    PATH: root + ":" + process.env.PATH,
    GITHUB_OUTPUT: "",
    MAIN_BEFORE: "",
    LOG: join(root, "log"),
  };
  const run = (cmd, ...args) =>
    execFileSync(cmd, args, {
      cwd,
      env,
      encoding: "utf8",
      stdio: "pipe",
    }).trim();
  const git = (...args) => run("git", ...args);
  const readLog = () => readFileSync(env.LOG, "utf8");
  writeFileSync(
    join(root, "gh"),
    '#!/bin/bash\necho "$1 $2 $3" >> "$LOG"\nif [[ $2 = list ]] && grep -q "pr create" "$LOG"; then echo 123; fi\n',
    { mode: 0o755 },
  );
  git("init", "-b", "main");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  git("config", "commit.gpgSign", "false");
  git("init", "--bare", join(root, "remote"));
  git("remote", "add", "origin", join(root, "remote"));
  for (const file of [
    "manifest.json",
    "package.json",
    "package-lock.json",
    "CHANGELOG.md",
    "next-feature.json",
    "src/usage-schema.ts",
    "src/feature-release.json",
    "scripts/check-release.mjs",
  ]) {
    mkdirSync(join(cwd, file, ".."), { recursive: true });
    writeFileSync(join(cwd, file), readFileSync(script("../../" + file)));
  }
  const version = JSON.parse(
    readFileSync(join(cwd, "manifest.json"), "utf8"),
  ).version;
  git("add", ".");
  git("commit", "-m", "chore: baseline");
  git("tag", "v" + version);
  const branch = "release-please--main";
  const propose = () => {
    const output = run(process.execPath, script("prepare.mjs"), "--write");
    run("bash", script("propose.sh"), output.split(" ")[1]);
  };
  const change = (msg) => {
    git("switch", "main");
    writeFileSync(
      join(cwd, "CHANGELOG.md"),
      "## [Unreleased]\n\n- " + msg + "\n",
    );
    git("commit", "-am", msg);
    git("push", "origin", "main");
    git("switch", "--detach");
  };
  change("fix: repair");
  propose();
  const first = git("rev-parse", "HEAD");
  assert.match(readLog(), /pr create --draft/);
  git("switch", "--detach", "main");
  propose();
  assert.equal(git("rev-parse", "origin/" + branch), first);
  // A no-op refresh leaves regenerated files staged in the disposable checkout.
  git("restore", "--staged", "--worktree", ".");
  change("feat: improve");
  propose();
  assert.match(readLog(), /pr edit 123/);
  assert.equal(git("rev-list", "--count", "main..origin/" + branch), "1");
  assert.notEqual(git("rev-parse", "HEAD"), first);
  git("commit", "--allow-empty", "-m", "human edit");
  git("push", "origin", "HEAD:refs/heads/" + branch);
  git("switch", "--detach", "main");
  assert.throws(propose, /edited outside automation/);
});
