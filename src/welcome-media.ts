import { iconLabel } from "./icons";

/** A silent clip owned by one step. Respect an explicit pause across Back. */
export function welcomeMedia(
  root: HTMLElement,
  reducedMotion: Pick<
    MediaQueryList,
    "matches" | "addEventListener" | "removeEventListener"
  > = window.matchMedia("(prefers-reduced-motion: reduce)"),
) {
  const video = root.querySelector("video")!;
  const playback = root.querySelector<HTMLButtonElement>(".playback")!;
  const status = root.querySelector<HTMLElement>('[role="status"]')!;
  let visible = false;
  let request = 0;
  let desired = false;
  let userPaused = false;

  function syncPlayback(): void {
    const playing = !video.paused && !video.ended;
    const label = playing ? "Pause demonstration" : "Play demonstration";
    playback.innerHTML = iconLabel(playing ? "pause" : "play", label);
    playback.setAttribute("aria-label", label);
  }
  function pause(): void {
    request++;
    desired = false;
    video.pause();
    syncPlayback();
  }
  async function play(): Promise<void> {
    if (!visible || document.hidden) return;
    const mine = ++request;
    desired = true;
    status.textContent = "";
    try {
      await video.play();
      if (!desired || !visible || document.hidden) video.pause();
    } catch {
      if (mine === request)
        status.textContent =
          "The demo couldn't play. You can still follow the preview and caption.";
    }
    syncPlayback();
  }

  video.muted = true;
  video.loop = true;
  for (const event of ["play", "pause", "ended"])
    video.addEventListener(event, syncPlayback);
  playback.addEventListener("click", () => {
    userPaused = !video.paused && !video.ended;
    if (userPaused) pause();
    else void play();
  });
  const visibilityChanged = () => {
    if (document.hidden) pause();
  };
  const motionChanged = () => {
    if (!reducedMotion.matches) return;
    pause();
    video.load();
  };
  document.addEventListener("visibilitychange", visibilityChanged);
  reducedMotion.addEventListener("change", motionChanged);
  syncPlayback();
  return {
    setVisible(next: boolean) {
      if (next === visible) return;
      visible = next;
      if (!visible) pause();
      else if (!reducedMotion.matches && !userPaused) void play();
    },
    dispose() {
      visible = false;
      pause();
      document.removeEventListener("visibilitychange", visibilityChanged);
      reducedMotion.removeEventListener("change", motionChanged);
    },
  };
}
