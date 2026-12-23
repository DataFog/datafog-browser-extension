/** Composer review controls. Draft text and the pending edits stay with the caller. */
import { icon, SR_ONLY } from "./icons";
import { selectionRects, type SelectedText } from "./inline-selection";
import type { MaskAction } from "./mask-controls";
import { VAULT_DOWN_REASON } from "./notices";
import { LABELS } from "./settings";
import { followTheme, unfollowTheme } from "./theme";
import { HOST_TOKENS } from "./tokens";

export type InlineState =
  | { kind: "hidden" }
  | { kind: "idle"; selection: SelectedText | null; shortcuts: boolean }
  | {
      kind: "active";
      index: number;
      total: number;
      entityType: string;
      action?: MaskAction;
      count: number;
      shortcuts: boolean;
      busy?: boolean;
      pending?: boolean;
      maskOnly?: boolean;
      manual?: boolean;
      flagged?: boolean;
      error?: string;
    }
  | { kind: "done"; protected: number; kept: number };

interface Actions {
  selection: () => void;
  choose: (action: MaskAction) => void;
  move: (step: 1 | -1) => void;
  exit: () => void;
  apply: () => void;
  flag: (on: boolean) => void;
  undo: () => void;
  tooltip?: (
    mask: HTMLButtonElement,
    redact: HTMLButtonElement,
    root: ShadowRoot,
  ) => void;
}

const STYLE = `
  :host { all: initial; }
  ${HOST_TOKENS}
  ${SR_ONLY}
  [hidden] { display: none !important; }
  .dock {
    position: fixed; z-index: 2147483647; width: max-content; max-width: calc(100vw - 16px);
    display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px;
    font: 500 13px/1.4 var(--df-sans); color: var(--df-text); user-select: none;
  }
  .dock * { box-sizing: border-box; }
  .dock:has(.review:not([hidden])) {
    container-type: inline-size;
    width: min(744px, var(--available, 100vw));
  }
  .dock:has(.review.no-keys:not([hidden])) { width: min(550px, var(--available, 100vw)); }
  .review, .toast, .error {
    display: flex; align-items: center; gap: 3px; padding: 5px;
    background: var(--df-surface); border: 1px solid var(--df-line); border-radius: 15px;
    box-shadow: 0 3px 12px #00000012, 0 1px 3px #00000008;
  }
  .review { position: relative; flex-wrap: wrap; }
  .choices, .navigation { display: flex; gap: 3px; align-items: center; }
  .choices { min-width: 0; flex: 1; }
  .meta {
    display: flex; flex: 1; align-items: center; justify-content: space-between; gap: 6px;
    padding: 0 10px 0 8px; margin-right: 3px;
    border-right: 1px solid var(--df-line); text-transform: uppercase;
    font: 500 11px/1.4 var(--df-mono); color: var(--df-muted); white-space: nowrap;
    min-width: 0;
  }
  .meta b { font-weight: 600; letter-spacing: .04em; color: var(--df-text); overflow: hidden; text-overflow: ellipsis; }
  button {
    display: inline-flex; justify-content: center; align-items: center; gap: 6px;
    padding: 7px 8px; min-height: 33px; white-space: nowrap; margin: 0;
    background: transparent; border: none; border-radius: 9px; color: inherit;
    font: inherit; cursor: pointer;
  }
  button:not(.primary):hover { background: var(--df-hover); }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--df-focus); outline-offset: 1px; }
  button[aria-pressed=true] {
    background: var(--df-raised); box-shadow: inset 0 0 0 1px var(--df-muted);
  }
  button:disabled { opacity: .55; cursor: default; }
  kbd {
    font: 500 11px/17px var(--df-sans); background: var(--df-surface); color: var(--df-muted);
    border: 1px solid var(--df-line); border-radius: 5px; min-width: 18px; padding: 0 4px;
  }
  .navigation::before {
    content: ""; border-left: 1px solid var(--df-line); height: 17px; margin: 0 3px;
  }
  .chevron { width: 30px; padding: 0; }
  .chevron::before {
    content: ""; width: 7px; height: 7px; border: solid currentColor;
    border-width: 0 1.6px 1.6px 0; transform: translateX(-1px) rotate(-45deg);
  }
  [data-act=prev]::before { transform: translateX(1px) rotate(135deg); }
  .primary {
    background: var(--df-text); color: var(--df-surface);
    padding: 0 11px; height: 34px;
  }
  .primary:hover { box-shadow: 0 0 0 2px var(--df-line); }
  .primary kbd { background: transparent; border-color: currentColor; color: inherit; }
  [data-act=apply] { min-width: 106px; }
  [data-act=apply]:disabled kbd { display: none; }
  .no-keys [data-act=apply] { min-width: 88px; }
  label {
    display: flex; align-items: center; justify-content: center; gap: 6px;
    color: var(--df-muted); font-size: 12px; cursor: pointer; padding: 5px;
    order: -1; flex-basis: 100%;
  }
  .below label { order: 1; }
  input { margin: 0; accent-color: var(--df-focus); width: 15px; height: 15px; cursor: pointer; }
  .toast { gap: 8px; padding: 4px 6px 4px 13px; }
  .toast svg, .toast button { color: var(--df-accent-text); }
  .error { padding: 8px 12px; color: var(--df-accent-text); max-width: min(360px, 100vw - 16px); }
  @container (max-width: 714px) {
    button { font-size: 12px; padding: 5px 6px; gap: 4px; }
    [data-act=apply] { min-width: 98px; }
    .meta { padding: 0 8px 0 5px; gap: 5px; }
  }
  @container (max-width: 646px) {
    .review:not(.no-keys) .choices { flex-basis: 100%; }
    .review:not(.no-keys) .navigation { flex: 1; }
    .review:not(.no-keys) .navigation::before { display: none; }
  }
  @container (max-width: 490px) {
    .choices { flex-basis: 100%; flex-wrap: wrap; }
    .navigation { flex: 1; }
    .navigation::before { display: none; }
    .meta { flex-basis: 100%; justify-content: center; border: none; margin: 3px 0; }
    [data-choice] { flex: 1; }
  }
  @container (max-width: 284px) {
    kbd { display: none; }
    [data-act=apply] { min-width: 65px; }
  }
`;

