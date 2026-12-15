// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { beforeEach, afterEach, test, expect, vi } from "vitest";
import { queueReleaseNote, setupReleaseNote } from "./release-note";

// Exercise the same feature upgrade even when a later build ships no note.
vi.mock("./feature-release.json", () => ({
  default: {
    version: "1.4.0",
    summary: "Review your PDF in Preview.",
    clip: "upload",
    label: "See how to mask a PDF",
  },
}));

let version: string;
let pendingReleaseNote: string | undefined;
let change: (changes: object, area: string) => void;
let lock: Promise<void>;

beforeEach(() => {
  version = "1.4.0";
  pendingReleaseNote = undefined;
  document.body.innerHTML = readFileSync("panel.html", "utf8")
    .split("<body>")[1]
    .split("<script")[0];
  lock = Promise.resolve();
  vi.stubGlobal("navigator", {
    locks: {
      request: (_: string, callback: () => Promise<void>) => {
        lock = lock.then(callback);
        return lock;
      },
    },
  });
  vi.stubGlobal("chrome", {
    runtime: { getManifest: () => ({ version }) },
    storage: {
      local: {
        get: async () => ({ pendingReleaseNote }),
        set: async (items: { pendingReleaseNote: string }) => {
          pendingReleaseNote = items.pendingReleaseNote;
        },
        remove: async () => {
          pendingReleaseNote = undefined;
        },
      },
      onChanged: {
        addListener: (listener: typeof change) => {
          change = listener;
        },
      },
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const note = () => document.getElementById("whats-new")!;
test.each([
  [undefined, "1.4.0"],
  ["1.4.0", "1.4.0"],
  ["1.4.1", "1.4.0"],
  ["1.3.0", "1.4.1"],
  ["1.3.0", "1.5.0"],
])("no feature announcement from %s to %s", async (previous, current) => {
  version = current;
  await queueReleaseNote(previous);
  setupReleaseNote();
  await lock;
  expect(pendingReleaseNote).toBeUndefined();
  expect(note().hidden).toBe(true);
});

test("a feature upgrade is claimed once and dismissed without replaying the bundled demo", async () => {
  await queueReleaseNote("1.3.0");
  expect(pendingReleaseNote).toBe("1.4.0");
  setupReleaseNote();
  await lock;
  expect(note().hidden).toBe(false);
  expect(note().textContent).toContain("1.4.0");
  const video = note().querySelector("video")!;
  expect(video.getAttribute("src")).toBe("assets/onboarding/upload.webm");
  expect(video.autoplay).toBe(false);
  expect(video.controls).toBe(true);
  expect(note().querySelector("details")!.open).toBe(false);
  document.getElementById("dismiss-release")!.click();
  expect(note().hidden).toBe(true);
  expect(pendingReleaseNote).toBeUndefined();
  setupReleaseNote();
  await lock;
  expect(note().hidden).toBe(true);
});

test("handles a panel that opens before the update event", async () => {
  setupReleaseNote();
  await lock;
  expect(note().hidden).toBe(true);
  await queueReleaseNote("1.3.0");
  change({ pendingReleaseNote: { newValue: pendingReleaseNote } }, "local");
  await lock;
  expect(note().hidden).toBe(false);
});
