/** Composer review controls. Draft text and the pending edits stay with the caller. */
import { icon, SR_ONLY } from "./icons";
import type { MaskAction } from "./mask-controls";
import { VAULT_DOWN_REASON } from "./notices";
import { LABELS } from "./settings";
import { followTheme, unfollowTheme } from "./theme";
import { HOST_TOKENS } from "./tokens";

export type InlineState =
  | { kind: "hidden" }
  | { kind: "idle"; selection: boolean; shortcuts: boolean }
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
  activeRect?: () => DOMRect | undefined;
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
  .dock, .footer {
    position: fixed; z-index: 2147483647; width: max-content; max-width: calc(100vw - 16px);
    font: 500 13px/1.4 var(--df-sans); color: var(--df-text); user-select: none;
  }
  .dock { display: grid; grid-template-columns: minmax(0, 1fr); gap: 6px; }
  .dock *, .footer, .footer * { box-sizing: border-box; }
  .choices, .footer, .toast, .error {
    display: flex; align-items: center; gap: 3px; padding: 5px;
    background: var(--df-surface); border: 1px solid var(--df-line); border-radius: 15px;
    box-shadow: 0 3px 12px #00000012, 0 1px 3px #00000008;
  }
  .choices { position: relative; min-width: 0; }
  .meta {
    display: flex; align-items: center; gap: 8px; padding: 0 12px 0 8px;
    border-right: 1px solid var(--df-line); text-transform: uppercase;
    font: 500 11px/1.4 var(--df-mono); color: var(--df-muted); white-space: nowrap;
    min-width: 0;
  }
  .meta b { font-weight: 600; letter-spacing: .06em; color: var(--df-text); overflow: hidden; text-overflow: ellipsis; }
  button {
    display: inline-flex; justify-content: center; align-items: center; gap: 6px;
    padding: 7px 9px; min-height: 33px; white-space: nowrap; margin: 0;
    background: transparent; border: none; border-radius: 9px; color: inherit;
    font: inherit; cursor: pointer;
  }
  button:not(.primary):hover { background: var(--df-hover); }
  button:focus-visible, input:focus-visible { outline: 2px solid var(--df-focus); outline-offset: 1px; }
  button[aria-pressed=true] {
    background: var(--df-raised); box-shadow: inset 0 0 0 1px var(--df-muted); font-weight: 600;
  }
  button:disabled { opacity: .55; cursor: default; }
  kbd {
    font: 500 11px/17px var(--df-sans); background: var(--df-surface); color: var(--df-muted);
    border: 1px solid var(--df-line); border-radius: 5px; min-width: 18px; padding: 0 4px;
  }
  .footer { flex-wrap: wrap; gap: 4px; border-radius: 22px; padding: 3px; }
  .footer button:first-child svg { transform: rotate(180deg); }
  .primary {
    background: var(--df-text); color: var(--df-surface); border-radius: 22px;
    padding: 0 14px; gap: 4px; height: 36px; margin-left: auto;
  }
  .primary:hover { box-shadow: 0 0 0 2px var(--df-line); }
  .primary kbd { background: transparent; border: 0; color: inherit; font-size: 15px; padding: 0; }
  label { display: flex; align-items: center; gap: 6px; color: var(--df-muted); font-size: 12px; cursor: pointer; margin: 0 9px; }
  input { margin: 0; accent-color: var(--df-focus); width: 15px; height: 15px; cursor: pointer; }
  .toast { gap: 8px; padding: 4px 6px 4px 13px; }
  .toast svg, .toast button { color: var(--df-accent-text); }
  .error { padding: 8px 12px; color: var(--df-accent-text); max-width: min(360px, 100vw - 16px); }
  @media (prefers-reduced-motion: no-preference) {
    .dock:has(.choices:not([hidden])) { transition: left 135ms ease-out; }
  }
  @media (max-width: 500px) {
    .choices { display: grid; grid-template-columns: repeat(3, 1fr); gap: 0; }
    .meta { grid-column: 1/-1; justify-content: center; border: none; margin: 3px 0; }
    .footer { gap: 0; }
    .footer label { width: 100%; order: -1; margin: 6px 12px; }
    button { font-size: 12px; padding: 5px 6px; gap: 4px; }
    .primary { padding: 0 9px; }
  }
  @media (max-width: 330px) {
    kbd { display: none; }
  }
