export type MaskAction = "replace" | "redact" | "keep";
export function actionControl(
  label: string,
  current: MaskAction | undefined,
  change: (action: MaskAction) => void,
  busy = false,
  reason?: string,
) {
  const group = document.createElement("span");
  group.className = "seg";
  group.setAttribute("role", "group");
  group.setAttribute("aria-label", label);
  for (const [action, title] of [
    ["replace", "Reversible mask"],
    ["redact", "Mask"],
    ["keep", "Keep"],
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.dataset.mode = action;
    button.textContent = title;
    button.setAttribute("aria-pressed", String(action === current));
    button.disabled = busy;
    if (action === "replace" && reason) {
      button.disabled = true;
      button.title = reason;
      button.setAttribute("aria-description", reason);
    }
    button.addEventListener("click", () => change(action));
    group.append(button);
  }
  return group;
}

export function heading(total: number, added: number) {
  return added
    ? `${total - added} found, ${added} added by you`
    : `${total} found`;
}

export function explanation(action: MaskAction | undefined) {
  switch (action) {
    case "replace":
      return "Originals are saved to your vault and restored in answers";
    case "redact":
      return "Originals aren't saved and can't be restored";
    case "keep":
      return "Everything is sent as typed";
    default:
      return "Reversible mask saves the original to your vault. Mask doesn't.";
  }
}
