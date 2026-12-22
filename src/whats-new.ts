/** Only public, curated changelog highlights are embedded by build.mjs. */
interface Announcement {
  version: string;
  headline: string;
  items: string[];
}
declare const DATAFOG_WHATS_NEW: Announcement[];

const SEEN = "lastSeenAnnouncement";

export function setupWhatsNew(): void {
  const notes = DATAFOG_WHATS_NEW;
  if (!notes.length) return;

  const trigger = document.querySelector<HTMLButtonElement>("#whats-new")!;
  const dialog = document.querySelector<HTMLDialogElement>("#release-notes")!;
  const history = document.querySelector<HTMLSelectElement>("#news-history")!;
  const version = document.getElementById("news-version")!;
  const title = document.getElementById("news-headline")!;
  const list = document.getElementById("news-highlights")!;
  dialog
    .querySelector("header")!
    .prepend(trigger.querySelector("svg")!.cloneNode(true));

  // The beta's numeric Chrome version deliberately stays below the public release.
  const beta = chrome.runtime.getManifest().version_name;
  const labels = notes.map((note) =>
    note.version === "Unreleased" ? (beta ?? "Preview") : note.version,
  );
  const latest =
    labels[0] === "Preview" ? "preview:" + notes[0].headline : labels[0];
  version.textContent = labels[0];
  if (notes.length > 1) {
    version.hidden = true;
    history.hidden = false;
    for (const label of labels) {
      const option = document.createElement("option");
      option.textContent = label;
      history.append(option);
    }
    history.addEventListener("change", () =>
      render(notes[history.selectedIndex]),
    );
  }

  function render(note: Announcement) {
    const text = document.createElement("span");
    text.textContent = note.headline;
    title.replaceChildren(text);
    list.replaceChildren(
      ...note.items.map((item) => {
        const li = document.createElement("li");
        li.textContent = item;
        return li;
      }),
    );
  }

  function setUnread(unread: boolean) {
    trigger.dataset.unread = String(unread);
    trigger.setAttribute(
      "aria-label",
      unread ? "What’s new, unread" : "What’s new",
    );
    if (unread) trigger.classList.add("play");
  }
  trigger.addEventListener("animationend", (event) => {
    if (event.animationName === "news-spark") trigger.classList.remove("play");
  });
  for (const event of ["pointerenter", "focus"])
    trigger.addEventListener(event, () => trigger.classList.add("play"));
  trigger.addEventListener("click", () => {
    history.selectedIndex = 0;
    render(notes[0]);
    dialog.showModal();
    if (trigger.dataset.unread !== "false") {
      setUnread(false);
      // Storage can be unavailable. Keep the notes usable in this panel.
      void chrome.storage.local.set({ [SEEN]: latest }).catch(() => {});
    }
  });
  trigger.hidden = false;
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && SEEN in changes)
      setUnread(changes[SEEN].newValue !== latest);
  });
  void chrome.storage.local
    .get(SEEN)
    .then((stored) => {
      if (!trigger.hasAttribute("data-unread"))
        setUnread(stored[SEEN] !== latest);
    })
    .catch(() => {});
}
