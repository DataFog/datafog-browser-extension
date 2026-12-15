import { isPending, PENDING_UPDATE } from "./update";

async function applyPendingUpdate(): Promise<boolean> {
  chrome.runtime.reload();
  return true;
}

/** Settings offers a manual check. The sidebar stays quiet until Chrome has a download. */
export function setupUpdateControl(apply = applyPendingUpdate): void {
  const ready = document.getElementById("update")!;
  const version = document.getElementById("update-version")!;
  const action = document.querySelector<HTMLButtonElement>("#update-now")!;
  const status = document.getElementById("update-status")!;
  const check = document.querySelector<HTMLButtonElement>("#check-update");

  function show(pending: unknown) {
    const waiting = isPending(pending);
    ready.hidden = !waiting;
    version.textContent = waiting ? pending : "";
    if (check) check.hidden = waiting;
    status.textContent = "";
  }

  // Read and subscribe to the same saved download on both surfaces. Chrome can
  // finish an automatic download while a manual check is still in flight.
  let changed = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local" || !(PENDING_UPDATE in changes)) return;
    changed = true;
    show(changes[PENDING_UPDATE].newValue);
  });
  void chrome.storage.local
    .get(PENDING_UPDATE)
    .then((saved) => {
      if (changed) return;
      show(saved[PENDING_UPDATE]);
      if (!check && ready.hidden)
        chrome.runtime.requestUpdateCheck().catch(() => {});
    })
    .catch(() => {});

  action.addEventListener("click", async () => {
    action.disabled = true;
    status.textContent = "Preparing to restart DataFog…";
    try {
      if (await apply()) return;
      status.textContent =
        "Finish any drafts, reviews or processing in open tabs, then try again.";
    } catch {
      status.textContent = "Couldn’t restart DataFog. Try again later.";
    }
    action.disabled = false;
  });

  check?.addEventListener("click", async () => {
    check.disabled = true;
    status.textContent = "Checking for updates…";
    try {
      const self = await chrome.management.getSelf();
      if (self.installType === "development") {
        if (ready.hidden)
          status.textContent =
            "For this unpacked copy, replace the files in the same folder and choose Reload in chrome://extensions.";
        return;
      }
      const result = await chrome.runtime.requestUpdateCheck();
      if (!ready.hidden) return;
      if (result.status === "update_available" && isPending(result.version)) {
        // A manual check can resolve before onUpdateAvailable reaches the worker.
        // Make the download visible to other views before enabling restart.
        await chrome.storage.local.set({ [PENDING_UPDATE]: result.version });
        show(result.version);
      } else if (result.status === "no_update")
        status.textContent = "No updates available.";
      else
        status.textContent =
          "Try again later. Chrome also checks automatically.";
    } catch {
      if (ready.hidden)
        status.textContent = "Couldn’t check for updates. Try again later.";
    } finally {
      check.disabled = false;
    }
  });
}
