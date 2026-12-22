// @vitest-environment happy-dom
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { welcomeMedia } from "./welcome-media";
const BODY = readFileSync("welcome.html", "utf8")
  .split("<body>")[1]
  .split("<script")[0];
let dispose: (() => void) | undefined;
beforeEach(() => {
  document.body.innerHTML = BODY;
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
});
afterEach(() => {
  dispose?.();
  dispose = undefined;
  vi.restoreAllMocks();
});
function setup(reduced = false, step = "intro") {
  const root = document.querySelector<HTMLElement>(
    `[data-step="${step}"] .clip`,
  )!;
  const video = root.querySelector("video")!;
  const playback = { paused: true };
  const load = vi.spyOn(video, "load").mockImplementation(() => {});
  vi.spyOn(video, "paused", "get").mockImplementation(() => playback.paused);
  vi.spyOn(video, "pause").mockImplementation(() => {
    playback.paused = true;
    video.dispatchEvent(new Event("pause"));
  });
  const play = vi.spyOn(video, "play").mockImplementation(async () => {
    playback.paused = false;
    video.dispatchEvent(new Event("play"));
  });
  let motionChange: () => void = vi.fn();
  const preference = {
    matches: reduced,
    addEventListener: vi.fn((_event: string, listener: () => void) => {
      motionChange = listener;
    }),
    removeEventListener: vi.fn(),
  };
  // Only the media-query members used by the controller are relevant here.
  const controller = welcomeMedia(root, preference);
  dispose = () => controller.dispose();
  return {
    root,
    playback,
    play,
    video,
    load,
    controller,
    preference,
    motionChange: () => motionChange(),
    button: root.querySelector<HTMLButtonElement>(".playback")!,
  };
}

test.each([
  ["intro", "replace"],
  ["inline", "inline"],
  ["pdf", "upload"],
])("%s has its own silent local clip and accessible controls", (step, name) => {
  const { video, button } = setup(false, step);
  expect(video.muted).toBe(true);
  expect(video.loop).toBe(true);
  expect(video.autoplay).toBe(false);
  expect(video.getAttribute("poster")).toBe(`assets/onboarding/${name}.png`);
  expect(video.querySelector("source")!.getAttribute("src")).toBe(
    `assets/onboarding/${name}.webm`,
  );
  expect(button.getAttribute("aria-controls")).toBe(video.id);
  for (const attribute of ["aria-labelledby", "aria-describedby"]) {
    expect(
      document
        .getElementById(video.getAttribute(attribute)!)
        ?.textContent?.trim(),
    ).toBeTruthy();
  }
});
test("playback only starts on its own screen and remembers Pause on Back", async () => {
  const state = setup();
  expect(state.play).not.toHaveBeenCalled();
  state.controller.setVisible(true);
  await Promise.resolve();
  expect(state.play).toHaveBeenCalledOnce();
  expect(state.button.textContent).toBe("Pause demonstration");
  state.button.click();
  expect(state.video.paused).toBe(true);
  expect(state.button.textContent).toBe("Play demonstration");
  state.controller.setVisible(false);
  state.controller.setVisible(true);
  expect(state.play).toHaveBeenCalledOnce();
  state.button.click();
  await Promise.resolve();
  expect(state.video.paused).toBe(false);
  state.controller.setVisible(false);
  expect(state.video.paused).toBe(true);
});
test("reduced motion starts with posters and allows explicit playback", async () => {
  const state = setup(true);
  state.controller.setVisible(true);
  expect(state.play).not.toHaveBeenCalled();
  state.button.click();
  await Promise.resolve();
  expect(state.video.paused).toBe(false);
  state.button.click();
  expect(state.video.paused).toBe(true);
});
test("hidden pages stop playback", async () => {
  const state = setup();
  state.controller.setVisible(true);
  await Promise.resolve();
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  document.dispatchEvent(new Event("visibilitychange"));
  expect(state.video.paused).toBe(true);
});
test("turning reduced motion on pauses playback and restores poster state", async () => {
  const state = setup();
  state.controller.setVisible(true);
  await Promise.resolve();
  state.preference.matches = true;
  state.motionChange();
  expect(state.video.paused).toBe(true);
  expect(state.load).toHaveBeenCalledOnce();
  state.preference.matches = false;
  state.motionChange();
  expect(state.play).toHaveBeenCalledOnce();
});
test("a late play promise cannot restart a hidden clip and failures keep readable fallback", async () => {
  const state = setup();
  let finish!: () => void;
  state.play.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  state.controller.setVisible(true);
  state.controller.setVisible(false);
  finish();
  await Promise.resolve();
  expect(state.video.paused).toBe(true);
  state.play.mockRejectedValueOnce(new Error("media unavailable"));
  state.controller.setVisible(true);
  await Promise.resolve();
  expect(state.root.querySelector('[role="status"]')!.textContent).toContain(
    "follow the preview",
  );
  expect(state.root.querySelector("figcaption")!.textContent?.trim()).toBe(
    "Play demonstration",
  );
});

test("a late earlier play does not cancel a newer explicit play of the same clip", async () => {
  const state = setup();
  let finish!: () => void;
  state.play.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        state.playback.paused = false;
        finish = resolve;
      }),
  );
  state.controller.setVisible(true);
  state.button.click();
  expect(state.video.paused).toBe(true);
  state.button.click();
  await Promise.resolve();
  expect(state.video.paused).toBe(false);
  finish();
  await Promise.resolve();
  expect(state.video.paused).toBe(false);
  expect(state.button.textContent).toBe("Pause demonstration");
});
