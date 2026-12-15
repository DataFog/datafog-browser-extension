import { setIconButton } from "./icons";
import type { VaultStatus, ErrorResponse } from "./messages";
import {
  LABELS,
  addToList,
  removeFromList,
  loadSettings,
  type ListName,
} from "./settings";

const get = (id: string) => document.getElementById(id)!;
const lists = ["allowlist", "denylist"] as const;

function filter(name: ListName) {
  const group = get(name + "-group");
  const input = group.querySelector("input")!;
  const rows = group.querySelectorAll("li");
  group.querySelector(".total")!.textContent = String(rows.length);
  const searchable = rows.length > 10;
  input.placeholder =
    (searchable ? "Add or find a " : "Add a ") +
    (name === "allowlist" ? "value" : "phrase");
  const query = searchable ? input.value.trim().toLowerCase() : "";
  for (const row of rows)
    row.hidden = !row
      .firstElementChild!.textContent.toLowerCase()
      .includes(query);
  group.querySelector<HTMLElement>(".none")!.hidden =
    !query || !!group.querySelector("li:not([hidden])");
}

export function setupRules(enqueue: (task: () => Promise<void>) => void) {
  let revision = 0;
  const row = (value: string, scope: string, remove: () => Promise<void>) => {
    const li = document.createElement("li");
    const text = document.createElement("span");
    text.textContent = text.title = value;
    li.append(text);
    if (scope) {
      const tag = document.createElement("span");
      tag.className = "scope";
      tag.textContent = scope;
      li.append(tag);
    }
    const button = document.createElement("button");
    button.type = "button";
    button.className = "icon";
    setIconButton(button, "remove", "Remove " + value);
    button.addEventListener("click", () =>
      enqueue(async () => {
        await remove();
        await refresh();
      }),
    );
    li.append(button);
    return li;
  };
  async function refresh(added?: ListName) {
    const version = ++revision;
    const [settings, vault] = await Promise.all([
      loadSettings(),
      chrome.runtime.sendMessage<unknown, VaultStatus | ErrorResponse>({
        type: "vault-status",
      }),
    ]);
    if (version !== revision) return;
    const choices =
      vault && !("error" in vault) && vault.access === "ready"
        ? (vault.notSensitive ?? [])
        : [];
    get("not-sensitive").replaceChildren(
      ...choices.toReversed().map((choice) =>
        row(
          choice.value,
          LABELS[choice.entityType] ?? choice.entityType,
          async () => {
            const response = await chrome.runtime.sendMessage({
              type: "choice-clear",
              ...choice,
            });
            if (!response || response.error)
              throw new Error("choice_clear_failed");
          },
        ),
      ),
    );
    for (const name of lists) {
      const list = get(name);
      list.replaceChildren(
        ...settings[name]
          .toReversed()
          .map((value) =>
            row(value, name === "allowlist" ? "Any type" : "", () =>
              removeFromList(name, value),
            ),
          ),
      );
      if (added === name) {
        list.firstElementChild?.classList.add("added");
        list.parentElement!.scrollTop = 0;
      }
      filter(name);
    }
  }
  for (const name of lists) {
    const field = document.querySelector<HTMLInputElement>(
      "#" + name + "-value",
    )!;
    field.addEventListener("input", () => filter(name));
    get(name + "-add").addEventListener("submit", (event) => {
      event.preventDefault();
      const value = field.value;
      if (!value.trim()) return;
      enqueue(async () => {
        const result = await addToList(name, value);
        if (field.value === value) field.value = "";
        await refresh(result === "added" ? name : undefined);
        field.focus();
      });
    });
  }
  return refresh;
}