`;

const choices = { replace: "Mask", redact: "Redact", keep: "Keep" };

export class InlineControls {
  private readonly host = document.createElement("datafog-inline-controls");
  private readonly root = this.host.attachShadow({ mode: "closed" });
  private readonly controller = new AbortController();
  private readonly resize = new ResizeObserver(() => this.reposition());
  private readonly dock: HTMLElement;
  private readonly footer: HTMLElement;
  private readonly manual: HTMLButtonElement;
  private readonly mask: HTMLButtonElement;
  private readonly apply: HTMLButtonElement;
  private readonly flag: HTMLInputElement;
  private readonly announce: HTMLElement;
  private composer?: HTMLElement;
  private box?: Element;
  private frame = 0;
  private visible = false;

  constructor(private readonly actions: Actions) {
    const root = this.root;
    root.innerHTML = `
      <style>${STYLE}</style>
      <div class="dock" hidden>
        <div class="choices" role="group" aria-label="Action for active detail" hidden>
          <div class="meta"><b></b><span></span></div>
          <button type="button" data-choice="replace" data-key="M">Mask <kbd aria-hidden="true">M</kbd></button>
          <button type="button" data-choice="redact" data-key="R">Redact <kbd aria-hidden="true">R</kbd></button>
          <button type="button" data-choice="keep" data-key="Space">Keep <kbd aria-hidden="true">Space</kbd></button>
        </div>
        <div class="error" role="alert" hidden></div>
        <button type="button" class="primary" data-act="manual" data-key="Control+Shift+Space" hidden>Mask selection</button>
        <div class="toast" role="status" hidden>${icon("check")}<span></span><button type="button" data-act="undo">Undo</button></div>
      </div>
      <div class="footer" role="group" aria-label="Review controls" hidden>
        <button type="button" data-act="prev" data-key="Shift+Tab" aria-label="Previous detail">${icon("arrow")}</button>
        <button type="button" data-act="next" data-key="Tab">Next <kbd aria-hidden="true">Tab</kbd></button>
        <button type="button" data-act="exit" data-key="Escape">Exit <kbd aria-hidden="true">Esc</kbd></button>
        <label hidden><input type="checkbox">Always flag this phrase</label>
        <button type="button" class="primary" data-act="apply" data-key="Enter"><span></span> <kbd aria-hidden="true">↵</kbd></button>
      </div>
      <span class="sr" role="status"></span>`;
    this.dock = root.querySelector(".dock")!;
    this.footer = root.querySelector(".footer")!;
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
    button("exit").addEventListener("click", () => actions.exit());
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
          !this.footer.hidden &&
          !this.footer.hasAttribute("aria-busy") &&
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
    this.visible =
      state.kind === "active" ||
      state.kind === "done" ||
      (state.kind === "idle" && state.selection);
    const root = this.root;
    this.dock.hidden = !this.visible;
    this.footer.hidden = state.kind !== "active";
    this.manual.hidden = state.kind !== "idle" || !state.selection;
    root.querySelector<HTMLElement>(".choices")!.hidden =
      state.kind !== "active";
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
    }
    if (state.kind === "active") {
      const label = state.manual
        ? "Manual"
        : (LABELS[state.entityType] ?? state.entityType);
      root.querySelector(".meta b")!.textContent = label;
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
          ? `Apply ${state.count}`
          : "Done";
      if (state.busy) this.footer.setAttribute("aria-busy", "true");
      else this.footer.removeAttribute("aria-busy");
      for (const button of this.footer.querySelectorAll("button"))
        button.disabled =
          !!state.busy || (button === this.apply && !!state.pending);
      this.announce.textContent = `${label} ${state.index + 1} of ${state.total}, ${state.action ? choices[state.action] : "unchanged"}`;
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

    const { dock, footer } = this;
    const center = (left + right) / 2;
    const anchor = !footer.hidden ? this.actions.activeRect?.() : undefined;
    const x = anchor ? anchor.left + anchor.width / 2 : center;
    const width = dock.offsetWidth;
    const start = right - left >= width ? left : 8;
    const end = right - left >= width ? right : window.innerWidth - 8;
    dock.style.left = `${Math.max(start, Math.min(end - width, x - width / 2))}px`;
    let top = bounds.top - 12 - dock.offsetHeight;
    if (
      top < 8 &&
      bounds.bottom + 12 + dock.offsetHeight <= window.innerHeight - 8
    )
      top = bounds.bottom + 12;
    dock.style.top = `${Math.max(8, top)}px`;

    if (footer.hidden) return;
    const w = footer.offsetWidth;
    const h = footer.offsetHeight;
    // Prefer the free center of the composer's toolbar. Editors that use
    // the whole form for typing get a separate row outside the form.
    const y = bounds.bottom - h - 4;
    const offset = Math.max(
      8,
      Math.min(window.innerWidth - 8 - w, center - w / 2),
    );
    const fits =
      y > composer.getBoundingClientRect().bottom &&
      offset >= left &&
      offset + w <= right &&
      !Array.from(
        box.querySelectorAll(
          'button,input,select,a,[role="button"],[tabindex]',
        ),
      ).some((control) => {
        const r = control.getBoundingClientRect();
        return (
          r.bottom > y &&
          r.top < y + h &&
          r.right > offset &&
          r.left < offset + w
        );
      });
    const below =
      top > bounds.top ? top + dock.offsetHeight + 6 : bounds.bottom + 8;
    let row = fits ? y : below;
    if (!fits && below + h > window.innerHeight - 8) {
      row = Math.max(8, bounds.top - h - 8);
      dock.style.top = `${Math.max(8, row - dock.offsetHeight - 6)}px`;
    }
    footer.style.top = `${row}px`;
    footer.style.left = `${offset}px`;
  }

  destroy(): void {
    this.controller.abort();
    this.resize.disconnect();
    cancelAnimationFrame(this.frame);
    unfollowTheme(this.host);
    this.host.remove();
  }
}
