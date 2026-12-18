/** Produce a GitHub job summary from the paired traces in inline-latency.spec.ts. */
const actions = {
  Mask: "m",
  Redact: "r",
  Keep: "Space",
  Next: "n",
  Previous: "p",
};
const count = 200;
const budgets = { p50: 2, p95: 5, p99: 10 };
const typingBudget = 2;
const ms = (value) => value.toFixed(3);
const signed = (value) => (value > 0 ? "+" : "") + ms(value);

function matches(values, summary) {
  values.sort((a, b) => a - b);
  return [50, 95, 99].every(
    (p) =>
      summary?.["p" + p] === values[Math.ceil((values.length * p) / 100) - 1],
  );
}

// Missing trace feedback, mixed refresh rates or a polluted unloaded profile
// make the pair unavailable. Never treat missing time as a zero-cost sample.
function valid(pass, unloaded = false) {
  const { samples, summary } = pass ?? {};
  if (
    !Array.isArray(samples) ||
    samples.length !== count ||
    !Number.isInteger(summary?.hz) ||
    summary.hz <= 0
  )
    return false;
  const frames = [];
  const durations = [];
  for (const sample of samples) {
    if (
      !Number.isFinite(sample?.processing) ||
      (unloaded ? sample.processing !== 0 : sample.processing <= 0)
    )
      return false;
    durations.push(sample.processing);
    if (sample.frame === null) continue;
    if (!Number.isFinite(sample.frame) || sample.frame <= 0) return false;
    frames.push(sample.frame);
  }
  return (
    frames.length >= count * 0.95 &&
    frames.length === summary.presentations &&
    matches(frames, summary.frame) &&
    matches(durations, summary.processing)
  );
}

function pair(name, data) {
  const typing = name === "typing";
  if (
    !typing &&
    (data?.name !== name ||
      data.count !== count ||
      data.character !== actions[name])
  )
    return undefined;
  const measured = typing ? data?.enabled : data.review;
  const ordinary = typing ? data?.without : data.baseline;
  if (!valid(measured) || !valid(ordinary, typing)) return undefined;
  const a = measured.summary;
  const b = ordinary.summary;
  if (a.hz !== b.hz) return undefined;
  const delta = a.frame.p50 - b.frame.p50;
  if (
    typing &&
    (data.delta !== delta ||
      typeof data.text !== "string" ||
      data.text.length !== count)
  )
    return undefined;
  const targets = typing ? { p50: typingBudget } : budgets;
  const misses = Object.keys(targets)
    .filter((p) => (typing ? delta : a.processing[p]) > targets[p])
    .map((p) => name + " " + p);
  return { a, b, delta, misses };
}

function metrics(values, base) {
  return values.map((v, i) => (base ? signed(v - base[i]) : ms(v))).join(" / ");
}

function processing(s) {
  return [s.processing.p50, s.processing.p95, s.processing.p99];
}

function frameMetrics(s) {
  return [s.frame.p50, s.frame.p95];
}

function proxyBudget({ hz, frame }) {
  if (hz === 60)
    return frame.p50 <= 16.7 && frame.p95 <= 33 ? "Within" : "Over";
  if (hz === 120) return frame.p50 <= 10 ? "Within" : "Over";
  return "No target";
}

function typingRow(label, summary) {
  return `| ${label} | ${summary.presentations} | ${metrics(processing(summary))} | ${metrics(frameMetrics(summary))} |`;
}