const choices = { replace: "Mask", redact: "Redact", keep: "Keep" };

export class InlineControls {
  private readonly host = document.createElement("datafog-inline-controls");
  private readonly root = this.host.attachShadow({ mode: "closed" });
  private readonly controller = new AbortController();
  private readonly resize = new ResizeObserver(() => this.reposition());
  private readonly dock: HTMLElement;
  private readonly review: HTMLElement;
  private readonly exit: HTMLButtonElement;
  private readonly manual: HTMLButtonElement;
  private readonly mask: HTMLButtonElement;
  private readonly apply: HTMLButtonElement;
  private readonly flag: HTMLInputElement;
  private readonly announce: HTMLElement;
  private composer?: HTMLElement;
  private box?: Element;
  private frame = 0;
  private visible = false;
  /** The text Mask selection is offered for, which it sits beside. */
  private selected: SelectedText | null = null;

  constructor(actions: Actions) {
    const root = this.root;
    root.innerHTML = `
      <style>${STYLE}</style>
      <div class="dock" hidden>
        <div class="review" role="group" aria-label="Review controls" hidden>
          <div class="choices" role="group" aria-label="Action for active detail">
            <div class="meta"><b></b><span></span></div>
            <button type="button" data-choice="replace" data-key="M">Mask <kbd aria-hidden="true">M</kbd></button>
            <button type="button" data-choice="redact" data-key="R">Redact <kbd aria-hidden="true">R</kbd></button>
            <button type="button" data-choice="keep" data-key="Space">Keep <kbd aria-hidden="true">Space</kbd></button>
          </div>
          <div class="navigation">
            <button type="button" class="chevron" data-act="prev" data-key="Shift+Tab" aria-label="Previous detail"></button>
            <button type="button" class="chevron" data-act="next" data-key="Tab" aria-label="Next detail"></button>
          </div>
          <button type="button" data-act="exit" data-key="Escape">Exit <kbd aria-hidden="true">Esc</kbd></button>
          <label hidden><input type="checkbox">Always flag this phrase</label>
          <button type="button" class="primary" data-act="apply" data-key="Enter"><span></span> <kbd aria-hidden="true">Enter</kbd></button>
        </div>
        <div class="error" role="alert" hidden></div>
        <button type="button" class="primary" data-act="manual" data-key="Control+Shift+Space" hidden>Mask selection</button>
        <div class="toast" role="status" hidden>${icon("check")}<span></span><button type="button" data-act="undo">Undo</button></div>
      </div>
      <span class="sr" role="status"></span>`;
    this.dock = root.querySelector(".dock")!;
    this.review = root.querySelector(".review")!;
    this.flag = root.querySelector("input")!;
    this.announce = root.querySelector(".sr")!;
    const button = (key: string) =>
      root.querySelector<HTMLButtonElement>(`[data-act="${key}"]`)!;
    this.manual = button("manual");
    this.apply = button("apply");
    this.mask = root.querySelector('[data-choice="replace"]')!;
    this.manual.addEventListener("click", () => actions.selection());
    button("prev").addEventListener("click", () => actions.move(-1));
    button("next").addEventListener("click", () => actions.move(1));
    this.exit = button("exit");
    this.exit.addEventListener("click", () => actions.exit());
    this.apply.addEventListener("click", () => actions.apply());
    this.flag.addEventListener("change", () => actions.flag(this.flag.checked));
    // A label's default click also moves focus, even if the corresponding
    // pointerdown was canceled. Activate the checkbox without that transfer.
    this.flag.parentElement!.addEventListener("click", (event) => {
      if (event.target === this.flag) return;
      event.preventDefault();
      this.flag.click();
    });
    button("undo").addEventListener("click", () => actions.undo());
    for (const action of ["replace", "redact", "keep"] as const)
      root
        .querySelector<HTMLButtonElement>(`[data-choice="${action}"]`)!
        .addEventListener("click", () => actions.choose(action));
    actions.tooltip?.(
      this.mask,
      root.querySelector('[data-choice="redact"]')!,
      root,
    );

    // Keep the editor's selection and keyboard focus when using the mouse.
    root.addEventListener("pointerdown", (event) => event.preventDefault());
    // Buttons reached via Tab still have native keyboard activation. Do not
    // let chat handlers interpret that activation as a request to send.
    for (const type of ["keydown", "keyup", "keypress"])
      root.addEventListener(type, (event) => {
        if (
          !(event instanceof KeyboardEvent) ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey
        )
          return;
        event.stopPropagation();
        if (event.key === "Enter" && (event.repeat || event.isComposing))
          event.preventDefault();
        if (
          event.key === "Escape" &&
          !this.review.hidden &&
          !this.exit.disabled &&
          this.apply.hasAttribute("aria-keyshortcuts") &&
          !event.shiftKey &&
          !event.isComposing &&
          type === "keydown"
        ) {
          event.preventDefault();
          actions.exit();
        }
      });
    const options = { capture: true, signal: this.controller.signal };
    window.addEventListener("scroll", () => this.reposition(), options);
    window.addEventListener("resize", () => this.reposition(), options);
    followTheme(this.host);
    document.documentElement.append(this.host);
  }

