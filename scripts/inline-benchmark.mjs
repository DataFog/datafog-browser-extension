// Run both builds with this checkout's fixture on the same browser and runner.
// Keep the raw samples for trend review. Only validated pairs affect budgets.
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  existsSync,
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  mkdirSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { report } from "./inline-benchmark-report.mjs";

const require = createRequire(import.meta.url);
const names = ["Mask", "Redact", "Keep", "Next", "Previous", "typing"];

function collect(label, buildRoot) {
  const samples = {};
  if (!existsSync(path.join(buildRoot, "dist", "manifest.json"))) {
    console.warn(label, "extension build unavailable");
    return samples;
  }
  const output = mkdtempSync(path.join(tmpdir(), "datafog-benchmark-"));
  try {
    const result = spawnSync(
      process.execPath,
      [
        require.resolve("@playwright/test/cli"),
        "test",
        "e2e/inline-latency.spec.ts",
        "--workers=1",
        "--retries=0",
        "--reporter=list",
        "--output",
        output,
      ],
      {
        stdio: "inherit",
        env: {
          ...process.env,
          DATAFOG_BENCHMARK: "1",
          DATAFOG_PERF_REPORT: "1",
          DATAFOG_PERF_MAIN: label === "main" ? "1" : "0",
          DATAFOG_TEST_BUILD_ROOT: path.resolve(buildRoot),
        },
      },
    );
    if (result.status !== 0) {
      console.warn(
        label,
        "incomplete Playwright run",
        result.error ?? result.status,
      );
    }
    for (const name of names) {
      const files = globSync("*/" + name + ".json", { cwd: output });
      if (files.length !== 1) continue;
      try {
        samples[name] = JSON.parse(
          readFileSync(path.join(output, files[0]), "utf8"),
        );
      } catch {
        console.warn(label, name, "unreadable samples");
      }
    }
    return samples;
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

export function runBenchmark(env, run = collect) {
  const output = path.resolve(
    env.DATAFOG_BENCH_OUTPUT || ".playwright/inline-benchmark",
  );
  mkdirSync(output, { recursive: true });
  const candidateRoot = env.DATAFOG_TEST_BUILD_ROOT || process.cwd();
  const mainRoot = env.DATAFOG_MAIN_BUILD_ROOT;
  const settings = {
    compare: Boolean(mainRoot),
    enforce: env.DATAFOG_PERF_ENFORCE === "true",
    rollout: env.DATAFOG_PERF_ROLLOUT,
    now: new Date(),
    commit: env.HEAD_SHA || env.GITHUB_SHA,
    runUrl:
      env.GITHUB_RUN_ID &&
      `https://github.com/${env.GITHUB_REPOSITORY}/actions/runs/${env.GITHUB_RUN_ID}`,
  };
  const candidate = run("candidate", candidateRoot);
  const main = mainRoot ? run("main", mainRoot) : {};
  const first = report({ ...settings, candidate, main });
  const repeat = first.retry ? run("repeat", candidateRoot) : undefined;
  const result = first.retry
    ? report({ ...settings, candidate, main, repeat })
    : first;
  const metadata = {
    ...settings,
    sha: env.HEAD_SHA || env.GITHUB_SHA,
    baseSha: env.BASE_SHA,
    platform: process.platform,
    arch: process.arch,
    browser: env.E2E_BROWSER || "chrome",
    runId: env.GITHUB_RUN_ID,
    block: result.block,
  };
  writeFileSync(
    path.join(output, "benchmark.json"),
    JSON.stringify({ metadata, candidate, main, repeat }, null, 2) + "\n",
  );
  writeFileSync(path.join(output, "summary.md"), result.markdown + "\n");
  console.log(result.markdown);
  if (env.GITHUB_STEP_SUMMARY)
    appendFileSync(env.GITHUB_STEP_SUMMARY, result.markdown + "\n");
  // The shared workflow's required check reads this explicit signal. A missing
  // measurement or runner setup failure cannot masquerade as a regression.
  if (env.GITHUB_OUTPUT)
    appendFileSync(env.GITHUB_OUTPUT, "regression=" + result.block + "\n");
  return result;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  if (runBenchmark(process.env).block && !process.env.GITHUB_OUTPUT)
    process.exitCode = 1;
}
