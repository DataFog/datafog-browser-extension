/** Finding preview list and bulk-control rendering for the draft popup. */

import { icon } from "./icons";
import { actionControl, explanation, type MaskAction } from "./mask-controls";
import { LABELS } from "./settings";

export interface PreviewItem {
  original: string;
  marker: string;
  entityType?: string;
  kept?: boolean;
  action?: MaskAction;
  added?: string;
}

export function modeOf(item: PreviewItem): MaskAction {
  return item.kept ? "keep" : (item.action ?? "replace");
}

/** Callbacks updating Badge state after preview() renders controls. */
export interface PreviewCallbacks {
  isFlagged: (phrase: string) => boolean;
  onFlag: (phrase: string, checked: boolean) => void;
  onFocusTarget: (selector: string) => void;
  onMode?: (original: string, mode: MaskAction) => void;
  onModeAll?: (mode: MaskAction) => void;
}

/**
 * Group repeated values for display only and render the preview list and bulk
 * controls. Core still reviews every occurrence.
 *
 * @param previewList The list container for finding rows.
 * @param bulk The container for the bulk action header.
 * @param findings Findings to group and render.
 * @param callbacks Callbacks that update Badge state when controls change.
 * @returns Counts of chosen (non-kept), redacted and user-added findings.
 */
export function renderPreview(
  previewList: HTMLUListElement,
  bulk: HTMLElement,
  findings: readonly PreviewItem[],
  callbacks: PreviewCallbacks,
): { chosen: number; redactions: number; added: number } {
  const groups = new Map<string, PreviewItem[]>();
  for (const finding of findings) {
    const key = finding.added ?? finding.original;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(finding);
  }
  const chosen = findings.filter((item) => modeOf(item) !== "keep").length;
  const redactions = findings.filter(
    (item) => modeOf(item) === "redact",
  ).length;
  const added = findings.filter((item) => item.added).length;
  const ordered = Array.from(groups.values()).toSorted(
    ([a], [b]) =>
      Number(!!a.added) - Number(!!b.added) ||
      (groups.size > 6
        ? (a.entityType ?? "").localeCompare(b.entityType ?? "")
        : 0),
  );
  previewList.hidden = !findings.length;
  previewList.replaceChildren();
  let previousType: string | undefined;
  for (const [index, items] of ordered.entries()) {
    const { original, entityType, added: addedPhrase, marker } = items[0];
    const mode = modeOf(items[0]);
    const row = document.createElement("li");
    const details = document.createElement("div");
    details.className = "detail";
    const type = document.createElement("span");
    type.className = "type";
    const label = addedPhrase
      ? "Added by you"
      : entityType
        ? (LABELS[entityType] ?? entityType)
        : "";
    if (groups.size <= 6 || label !== previousType || addedPhrase)
      type.textContent = label;
    previousType = label;
    if (items.length > 1) {
      const repeat = document.createElement("span");
      repeat.className = "repeat";
      repeat.textContent = "×" + items.length;
      type.append(repeat);
    }
    const pair = document.createElement("div");
    pair.className = "value-pair";
    const value = document.createElement("span");
    value.className = "original";
    value.title = value.textContent = original;
    const to = document.createElement("span");
    to.className = "to";
    const token = document.createElement("span");
    if (mode === "keep") {
      token.className = "kept-token";
      token.textContent = "kept as typed";
    } else {
      to.innerHTML = icon("arrow", 14) + '<span class="sr"> → </span>';
      token.className = "token";
      token.title = token.textContent = marker;
    }
    to.append(token);
    pair.append(value, to);
    details.append(type, pair);
    row.dataset.kept = String(mode === "keep");
    row.dataset.row = String(index);
    row.append(
      details,
      actionControl("Action for " + original, mode, (choice) => {
        callbacks.onFocusTarget(
          `[data-row="${index}"] [data-mode="${choice}"]`,
        );
        callbacks.onMode?.(original, choice);
      }),
    );
    if (addedPhrase) {
      const flag = document.createElement("label");
      flag.className = "flagopt";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = callbacks.isFlagged(addedPhrase);
      box.addEventListener("change", () => {
        callbacks.onFlag(addedPhrase, box.checked);
      });
      flag.append(box, "Always flag this phrase");
      row.append(flag);
    }
    previewList.append(row);
  }
  bulk.hidden = groups.size < 2;
  bulk.replaceChildren();
  if (!bulk.hidden) {
    const current = findings.every(
      (item) => modeOf(item) === modeOf(findings[0]),
    )
      ? modeOf(findings[0])
      : undefined;
    const note = document.createElement("p");
    if (current === "keep") {
      note.className = "kept-token";
      note.textContent = "All kept as typed";
    } else note.textContent = explanation(current);
    const title = document.createElement("strong");
    title.textContent = "All details";
    bulk.append(
      title,
      actionControl("Action for all listed details", current, (choice) => {
        callbacks.onFocusTarget(`.bulk [data-mode="${choice}"]`);
        callbacks.onModeAll?.(choice);
      }),
      note,
    );
  }
  return { chosen, redactions, added };
}