  attach(composer: HTMLElement, box: Element): void {
    this.composer = composer;
    this.box = box;
    this.resize.disconnect();
    this.resize.observe(box);
    this.resize.observe(composer);
    this.render({ kind: "hidden" });
  }

  owns(target: EventTarget | null): boolean {
    return target === this.host;
  }

  render(state: InlineState): void {
    this.selected = state.kind === "idle" ? state.selection : null;
    this.visible =
      state.kind === "active" || state.kind === "done" || !!this.selected;
    const root = this.root;
    this.dock.hidden = !this.visible;
    this.review.hidden = state.kind !== "active";
    this.manual.hidden = !this.selected;
    root.querySelector<HTMLElement>(".toast")!.hidden = state.kind !== "done";
    const error = root.querySelector<HTMLElement>(".error")!;
    error.textContent = state.kind === "active" ? (state.error ?? "") : "";
    error.hidden = !error.textContent;
    this.announce.textContent = "";
    if (!this.visible) return;
    if (state.kind === "active" || state.kind === "idle") {
      for (const button of root.querySelectorAll<HTMLButtonElement>(
        "[data-key]",
      )) {
        if (state.shortcuts)
          button.setAttribute("aria-keyshortcuts", button.dataset.key!);
        else button.removeAttribute("aria-keyshortcuts");
        const key = button.querySelector("kbd");
        if (key) key.hidden = !state.shortcuts;
      }
      root.querySelector<HTMLButtonElement>('[data-act="prev"]')!.title =
        state.shortcuts ? "Previous detail (Shift + Tab)" : "Previous detail";
      root.querySelector<HTMLButtonElement>('[data-act="next"]')!.title =
        state.shortcuts ? "Next detail (Tab)" : "Next detail";
    }
    if (state.kind === "active") {
      const label = state.manual
        ? "Manual"
        : (LABELS[state.entityType] ?? state.entityType);
      this.review.classList.toggle("no-keys", !state.shortcuts);
      const name = root.querySelector<HTMLElement>(".meta b")!;
      name.textContent = label;
      name.title = label;
      root.querySelector(".meta span")!.textContent =
        `${state.index + 1} / ${state.total}`;
      for (const button of root.querySelectorAll<HTMLButtonElement>(
        "[data-choice]",
      )) {
        button.setAttribute(
          "aria-pressed",
          String(button.dataset.choice === state.action),
        );
        button.disabled =
          !!state.busy || (button === this.mask && !!state.maskOnly);
      }
      this.mask.title = state.maskOnly ? VAULT_DOWN_REASON : "";
      this.flag.parentElement!.hidden = !state.manual;
      this.flag.checked = !!state.flagged;
      this.flag.disabled = !!state.busy;
      this.apply.querySelector("span")!.textContent = state.pending
        ? "Updating…"
        : state.count
          ? "Apply"
          : "Done";
      this.apply.title = state.count
        ? "Apply only your choices"
        : "Finish review without changing the draft";
      this.apply.disabled = !!state.busy || !!state.pending;
      this.exit.disabled = !!state.busy && !state.pending;
      if (state.busy) this.review.setAttribute("aria-busy", "true");
      else this.review.removeAttribute("aria-busy");
      for (const button of this.review.querySelectorAll<HTMLButtonElement>(
        ".navigation button",
      ))
        button.disabled = !!state.busy;
      this.announce.textContent = `${label} ${state.index + 1} of ${state.total}, ${state.action ? choices[state.action] : "unreviewed"}`;
    } else if (state.kind === "done") {
      root.querySelector(".toast span")!.textContent = state.protected
        ? `${state.protected} protected${state.kept ? ` · ${state.kept} kept` : ""}`
        : "Draft unchanged";
      root.querySelector<HTMLButtonElement>('[data-act="undo"]')!.hidden =
        !state.protected;
    }
    this.reposition();
  }

