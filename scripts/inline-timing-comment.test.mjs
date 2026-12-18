import { expect, test } from "vitest";
import { publish } from "./inline-timing-comment.mjs";
function fixture() {
  const run = {
    event: "pull_request",
    path: ".github/workflows/ci.yml",
    id: 7,
    head_sha: "abcdef01234",
    head_branch: "test",
    head_repository: { id: 21 },
    html_url: "https://github.com/example/repo/actions/runs/7",
  };
  const event = {
    workflow_run: run,
    repository: { id: 12, full_name: "example/repo" },
  };
  const pr = {
    number: 34,
    state: "open",
    head: { sha: run.head_sha, repo: { id: 21 }, ref: "test" },
    base: { ref: "main", repo: event.repository },
  };
  const artifact = {
    name: "inline-timing-ubuntu-latest-chrome",
    id: 26,
    size_in_bytes: 3000,
  };
  const comments = [
    { user: { login: "author" }, body: "<!-- datafog-inline-timing -->" },
  ];
  const writes = [];
  const get = (route, method, body) => {
    const base = "repos/example/repo/";
    if (method) {
      writes.push({ route, method, body });
      return undefined;
    }
    if (route === base + "commits/" + run.head_sha + "/pulls") return [pr];
    if (route === base + "actions/runs/7/artifacts")
      return [{ artifacts: [artifact] }];
    if (route === base + "issues/34/comments?per_page=100") return comments;
    if (route === base + "pulls/34") return [pr];
    throw Error("Unexpected route " + route);
  };
  const data = {
    metadata: { runId: "7", sha: run.head_sha },
    candidate: { Mask: { name: "@everyone", count: 200 } },
    number: 345,
    markdown: "@everyone",
  };
  return {
    event,
    pr,
    artifact,
    comments,
    writes,
    data,
    send: () => publish(event, get, () => data),
  };
}
test("posts once, ignores lookalikes and updates the existing bot comment with trusted output", () => {
  const f = fixture();
  expect(f.send()).toBe(true);
  expect(f.writes[0]).toMatchObject({
    route: "repos/example/repo/issues/34/comments",
    method: "POST",
  });
  expect(f.writes[0].body).not.toContain("@everyone");
  expect(f.writes[0].body).toContain("## ⚡ datafog performance report");
  expect(f.writes[0].body).toContain("Updated for commit abcdef0");
  expect(f.writes[0].body).toContain(f.event.workflow_run.html_url);
  expect(f.writes[0].body).toContain("unavailable");
  f.comments.push({
    user: { login: "github-actions[bot]" },
    id: 17,
    body: f.writes[0].body,
  });
  f.pr.head.sha =
    f.event.workflow_run.head_sha =
    f.data.metadata.sha =
      "111aaaa4444";
  expect(f.send()).toBe(true);
  expect(f.writes[1].body).toContain("Updated for commit 111aaaa");
  expect(f.writes[1].body).not.toContain("abcdef0");
  expect(f.writes[1]).toMatchObject({
    route: "repos/example/repo/issues/comments/17",
    method: "PATCH",
  });
});
test("ignores stale or unrelated runs, mismatched forks, and invalid artifacts", () => {
  for (const invalidate of [
    (f) => (f.event.workflow_run.event = "schedule"),
    (f) => (f.event.workflow_run.event = "merge_group"),
    (f) => (f.event.workflow_run.event = "push"),
    (f) => (f.event.workflow_run.path = "other"),
    (f) => (f.pr.head.sha = "newer"),
    (f) => (f.pr.head.repo.id = 12),
    (f) => (f.pr.state = "closed"),
    (f) => (f.artifact.expired = true),
    (f) => (f.artifact.size_in_bytes = 1e8),
    (f) => (f.data.metadata.runId = "8"),
    (f) => (f.data.metadata.sha = "old"),
  ]) {
    const f = fixture();
    invalidate(f);
    expect(f.send()).toBe(false);
    expect(f.writes).toHaveLength(0);
  }
});
