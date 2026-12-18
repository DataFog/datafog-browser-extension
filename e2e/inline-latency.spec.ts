import { writeFile } from "node:fs/promises";
import type { Page } from "@playwright/test";
import { ClosedShadow, expect, test } from "./fixtures";

// Use a single idle browser. Wall-clock budgets don't belong on shared runners.
test.skip(process.env.DATAFOG_BENCHMARK !== "1", "Opt-in Chrome timing check");
// The CI runner compares complete results and confirms misses separately.
const reporting = process.env.DATAFOG_PERF_REPORT === "1";
const count = 200;
// Older builds predate the inline toolbar and used the shorter badge label.
const detectedLabel = /^200 (?:details )?found · click to review$/;
const draft = Array.from(
  { length: count },
  (_, i) => "Please contact rev" + i + "@example.org for notes.",
).join("\n");
const actions = [
  ["Mask", "m", "m"],
  ["Redact", "r", "r"],
  ["Keep", "Space", "Space"],
  ["Next", "Tab", "n"],
  ["Previous", "Shift+Tab", "p"],
] as const;

interface TraceEvent {
  name: string;
  ph: string;
  ts: number;
  dur?: number;
  args: {
    data?: { type?: string; url?: string; duration?: number };
    event_latency?: { event_type?: string; vsync_interval_ms?: number };
  };
}

// Playwright types CDP trace records as string maps. Check the envelope
// before reading the nested, event-specific Chrome trace fields.
function isTraceEvent(
  event: Record<string, unknown>,
): event is Record<string, unknown> & TraceEvent {
  return (
    typeof event.name === "string" &&
    typeof event.ph === "string" &&
    typeof event.ts === "number" &&
    typeof event.args === "object" &&
    event.args !== null &&
    (event.dur === undefined || typeof event.dur === "number")
  );
}

function percentiles(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (fraction: number) =>
    sorted[Math.ceil(fraction * sorted.length) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99) };
}

function measure(events: TraceEvent[], typing: boolean, unloaded: boolean) {
  const keys = events.filter(
    (e) =>
      e.name === "EventTiming" &&
      e.ph === "b" &&
      e.args.data?.type === "keydown",
  );
  expect(keys).toHaveLength(typing ? count * 2 : count);
  const calls = events.filter(
    (e) =>
      e.name === "FunctionCall" &&
      e.args.data?.url?.startsWith("chrome-extension://") &&
      e.args.data.url.endsWith("/content.js"),
  );
  const frames = new Set(
    events
      .filter((e) => e.name === "AnimationFrame::Presentation")
      .map((e) => e.ts),
  );
  const vsync = events.flatMap((e) => {
    const input = e.args.event_latency;
    return input?.event_type === "KEY_PRESSED" && input.vsync_interval_ms
      ? [input.vsync_interval_ms]
      : [];
  });
  expect(vsync.length).toBeGreaterThan(0);
  const samples = [];
  let cursor = 0;
  // Skip the Backspace used only to reset the ordinary typing condition.
  for (let i = 0; i < keys.length; i += typing ? 2 : 1) {
    const key = keys[i];
    const until = keys[i + 1]?.ts ?? Infinity;
    let micros = 0;
    let end = key.ts;
    // Union content-script callback intervals. Include input handlers and
    // deferred positioning, not wall time spent waiting for a frame.
    while (cursor < calls.length && calls[cursor].ts < until) {
      const call = calls[cursor++];
      const finish = call.ts + (call.dur ?? 0);
      micros += Math.max(0, finish - Math.max(end, call.ts));
      end = Math.max(end, finish);
    }
    const duration = key.args.data?.duration;
    // Require actual compositor feedback for this event. An rAF callback
    // alone runs before paint. Headless feedback remains a display proxy.
    const frame =
      duration && frames.has(key.ts + Math.round(duration * 1000))
        ? duration
        : null;
    samples.push({
      start: key.ts - keys[0].ts,
      processing: micros / 1000,
      frame,
    });
  }
  const times = samples.flatMap((s) => (s.frame === null ? [] : [s.frame]));
  expect(times.length).toBeGreaterThanOrEqual(count * 0.95);
  if (unloaded) expect(calls).toHaveLength(0);
  else expect(samples.every((s) => s.processing > 0)).toBe(true);
  return {
    samples,
    summary: {
      hz: Math.round(1000 / percentiles(vsync).p50),
      processing: percentiles(samples.map((s) => s.processing)),
      presentations: times.length,
      frame: percentiles(times),
    },
  };
}