function table(rows, title, data, main) {
  const misses = [];
  const compare = main !== undefined;
  rows.push(
    "",
    "### " + title,
    "",
    "| Action | Hz | Frames (action / typing) | Processing | Ordinary typing | Frame proxy | Typing proxy | Processing budget | Proxy only |" +
      (compare ? " Δ processing vs main | Δ proxy vs main |" : ""),
    "|---|---|---|---|---|---|---|---|---|" + (compare ? "---|---|" : ""),
  );
  for (const [name, character] of Object.entries(actions)) {
    const current = pair(name, data?.[name]);
    if (!current) {
      rows.push("| " + name + " | unavailable |");
      continue;
    }
    const { a, b } = current;
    misses.push(...current.misses);
    const cells = [
      name + " vs " + character,
      a.hz,
      a.presentations + " / " + b.presentations,
      metrics(processing(a)),
      metrics(processing(b)),
      metrics(frameMetrics(a)),
      metrics(frameMetrics(b)),
      current.misses.length ? "Over" : "Pass",
      proxyBudget(a),
    ];
    if (compare) {
      const base = pair(name, main?.[name]);
      const matched = base && base.a.hz === a.hz;
      cells.push(
        matched ? metrics(processing(a), processing(base.a)) : "unavailable",
        matched
          ? metrics(frameMetrics(a), frameMetrics(base.a))
          : "unavailable",
      );
    }
    rows.push("| " + cells.join(" | ") + " |");
  }
  rows.push("");
  const typing = pair("typing", data?.typing);
  if (!typing) {
    rows.push("Ordinary typing with and without datafog is unavailable.");
  } else {
    const { a, b, delta } = typing;
    misses.push(...typing.misses);
    rows.push(
      `**Ordinary typing** at ${a.hz} Hz with zero extension callbacks when unloaded.`,
      "",
      "| Condition | Frames | Processing | Frame proxy |",
      "|---|---|---|---|",
      typingRow("Enabled", a),
      typingRow("Unloaded", b),
      "",
      `Median typing overhead **${signed(delta)} ms** (${typing.misses.length ? "over budget" : "pass"}).`,
    );
    if (compare) {
      const base = pair("typing", main?.typing);
      rows.push(
        "Change in overhead vs main " +
          (base && base.a.hz === a.hz
            ? signed(delta - base.delta) + " ms."
            : "unavailable."),
      );
    }
  }
  if (misses.length) rows.push("", "Over budget — " + misses.join(", ") + ".");
  return misses;
}

/** Omit repeat on the first call. Pass an empty object for an unavailable retry. */
export function report({
  candidate = {},
  main = {},
  repeat,
  compare = false,
  now = new Date(),
  enforce = false,
  rollout = process.env.DATAFOG_PERF_ROLLOUT,
}) {
  const start = Date.parse(rollout + "T00:00:00Z");
  const validDate =
    Number.isFinite(start) &&
    new Date(start).toISOString().slice(0, 10) === rollout;
  const earliest = start + 14 * 86_400_000;
  const active =
    typeof enforce === "boolean" &&
    enforce &&
    validDate &&
    now.getTime() >= earliest;
  const rows = [
    "## Inline review latency",
    "",
    active
      ? "**Enforced** after two valid misses of the same budget."
      : "**Report only.** Enforcement requires opt-in and 14 days since DATAFOG_PERF_ROLLOUT (UTC).",
    "",
    validDate
      ? `Rollout began ${rollout} UTC. Earliest enforcement is ${new Date(earliest).toISOString().slice(0, 10)} UTC.`
      : "No valid rollout date set. Reporting continues without enforcement.",
    "",
    `All times in ms. Each valid condition has n = ${count} key presses and at least ${count * 0.95} matched frames.`,
    `- Processing p50 / p95 / p99 targets are ≤ ${Object.values(budgets).join(" / ")}. Median typing overhead must be ≤ ${typingBudget}.`,
    "- The frame proxy measures keydown to compositor feedback at p50 / p95. Reference targets are ≤ 16.7 / 33 at 60 Hz and p50 ≤ 10 at 120 Hz. Physical display latency is unmeasured.",
    "- Missing or invalid pairs are unavailable and never block.",
  ];
  if (compare)
    rows.push(
      "- Positive deltas vs main indicate regressions. Comparisons are informational and require matching refresh rates. Main may lack inline review.",
    );
  const misses = table(
    rows,
    "Candidate",
    candidate,
    compare ? main : undefined,
  );
  const retry = active && repeat === undefined && misses.length > 0;
  const repeated = repeat === undefined ? [] : table(rows, "Repeat", repeat);
  const confirmed = misses.filter((miss) => {
    if (!repeated.includes(miss)) return false;
    const name = miss.split(" ")[0];
    const condition = name === "typing" ? "enabled" : "review";
    return (
      candidate[name][condition].summary.hz ===
      repeat[name][condition].summary.hz
    );
  });
  const block = active && confirmed.length > 0;
  if (block)
    rows.push(
      "",
      "**Blocking** — " + confirmed.join(", ") + " exceeded budget twice.",
    );
  return { markdown: rows.join("\n") + "\n", block, retry };
}
