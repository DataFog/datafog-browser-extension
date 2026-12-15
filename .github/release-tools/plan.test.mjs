import assert from "node:assert/strict";
import { test } from "node:test";
import { nextVersion } from "./plan.mjs";

await test("housekeeping and merge metadata alone leave the version unchanged", () => {
  assert.equal(nextVersion("1.3.0", []), null);
  assert.equal(
    nextVersion("1.3.0", [
      "Merge pull request #123 from DataFog/topic",
      "chore: synchronize the release metadata",
      "refactor(engine): simplify iteration",
      "test: cover the upgrade",
      "docs: explain features",
      "A normal commit with no release signal",
    ]),
    null,
  );
});

await test("Release Please picks one bump from all changes in the merged range", () => {
  const fixes = ["fix(storage): retry reads", "fix: empty drafts"];
  assert.equal(nextVersion("1.3.9", fixes), "1.3.10");
  assert.equal(
    nextVersion("1.3.9", [...fixes, "feat(pdf): mask text"]),
    "1.4.0",
  );
  assert.equal(nextVersion("1.3.9", ["feat!: new format", ...fixes]), "2.0.0");
  assert.equal(
    nextVersion("1.3.9", [
      "refactor: migrate\n\nBREAKING CHANGE: remove legacy format",
    ]),
    "2.0.0",
  );
});

await test("the newest Release-As trailer selects one explicit release", () => {
  const decided = "chore: prepare the redesign\n\nRelease-As: 1.4.0\n";
  assert.equal(nextVersion("1.3.0", [decided]), "1.4.0");
  assert.equal(
    nextVersion("1.3.0", [
      decided,
      "chore: older plan\n\nRelease-As: 1.3.1",
      "fix: bug",
    ]),
    "1.4.0",
  );
  assert.equal(nextVersion("1.4.0", ["chore: update examples"]), null);
  assert.equal(nextVersion("1.4.0", ["fix: selection"]), "1.4.1");
});

await test("reject stale, malformed, non-numeric or overflowing versions", () => {
  for (const value of [
    "1.3.0",
    "1.2.9",
    "v1.4.0",
    "1.04.0",
    "1.4.0-rc",
    "65536.0.0",
  ]) {
    assert.throws(() =>
      nextVersion("1.3.0", ["chore: override\n\nRelease-As: " + value]),
    );
  }
  assert.throws(() => nextVersion("1.3.65535", ["fix: retry"]));
  assert.throws(() => nextVersion("0.0.0", ["feat: first"]));
  assert.throws(() => nextVersion("1.3.0", [], "1.3.0"));
  assert.equal(nextVersion("1.3.0", [], "1.4.0"), "1.4.0");
});
