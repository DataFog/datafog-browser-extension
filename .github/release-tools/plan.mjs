// Release Please exposes its parser and default strategy through these internal
// entry points. Pin the library and test both together before upgrading.
import { parseConventionalCommits } from "release-please/build/src/commit.js";
import { Version } from "release-please/build/src/version.js";
import { DefaultVersioningStrategy } from "release-please/build/src/versioning-strategies/default.js";

// The parser logs unrecognized commit subjects to stdout by default.
const logger = { debug() {} };
const strategy = new DefaultVersioningStrategy({ logger });

function chromeVersion(value) {
  if (
    typeof value !== "string" ||
    !/^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){2}$/.test(value) ||
    value === "0.0.0" ||
    value.split(".").some((part) => Number(part) > 65535)
  )
    throw new Error("Expected a three-part Chrome release version.");
  return Version.parse(value);
}

/**
 * Supply raw commit bodies newest first, including changes from merged branches
 * since the last release. A Release-As footer applies only within that range.
 * Returns a bare version or null when no release is needed.
 */
export function nextVersion(currentVersion, messages, override) {
  const current = chromeVersion(currentVersion);
  const commits = parseConventionalCommits(
    messages.map((message, index) => ({ sha: String(index), message })),
    logger,
  );

  // A standalone versioning strategy defaults to a patch even with no features
  // or fixes. Only apply it to releasable changes or an explicit release.
  const requested =
    override ??
    commits
      .flatMap((commit) => commit.notes)
      .find((note) => note.title === "RELEASE AS")?.text;
  const changes = commits.filter(
    (commit) =>
      commit.breaking || /^(feat|feature|fix|perf|deps)$/i.test(commit.type),
  );
  if (requested === undefined && changes.length === 0) return null;

  const next = chromeVersion(
    requested ?? strategy.bump(current, changes).toString(),
  );
  if (next.compare(current) <= 0)
    throw new Error("Release-As must be newer than the current version.");
  return next.toString();
}
