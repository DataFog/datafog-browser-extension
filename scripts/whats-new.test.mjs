import { expect, test } from "vitest";
import { announcements } from "./whats-new.mjs";

const block = `### What's new

#### Review in chat

- Review a draft.
- Apply without sending.

### Other changes

- Internal work.`;
const pending = "## [Unreleased]\n\n" + block;
const published = "## [1.5.0] - 2026-12-17\n\n" + block;

test("the version bump promotes the same curated highlights into a release", () => {
  const preview = announcements(pending);
  expect(preview).toEqual([
    {
      version: "Unreleased",
      headline: "Review in chat",
      items: ["Review a draft.", "Apply without sending."],
    },
  ]);
  expect(announcements(published.replaceAll("\n", "\r\n"), "1.5.0")).toEqual([
    { ...preview[0], version: "1.5.0" },
  ]);
  expect(() => announcements(pending + "\n" + published, "1.5.0")).toThrow(
    /pending/,
  );
});

test("quiet patches keep the last announcement, and older versions remain accessible", () => {
  const patch = "## [1.5.1] - 2026-12-18\n\n- Quiet fix.\n\n";
  expect(announcements(patch)).toEqual([]);
  expect(announcements(patch + published, "1.5.1")).toEqual(
    announcements(published),
  );
  expect(
    announcements(pending + "\n" + patch + published).map(
      (item) => item.version,
    ),
  ).toEqual(["Unreleased", "1.5.0"]);
});

test("rejects incomplete, oversized, duplicate or misplaced notes during packaging", () => {
  for (const text of [
    pending.replace("#### Review in chat", ""),
    pending.replace("Review in chat", "a".repeat(61)),
    pending.replace("Review a draft.", "x".repeat(161)),
    pending.replace("- Review a draft.", "- One\n- Two\n- Three"),
    "## [Unreleased]\n### What's new\n#### No bullets",
    pending + "\n" + block,
    published + "\n" + published,
    block,
    "## [1.5.0]\n" + block,
  ])
    expect(() => announcements(text)).toThrow(/What's new/);
});
