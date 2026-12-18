import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { tmpdir } from "node:os";
import { runBenchmark } from "./inline-benchmark.mjs";
import { expect, test } from "vitest";
import { report } from "./inline-benchmark-report.mjs";

const gate = {
  rollout: "2026-12-01",
  now: new Date("2026-12-15T00:00:00Z"),
  enforce: true,
};

function pass([p50, p95, p99], frame, presentations = 200) {
  return {
    samples: Array.from({ length: 200 }, (_, i) => ({
      processing: i < 100 ? p50 : i < 190 ? p95 : p99,
      frame: i < presentations ? frame : null,
    })),
    summary: {
      hz: 60,
      presentations,
      processing: { p50, p95, p99 },
      frame: { p50: frame, p95: frame, p99: frame },
    },
  };
}

function mask(costs = [2, 5, 10]) {
  return {
    name: "Mask",
    character: "m",
    count: 200,
    review: pass(costs, 45, 190),
    baseline: pass([1, 1, 1], 15),
  };
}

function typing(delta) {
  return {
    enabled: pass([1, 1, 1], 10 + delta),
    without: pass([0, 0, 0], 10),
    delta,
    text: "x".repeat(200),
  };
}

test("paired values and main deltas are visible, absolute frame targets are informational", () => {
  const result = report({
    ...gate,
    compare: true,
    candidate: { Mask: mask(), typing: typing(2) },
    main: { Mask: mask([1, 3, 7]), typing: typing(1) },
  });
  expect(result).toMatchObject({ block: false, retry: false });
  expect(result.markdown).toContain(
    "190 / 200 | 2.000 / 5.000 / 10.000 | 1.000 / 1.000 / 1.000",
  );
  expect(result.markdown).toContain("+1.000 / +2.000 / +3.000");
  expect(result.markdown).toContain("Change in overhead vs main +1.000 ms");
  expect(result.markdown).not.toContain("x".repeat(200));
});

test("requires opt-in and two full weeks from a valid UTC rollout", () => {
  const candidate = { Mask: mask([3, 5, 10]) };
  for (const options of [
    { enforce: false },
    { rollout: "" },
    { rollout: "2026-02-30" },
    { now: new Date("2026-12-14T23:59:59Z") },
  ]) {
    const args = { ...gate, ...options, candidate };
    expect(report(args).retry).toBe(false);
    expect(report({ ...args, repeat: candidate }).block).toBe(false);
  }
});

test("only repeat misses of the same condition and percentile block, even if main lacks inline review", () => {
  for (const candidate of [
    { Mask: mask([3, 5, 10]) },
    { Mask: mask([2, 6, 10]) },
    { Mask: mask([2, 5, 11]) },
    { typing: typing(3) },
  ]) {
    const args = { ...gate, candidate, compare: true };
    expect(report(args)).toMatchObject({ retry: true, block: false });
    expect(report({ ...args, repeat: {} })).toMatchObject({
      retry: false,
      block: false,
    });
    expect(
      report({ ...args, repeat: { Mask: mask(), typing: typing(1) } }).block,
    ).toBe(false);
    expect(report({ ...args, repeat: candidate })).toMatchObject({
      retry: false,
      block: true,
    });
  }
  expect(
    report({
      ...gate,
      candidate: { Mask: mask([3, 5, 10]) },
      repeat: { Mask: mask([2, 5, 11]) },
    }).block,
  ).toBe(false);
});

test("incomplete, inconsistent or contaminated samples never enforce a budget", () => {
  for (const invalidate of [
    (m) => m.review.samples.pop(),
    (m) => {
      m.baseline.summary.hz = 120;
    },
    (m) => {
      m.review.summary.processing.p99 = 12;
    },
    (m) => {
      m.review = pass([3, 5, 10], 16, 189);
    },
    (m) => {
      m.review.samples[0] = null;
    },
  ]) {
    const m = mask([3, 5, 10]);
    invalidate(m);
    const t = typing(4);
    t.without.samples[4].processing = 1;
    const candidate = { Mask: m, typing: t };
    const out = report({ ...gate, candidate });
    expect(out.markdown).toContain("| Mask | unavailable |");
    expect(out.markdown).toContain("without datafog is unavailable");
    expect(out.retry).toBe(false);
    expect(report({ ...gate, candidate, repeat: candidate }).block).toBe(false);
  }
});

test("retries at a different frame rate cannot confirm a regression", () => {
  const candidate = { Mask: mask([3, 5, 10]) };
  const repeat = structuredClone(candidate);
  repeat.Mask.review.summary.hz = 120;
  repeat.Mask.baseline.summary.hz = 120;
  const out = report({ ...gate, candidate, repeat });
  expect(out.block).toBe(false);
  expect(out.markdown).toContain("2026-12-15 UTC");
  expect(out.markdown).toContain("Proxy only");
});

test("the workflow reports misses during rollout without failing or retrying", ({
  onTestFinished,
}) => {
  const output = mkdtempSync(path.join(tmpdir(), "datafog-report-"));
  onTestFinished(() => rmSync(output, { recursive: true, force: true }));
  const env = {
    DATAFOG_BENCH_OUTPUT: output,
    DATAFOG_PERF_ROLLOUT: new Date().toISOString().slice(0, 10),
    DATAFOG_PERF_ENFORCE: "true",
    DATAFOG_MAIN_BUILD_ROOT: "main",
    GITHUB_STEP_SUMMARY: path.join(output, "job.md"),
    GITHUB_OUTPUT: path.join(output, "outputs"),
  };
  const runs = [];
  runBenchmark(env, (label) => {
    runs.push(label);
    return label === "main"
      ? { Mask: mask() }
      : { Mask: mask([4, 7, 12]), typing: typing(3) };
  });
  expect(runs).toEqual(["candidate", "main"]);
  expect(readFileSync(env.GITHUB_OUTPUT, "utf8")).toBe("regression=false\n");
  const summary = readFileSync(env.GITHUB_STEP_SUMMARY, "utf8");
  expect(summary).toContain("Report only");
  expect(summary).toContain("+2.000 / +2.000 / +2.000");
  expect(summary).toContain("Over budget");
  expect(
    JSON.parse(readFileSync(path.join(output, "benchmark.json"), "utf8"))
      .metadata.block,
  ).toBe(false);
});
