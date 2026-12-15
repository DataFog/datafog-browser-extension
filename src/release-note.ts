import announcement from "./feature-release.json";
import { newerVersion } from "./update";

const PENDING_NOTE = "pendingReleaseNote";

// A release without a curated announcement ships an empty object.
const note: {
  version?: string;
  summary?: string;
  clip?: string;
  label?: string;
} = announcement;

export async function queueReleaseNote(
  previousVersion?: string,
): Promise<void> {
  const { version } = chrome.runtime.getManifest();
  if (
    newerVersion(version, previousVersion) &&
    note.version === version &&
    note.summary
  )
    await chrome.storage.local.set({ [PENDING_NOTE]: version });
}

/** Claim one announcement across all per-tab side panels, without moving focus. */
export function setupReleaseNote(): void {
  const { version } = chrome.runtime.getManifest();
  const { summary, clip, label } = note;
  if (note.version !== version || !summary) return;
  const panel = document.getElementById("whats-new")!;
  const show = () => {
    if (document.hidden || !panel.hidden) return;
    void navigator.locks
      .request(PENDING_NOTE, async () => {
        const saved = await chrome.storage.local.get(PENDING_NOTE);
        if (saved[PENDING_NOTE] !== version || document.hidden) return;
        await chrome.storage.local.remove(PENDING_NOTE);
        document.getElementById("release-version")!.textContent = version;
        document.getElementById("release-summary")!.textContent = summary;
        const demo = panel.querySelector("details")!;
        const video = demo.querySelector("video")!;
        if (clip && label) {
          const path = "assets/onboarding/" + clip;
          video.poster = path + ".png";
          video.src = path + ".webm";
          video.setAttribute("aria-label", label);
          demo.querySelector("summary")!.textContent = label;
          demo.addEventListener("toggle", () => {
            if (!demo.open) video.pause();
          });
          demo.hidden = false;
        }
        document
          .getElementById("dismiss-release")!
          .addEventListener("click", () => {
            video.pause();
            panel.hidden = true;
          });
        panel.hidden = false;
      })
      .catch(() => {});
  };
  // The first panel might open before onInstalled finishes, or in a hidden tab.
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes[PENDING_NOTE]?.newValue === version) show();
  });
  document.addEventListener("visibilitychange", show);
  show();
}
