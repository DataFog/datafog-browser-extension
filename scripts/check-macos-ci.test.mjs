/**
 * Tests for the macOS CI check on releases.
 *
 * Usage: npm test
 */

import assert from "node:assert/strict";
import { describe, test } from "vitest";

import { checkMacosRuns, REQUIRED_CHECKS } from "./check-macos-ci.mjs";

const SHA = "abc123";

/**
 * A finished check run.
 *
 * @param name The job's name.
 * @param id The run's id; higher is newer.
 * @param conclusion How it finished.
 * @returns The check run, as GitHub's API lists it.
 */
function run(name, id, conclusion = "success") {
  return {
    name,
    id,
    status: "completed",
    conclusion,
    html_url: `https://github.com/runs/${id}`,
  };
}

/**
 * Finished check runs that passed, one for each required job.
 *
 * @returns The check runs, with ids counting up from 1.
 */
function passing() {
  return REQUIRED_CHECKS.map((name, index) => run(name, index + 1));
}

describe("checkMacosRuns", () => {
  test("passes when every macOS shard succeeded", () => {
    checkMacosRuns([...passing(), run("CI passed", 9, "failure")], SHA);
  });

  test("names a shard that hasn't run", () => {
    assert.throws(
      () => checkMacosRuns(passing().slice(0, -1), SHA),
      /4\/4\) has not run on abc123\. Wait for any run in progress/,
    );
  });

  test("refuses a shard that is still running", () => {
    const runs = passing();
    Object.assign(runs[1], { status: "in_progress", conclusion: null });
    assert.throws(
      () => checkMacosRuns(runs, SHA),
      /2\/4\) is in_progress on abc123/,
    );
  });

  test("refuses a shard that failed or was cancelled", () => {
    for (const conclusion of ["failure", "cancelled", "skipped"])
      assert.throws(
        () =>
          checkMacosRuns(
            [run(REQUIRED_CHECKS[0], 1, conclusion), ...passing().slice(1)],
            SHA,
          ),
        new RegExp(`1/4\\) finished with ${conclusion} on abc123`),
      );
  });

  test("counts only the newest run of each shard", () => {
    checkMacosRuns(
      [
        run(REQUIRED_CHECKS[0], 9),
        run(REQUIRED_CHECKS[0], 1, "failure"),
        ...passing().slice(1),
      ],
      SHA,
    );
    assert.throws(
      () =>
        checkMacosRuns(
          [...passing(), run(REQUIRED_CHECKS[0], 9, "failure")],
          SHA,
        ),
      /1\/4\) finished with failure/,
    );
  });
});
