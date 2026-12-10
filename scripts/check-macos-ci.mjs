/**
 * Check that the macOS browser tests passed on a commit, so a release waits
 * for them. macOS runs after each merge to main and nightly, not in the merge
 * queue, so a commit can reach main before its macOS tests finish.
 *
 * Usage: node scripts/check-macos-ci.mjs
 *
 * Reads GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_TOKEN from the environment,
 * as a GitHub Actions job sets them. The token needs `checks: read`.
 */

import { pathToFileURL } from "node:url";

/**
 * The macOS jobs a release needs, named as ci.yml names them. Keep in step
 * with the extension-integration job's name and shards.
 */
export const REQUIRED_CHECKS = [1, 2].map(
  (shard) => `Extension integration tests (macos-latest, chrome, ${shard}/2)`,
);

/**
 * How to rerun the macOS tests on a release tag.
 */
const RERUN_HINT =
  "Wait for CI on main, or run CI on this tag with target macos-chrome, " +
  "then rerun this workflow.";

/**
 * Check that every required macOS job's latest run on the commit succeeded.
 * A commit can have several runs of a job, such as after a merge and from a
 * manual run, or a rerun; the newest one counts.
 *
 * @param checkRuns The commit's check runs, as GitHub's API lists them.
 * @param sha The commit, for messages.
 * @throws If a job has no run, hasn't finished, or didn't succeed.
 */
export function checkMacosRuns(checkRuns, sha) {
  for (const name of REQUIRED_CHECKS) {
    const latest = checkRuns
      .filter((run) => run.name === name)
      .reduce(
        (newest, run) => (!newest || run.id > newest.id ? run : newest),
        null,
      );
    if (!latest)
      throw new Error(`${name} has not run on ${sha}. ${RERUN_HINT}`);
    if (latest.status !== "completed")
      throw new Error(`${name} is ${latest.status} on ${sha}. ${RERUN_HINT}`);
    if (latest.conclusion !== "success")
      throw new Error(
        `${name} finished with ${latest.conclusion} on ${sha}. ` +
          `See ${latest.html_url}. ${RERUN_HINT}`,
      );
  }
}

/**
 * List every check run on a commit, page by page.
 *
 * @param repository The repository, as owner/name.
 * @param sha The commit.
 * @param token A token that can read checks.
 * @returns The check runs.
 * @throws If GitHub's API refuses a request.
 */
async function listCheckRuns(repository, sha, token) {
  const runs = [];
  for (let page = 1; ; page += 1) {
    const response = await fetch(
      `https://api.github.com/repos/${repository}/commits/${sha}/check-runs` +
        `?filter=all&per_page=100&page=${page}`,
      {
        headers: {
          Accept: "application/vnd.github+json",
          Authorization: `Bearer ${token}`,
          "X-GitHub-Api-Version": "2022-11-28",
        },
      },
    );
    if (!response.ok)
      throw new Error(
        `GitHub's API answered ${response.status} when listing checks.`,
      );
    const body = await response.json();
    runs.push(...body.check_runs);
    if (body.check_runs.length === 0 || runs.length >= body.total_count)
      return runs;
  }
}

/**
 * Check the macOS jobs on the commit being released.
 *
 * @param env The environment.
 * @returns The exit code: 0 if macOS passed, 1 otherwise.
 */
export async function main(env) {
  try {
    const { GITHUB_REPOSITORY, GITHUB_SHA, GITHUB_TOKEN } = env;
    if (!GITHUB_REPOSITORY || !GITHUB_SHA || !GITHUB_TOKEN)
      throw new Error("Set GITHUB_REPOSITORY, GITHUB_SHA and GITHUB_TOKEN.");
    const runs = await listCheckRuns(
      GITHUB_REPOSITORY,
      GITHUB_SHA,
      GITHUB_TOKEN,
    );
    checkMacosRuns(runs, GITHUB_SHA);
    console.log(`macOS CI passed on ${GITHUB_SHA}.`);
    return 0;
  } catch (error) {
    console.error(error.message);
    return 1;
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  process.exitCode = await main(process.env);
}
