/**
 * Use the changelog's newest-first order. Only explicitly selected highlights
 * enter the sidebar. A patch without a block keeps the previous read state.
 */
export function announcements(changelog, releaseVersion) {
  const notes = [];
  const seen = new Set();
  const sections = changelog.split(/^## /m);
  const marker = /^### What['’]s new\s*$/im;
  if (marker.test(sections.shift()))
    throw new Error("What's new needs a version heading.");
  for (const section of sections) {
    const blocks = section.split(/^(?=### )/m);
    const heading = blocks.shift().split(/\r?\n/, 1)[0];
    const highlights = blocks.filter((block) => marker.test(block));
    if (!highlights.length) continue;
    const version = /^\[Unreleased\]$/.test(heading)
      ? "Unreleased"
      : /^\[(\d+\.\d+\.\d+)\] - \d{4}-\d{2}-\d{2}$/.exec(heading)?.[1];
    const where = `What's new under ${heading}`;
    if (!version) throw new Error(`${where} needs a valid changelog version.`);
    if (releaseVersion && version === "Unreleased")
      throw new Error(
        `Move the pending What's new block into [${releaseVersion}] before tagging.`,
      );
    if (seen.has(version) || highlights.length !== 1)
      throw new Error(`${where} must appear only once.`);
    seen.add(version);

    const [title, ...items] = highlights[0]
      .split(/\r?\n/)
      .slice(1)
      .map((line) => line.trim())
      .filter(Boolean);
    const headline = /^#### (.+)$/.exec(title)?.[1].trim();
    if (!headline || headline.length > 60)
      throw new Error(`${where} needs a #### headline of up to 60 characters.`);
    if (
      !items.length ||
      items.length > 3 ||
      items.some((line) => !/^- .{1,160}$/.test(line))
    )
      throw new Error(
        `${where} needs 1–3 short bullets of up to 160 characters each.`,
      );
    notes.push({
      version,
      headline,
      items: items.map((line) => line.slice(2)),
    });
  }
  return notes;
}
