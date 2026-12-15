import { newerVersion } from "./update";

const PENDING_NOTE = "pendingReleaseNote";

interface FeatureRelease {
  version: string;
  summary: string;
  demo?: { clip: "upload" | "replace" | "copy" | "originals"; label: string };
}

// Only ship a note with a feature release that needs one. Match the exact
// manifest version so subsequent patches stay quiet, even across skipped builds.
const releases: FeatureRelease[] = [
  {
    version: "1.4.0",
    summary:
      "Review a masked PDF in Preview, switch to Original to select more text, then find saved originals in Vault.",
    demo: { clip: "upload", label: "See how to mask a PDF" },
  },
];

export async function queueReleaseNote(
  previousVersion?: string,
): Promise<void> {
  const { version } = chrome.runtime.getManifest();
  if (
    newerVersion(version, previousVersion) &&
    releases.some((note) => note.version === version)
  )
    await chrome.storage.local.set({ [PENDING_NOTE]: version });
}

/** Claim one announcement across all per-tab side panels, without moving focus. */
export function setupReleaseNote(): void {
  const { version } = chrome.runtime.getManifest();
  const note = releases.find((item) => item.version === version);
  if (!note) return;
  const panel = document.getElementById("whats-new")!;
  const show = () => {
    if (document.hidden || !panel.hidden) return;
    void navigator.locks
      .request(PENDING_NOTE, async () => {
        const saved = await chrome.storage.local.get(PENDING_NOTE);
        if (saved[PENDING_NOTE] !== version || document.hidden) return;
        await chrome.storage.local.remove(PENDING_NOTE);
        document.getElementById("release-version")!.textContent = version;
        document.getElementById("release-summary")!.textContent = note.summary;
        const demo = panel.querySelector("details")!;
        const video = demo.querySelector("video")!;
        if (note.demo) {
          const path = "assets/onboarding/" + note.demo.clip;
          video.poster = path + ".png";
          video.src = path + ".webm";
          video.setAttribute("aria-label", note.demo.label);
          demo.querySelector("summary")!.textContent = note.demo.label;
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
