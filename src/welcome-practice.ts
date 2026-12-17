import { icon } from "./icons";
import { comparisonTooltip } from "./inline-tooltip";
import type { MaskAction } from "./mask-controls";

// Fixed examples only. No detector, vault, chat site or usage events.
const details = [
  { label: "Name", original: "Sarah Chen", type: "PERSON", id: "7KQ4ZM" },
  {
    label: "Email address",
    original: "sarah@example.com",
    type: "EMAIL",
    id: "8H2QPF",
  },
  {
    label: "Phone number",
    original: "415-555-0123",
    type: "PHONE",
    id: "V4ST3A",
  },
];

function value(index: number, choice: MaskAction) {
  const { original, type, id } = details[index];
  if (choice === "redact") return `[${type}]`;
  if (choice === "keep") return original;
  return `[[${type}_${id}]]`;
}

/** Keep the sample draft in memory across Back and Continue. */
export function createPractice(review: HTMLElement) {
  review.classList.add("practice");
  review.innerHTML = `
    <div class="practice-panel">
      <div class="practice-top">
        <span class="practice-label">Sample draft</span>
        <button type="button" data-act="start" aria-keyshortcuts="Control+Shift+Space">Review <b>3</b> details</button>
      </div>
      <div class="practice-choices" role="group" aria-label="Action for active detail" hidden>
        <span class="practice-label" role="status"></span>
        <button type="button" data-choice="replace" aria-keyshortcuts="M">Mask <kbd aria-hidden="true">M</kbd></button>
        <button type="button" data-choice="redact" aria-keyshortcuts="R">Redact <kbd aria-hidden="true">R</kbd></button>
        <button type="button" data-choice="keep" aria-keyshortcuts="Space">Keep <kbd aria-hidden="true">Space</kbd></button>
      </div>
      <div class="practice-draft" tabindex="-1" role="group" aria-label="Sample draft" aria-describedby="practice-hint">
        Write a follow-up for <button type="button" data-detail="0"></button>.
        Ask if <button type="button" data-detail="1"></button> and <button type="button" data-detail="2"></button> are still correct.
      </div>
      <div class="practice-controls" role="group" aria-label="Review controls" hidden>
        <button type="button" data-act="prev" aria-label="Previous detail" aria-keyshortcuts="Shift+Tab">${icon("arrow", 14)}</button>
        <button type="button" data-act="next" aria-label="Next detail" aria-keyshortcuts="Tab">Next <kbd aria-hidden="true">Tab</kbd></button>
        <button type="button" data-act="exit" aria-keyshortcuts="Escape">Exit <kbd aria-hidden="true">Esc</kbd></button>
        <button type="button" data-act="apply" aria-keyshortcuts="Enter"><span></span><kbd aria-hidden="true">↵</kbd></button>
      </div>
      <div class="practice-result" hidden>
        <span role="status"></span>
        <button type="button" data-act="undo">${icon("undo", 14)} Undo</button>
      </div>
    </div>
    <p id="practice-hint">During review, Enter applies changes without sending. Esc cancels.</p>`;

  const find = (selector: string) =>
    review.querySelector<HTMLElement>(selector)!;
  const action = (name: string) => find(`[data-act="${name}"]`);
  const choice = (name: MaskAction) =>
    review.querySelector<HTMLButtonElement>(`[data-choice="${name}"]`)!;
  const draft = find(".practice-draft");
  const choices = find(".practice-choices");
  const result = find(".practice-result");
  const highlights = Array.from(
    review.querySelectorAll<HTMLButtonElement>("[data-detail]"),
  );
  const modes = ["replace", "redact", "keep"] as const;
  comparisonTooltip(choice("replace"), choice("redact"), choices);

  // Unconfirmed details default to Mask on Apply, as in the real review.
  let phase: "idle" | "review" | "applied" = "idle";
  let index = 0;
  const decisions: (MaskAction | undefined)[] = [];
  const selected = (i: number) => decisions[i] ?? "replace";

  function render() {
    review.dataset.phase = phase;
    const active = phase === "review";
    const applied = phase === "applied";
    find(".practice-top").hidden = phase !== "idle";
    choices.hidden = !active;
    find(".practice-controls").hidden = !active;
    result.hidden = !applied;
    if (!active) find("#df-compare").hidden = true;
    const count = details.filter((_, i) => selected(i) !== "keep").length;
    find(".practice-choices .practice-label").textContent =
      `${details[index].label} · ${index + 1} / ${details.length}`;
    for (const mode of modes)
      choice(mode).setAttribute(
        "aria-pressed",
        String(selected(index) === mode),
      );
    highlights.forEach((button, i) => {
      const transform = applied || decisions[i] !== undefined;
      button.textContent = transform
        ? value(i, selected(i))
        : details[i].original;
      button.classList.toggle(
        "practice-token",
        transform && selected(i) !== "keep",
      );
      button.classList.toggle("practice-kept", decisions[i] === "keep");
      button.setAttribute("aria-current", String(active && i === index));
      button.disabled = applied;
    });
    action("apply").querySelector("span")!.textContent = count
      ? `Apply ${count}`
      : "Done";
    result.querySelector("span")!.textContent = count
      ? `${count} protected · Nothing sent`
      : "Draft unchanged";
    if (active) draft.focus({ preventScroll: true });
    if (applied) action("undo").focus({ preventScroll: true });
  }

  function start(i: number) {
    phase = "review";
    index = i;
    render();
  }
  function reset() {
    phase = "idle";
    decisions.length = 0;
    render();
    action("start").focus({ preventScroll: true });
  }
  function choose(mode: MaskAction) {
    decisions[index] = mode;
    start(Math.min(index + 1, details.length - 1));
  }
  function move(delta: number) {
    start((index + delta + details.length) % details.length);
  }
  function apply() {
    phase = "applied";
    render();
  }
  action("start").addEventListener("click", () => start(0));
  highlights.forEach((button, i) =>
    button.addEventListener("click", () => start(i)),
  );
  for (const mode of modes)
    choice(mode).addEventListener("click", () => choose(mode));
  action("prev").addEventListener("click", () => move(-1));
  action("next").addEventListener("click", () => move(1));
  action("exit").addEventListener("click", reset);
  action("apply").addEventListener("click", apply);
  action("undo").addEventListener("click", reset);
  render();

  let step = "";
  review.addEventListener("keydown", (event) => {
    if (
      step !== "practice" ||
      event.defaultPrevented ||
      event.isComposing ||
      event.metaKey ||
      event.altKey
    )
      return;
    const key = event.key.toLowerCase();
    // Applying moves focus to Undo. A held Enter must not trigger it.
    if (key === "enter" && event.repeat) {
      event.preventDefault();
      return;
    }
    if (phase === "idle" && key === " " && event.ctrlKey && event.shiftKey) {
      event.preventDefault();
      if (!event.repeat) start(0);
      return;
    }
    // Tab cycles through the draft only while it owns focus. Escape returns
    // focus to Review, where normal keyboard navigation resumes.
    if (
      phase !== "review" ||
      event.ctrlKey ||
      (event.shiftKey && key !== "tab")
    )
      return;
    if (key === "escape") reset();
    else if (event.target !== draft) return;
    else if (key === "tab") move(event.shiftKey ? -1 : 1);
    else if (key === "enter") {
      apply();
    } else if (key === "m" || key === "r" || key === " ") {
      if (!event.repeat)
        choose(key === "m" ? "replace" : key === "r" ? "redact" : "keep");
    } else return;
    event.preventDefault();
  });

  return {
    show(next: string) {
      if (step === next) return;
      if (next === "practice") {
        const target =
          phase === "review"
            ? draft
            : action(phase === "applied" ? "undo" : "start");
        target.focus();
      }
      step = next;
    },
  };
}