async function record(
  chat: Page,
  key: string | string[],
  typing: boolean,
  unloaded = false,
) {
  // Let Chrome finish reporting the setup shortcut and caret movement
  // before collecting EventTiming records for the measured keys.
  await chat.waitForTimeout(150);
  const session = await chat.context().newCDPSession(chat);
  const events: TraceEvent[] = [];
  session.on("Tracing.dataCollected", (batch) => {
    for (const event of batch.value) {
      if (
        isTraceEvent(event) &&
        [
          "EventTiming",
          "EventLatency",
          "AnimationFrame::Presentation",
          "FunctionCall",
        ].includes(event.name)
      )
        events.push(event);
    }
  });
  const done = new Promise<void>((resolve) =>
    session.once("Tracing.tracingComplete", () => resolve()),
  );
  // Deterministic jitter samples different phases of the refresh cycle.
  let seed = 37;
  const pause = async () => {
    seed = (seed * 16807) % 2147483647;
    await chat.waitForTimeout(31 + Math.floor((seed / 2147483647) * 20));
  };
  try {
    await session.send("Tracing.start", {
      categories: "devtools.timeline,benchmark",
      options: "record-as-much-as-possible",
    });
    for (let i = 0; i < count; i++) {
      await pause();
      await chat.keyboard.press(typeof key === "string" ? key : key[i]);
      await pause();
      if (typing) await chat.keyboard.press("Backspace");
    }
    await chat.waitForTimeout(110);
    await session.send("Tracing.end");
    await done;
    return measure(
      events.toSorted((a, b) => a.ts - b.ts),
      typing,
      unloaded,
    );
  } finally {
    await session.detach();
  }
}

for (const [name, key, character] of actions) {
  test(
    name + " vs ordinary typing on 200 confirmed details",
    async ({ chat, badge }, testInfo) => {
      test.setTimeout(150_000);
      const editor = chat.locator("#prompt-textarea");
      const controls = new ClosedShadow(chat, "datafog-inline-controls");
      await editor.fill(draft);
      const detected = async () =>
        expect
          .poll(async () => (await badge.state(".dot")).title, {
            timeout: 25_000,
          })
          .toMatch(detectedLabel);
      await detected();
      test.skip(
        process.env.DATAFOG_PERF_MAIN === "1" &&
          (await chat.locator("datafog-inline-controls").count()) === 0,
        "This main build has no inline review toolbar",
      );
      await editor.press("Control+Shift+Space");
      await expect
        .poll(async () => (await controls.state(".meta span")).text)
        .toBe("1 / " + count);
      // Hold Shift across the pass to measure only the 200 Tab presses.
      const backward = name === "Previous";
      if (backward) await chat.keyboard.down("Shift");
      const review = await record(chat, backward ? "Tab" : key, false);
      if (backward) await chat.keyboard.up("Shift");
      const navigation = name === "Next" || backward;
      const expected = navigation ? 1 : count;
      expect((await controls.state(".meta span")).text).toBe(
        expected + " / " + count,
      );
      const highlights = new ClosedShadow(chat, "datafog-highlights");
      const selector = navigation
        ? "[data-index]:not(.kept):not(.token)"
        : name === "Keep"
          ? ".kept"
          : ".token";
      expect((await highlights.state(selector)).matches).toBe(count);
      await chat.keyboard.press("Escape");
      expect(await editor.innerText()).toBe(draft);
      await detected();
      await editor.press("ControlOrMeta+End");
      const baseline = await record(chat, character, true);
      expect(await editor.innerText()).toBe(draft);
      await expect(chat.locator("#sent-count")).toHaveText("0");
      expect(review.summary.hz).toBe(baseline.summary.hz);
      const data = { name, key, character, count, review, baseline };
      const path = testInfo.outputPath(name + ".json");
      await writeFile(path, JSON.stringify(data));
      await testInfo.attach(name + ".json", {
        path,
        contentType: "application/json",
      });
      console.log(
        name,
        JSON.stringify({ review: review.summary, baseline: baseline.summary }),
      );
      if (reporting) return;
      const { p50, p95, p99 } = review.summary.processing;
      expect.soft(p50).toBeLessThanOrEqual(2);
      expect.soft(p95).toBeLessThanOrEqual(5);
      expect.soft(p99).toBeLessThanOrEqual(10);
    },
  );
}

test("ordinary typing with and without datafog", async ({
  extension,
  chat,
  badge,
}, testInfo) => {
  test.setTimeout(120_000);
  const editor = chat.locator("#prompt-textarea");
  const sentence = " please follow up on the project notes and share an update";
  const text = sentence
    .repeat(Math.ceil(count / sentence.length))
    .slice(0, count);
  const type = async (unloaded: boolean) => {
    await editor.fill(draft);
    if (!unloaded) {
      await expect
        .poll(async () => (await badge.state(".dot")).title, {
          timeout: 25_000,
        })
        .toMatch(detectedLabel);
    } else {
      await expect(chat.locator("datafog-badge")).toHaveCount(0);
    }
    await editor.evaluate((el) => {
      const selection = window.getSelection()!;
      selection.selectAllChildren(el);
      selection.collapseToEnd();
    });
    const data = await record(chat, Array.from(text), false, unloaded);
    expect(await editor.innerText()).toBe(draft + text);
    await expect(chat.locator("#sent-count")).toHaveText("0");
    return data;
  };
  const enabled = await type(false);
  await extension.unloadForBenchmark();
  await chat.reload();
  const without = await type(true);
  expect(enabled.summary.hz).toBe(without.summary.hz);
  const delta = enabled.summary.frame.p50 - without.summary.frame.p50;
  await writeFile(
    testInfo.outputPath("typing.json"),
    JSON.stringify({ enabled, without, delta, text }),
  );
  console.log(
    "Typing",
    JSON.stringify({
      enabled: enabled.summary,
      without: without.summary,
      delta,
    }),
  );
  if (!reporting) expect(delta).toBeLessThanOrEqual(2);
});
