import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { report } from "./inline-benchmark-report.mjs";

const marker = "<!-- datafog-inline-timing -->";
const limit = 2 * 1024 * 1024;

function api(route, method = "GET", body) {
  const args = ["api", route];
  if (body) args.push("--method", method, "--input", "-");
  else args.push("--paginate", "--slurp");
  const response = execFileSync("gh", args, {
    input: body ? JSON.stringify({ body }) : undefined,
    encoding: "utf8",
    stdio: ["pipe", "pipe", "pipe"],
  });
  return body ? undefined : JSON.parse(response).flat();
}

function readArchive(route) {
  const dir = mkdtempSync(path.join(tmpdir(), "inline-report-"));
  try {
    const file = path.join(dir, "result.zip");
    const opts = {
      maxBuffer: limit,
      timeout: 15000,
      stdio: ["ignore", "pipe", "pipe"],
    };
    writeFileSync(file, execFileSync("gh", ["api", route], opts));
    // Read just the bounded JSON entry. No archive paths are written to disk.
    return JSON.parse(
      execFileSync("unzip", ["-p", file, "benchmark.json"], {
        ...opts,
        encoding: "utf8",
      }),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

// Both the target PR and the comment ID come from GitHub, never the artifact.
export function publish(event, request = api, download = readArchive) {
  const { workflow_run: run, repository } = event;
  if (
    run.event !== "pull_request" ||
    run.conclusion === "cancelled" ||
    run.path !== ".github/workflows/ci.yml" ||
    !run.head_repository
  )
    return false;
  const repo = "repos/" + repository.full_name;
  const associated = request(
    repo + "/commits/" + run.head_sha + "/pulls",
  ).filter(
    (pr) =>
      pr.state === "open" &&
      pr.base.repo.id === repository.id &&
      pr.base.ref === "main" &&
      pr.head.sha === run.head_sha &&
      pr.head.repo?.id === run.head_repository.id &&
      pr.head.ref === run.head_branch,
  );
  if (associated.length !== 1) return false;
  const pr = associated[0];
  const artifacts = request(repo + "/actions/runs/" + run.id + "/artifacts")
    .flatMap((page) => page.artifacts)
    .filter(
      (item) =>
        item.name === "inline-timing-ubuntu-latest-chrome" && !item.expired,
    );
  if (artifacts.length !== 1 || artifacts[0].size_in_bytes > limit)
    return false;
  const { candidate, main, repeat, metadata } = download(
    repo + "/actions/artifacts/" + artifacts[0].id + "/zip",
  );
  if (metadata?.sha !== run.head_sha || metadata.runId !== String(run.id))
    return false;
  // Regenerate Markdown using trusted labels and validated numeric samples.
  const result = report({
    candidate,
    main,
    repeat,
    compare: true,
    enforce: process.env.DATAFOG_PERF_ENFORCE === "true",
    now: new Date(run.created_at),
  });
  const body = [
    marker,
    result.markdown,
    "[CI run](" +
      run.html_url +
      ") · " +
      run.head_sha.slice(0, 7) +
      " · Linux Chrome",
  ].join("\n");
  const comments = request(
    repo + "/issues/" + pr.number + "/comments?per_page=100",
  );
  const previous = comments.find(
    (c) =>
      c.user?.login === "github-actions[bot]" && c.body?.startsWith(marker),
  );
  // A new push may have arrived while the artifact was being checked.
  if (request(repo + "/pulls/" + pr.number)[0]?.head.sha !== run.head_sha)
    return false;
  if (previous)
    request(repo + "/issues/comments/" + previous.id, "PATCH", body);
  else request(repo + "/issues/" + pr.number + "/comments", "POST", body);
  return true;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    if (
      !publish(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")))
    )
      console.log(
        "No matching current PR or benchmark artifact. See the CI job summary.",
      );
  } catch {
    console.log(
      "::warning::Cannot post timing results. See the CI job summary.",
    );
  }
}