  reposition(): void {
    if (!this.visible || this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      if (this.visible && this.composer && this.box)
        this.place(this.composer, this.box);
    });
  }

  private place(composer: HTMLElement, box: Element): void {
    const bounds = box.getBoundingClientRect();
    const left = Math.max(8, bounds.left);
    const right = Math.min(window.innerWidth - 8, bounds.right);
    const offscreen =
      !composer.isConnected ||
      bounds.bottom <= 0 ||
      bounds.top >= window.innerHeight ||
      left >= right;
    this.host.style.display = offscreen ? "none" : "contents";
    if (offscreen) return;

    const { dock } = this;
    dock.style.setProperty("--available", Math.max(300, right - left) + "px");
    const width = dock.offsetWidth;
    const height = dock.offsetHeight;
    const moveTo = (x: number, y: number) => {
      dock.style.left =
        Math.max(8, Math.min(window.innerWidth - 8 - width, x)) + "px";
      dock.style.top = Math.max(8, y) + "px";
    };

    // Mask selection sits under the last selected line in view, as sites such
    // as ChatGPT show their own menu above it. With no room under it, it goes
    // beside that line.
    const line = this.selected
      ? selectionRects(composer, this.selected, this.root)
          .filter(
            (rect) =>
              rect.width > 0 &&
              rect.bottom > Math.max(0, bounds.top) &&
              rect.top < Math.min(window.innerHeight, bounds.bottom),
          )
          .at(-1)
      : undefined;
    if (line) {
      const under = line.bottom + 6;
      const lowest = window.innerHeight - 8 - height;
      if (under <= lowest) moveTo(line.left + (line.width - width) / 2, under);
      else moveTo(line.right + 6, Math.min(line.top, lowest));
      return;
    }

    // A review keeps one stable place for every detail, regardless of label
    // or text position.
    const above = bounds.top - 12 - height;
    const below = bounds.bottom + 12;
    const useBelow = above < 8 && below + height <= window.innerHeight - 8;
    dock.classList.toggle("below", useBelow);
    moveTo((left + right - width) / 2, useBelow ? below : above);
  }

  destroy(): void {
    this.controller.abort();
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    unfollowTheme(this.host);
    this.host.remove();
  }
}
