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

describe("checkMacosRuns", () => {
  test("passes when every macOS shard succeeded", () => {
    checkMacosRuns(
      [
        run(REQUIRED_CHECKS[0], 1),
        run(REQUIRED_CHECKS[1], 2),
        run("CI passed", 3, "failure"),
      ],
      SHA,
    );
  });

  test("names a shard that hasn't run", () => {
    assert.throws(
      () => checkMacosRuns([run(REQUIRED_CHECKS[0], 1)], SHA),
      /2\/2\) has not run on abc123\. Wait for any run in progress/,
    );
  });

  test("refuses a shard that is still running", () => {
    const pending = { ...run(REQUIRED_CHECKS[1], 2), status: "in_progress" };
    pending.conclusion = null;
    assert.throws(
      () => checkMacosRuns([run(REQUIRED_CHECKS[0], 1), pending], SHA),
      /2\/2\) is in_progress on abc123/,
    );
  });

  test("refuses a shard that failed or was cancelled", () => {
    for (const conclusion of ["failure", "cancelled", "skipped"])
      assert.throws(
        () =>
          checkMacosRuns(
            [
              run(REQUIRED_CHECKS[0], 1, conclusion),
              run(REQUIRED_CHECKS[1], 2),
            ],
            SHA,
          ),
        new RegExp(`1/2\\) finished with ${conclusion} on abc123`),
      );
  });

  test("counts only the newest run of each shard", () => {
    checkMacosRuns(
      [
        run(REQUIRED_CHECKS[0], 5),
        run(REQUIRED_CHECKS[0], 1, "failure"),
        run(REQUIRED_CHECKS[1], 2),
      ],
      SHA,
    );
    assert.throws(
      () =>
        checkMacosRuns(
          [
            run(REQUIRED_CHECKS[0], 1),
            run(REQUIRED_CHECKS[0], 5, "failure"),
            run(REQUIRED_CHECKS[1], 2),
          ],
          SHA,
        ),
      /1\/2\) finished with failure/,
    );
  });
});
