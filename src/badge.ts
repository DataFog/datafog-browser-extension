/**
 * The inline badge in the chat box, and its expandable panel.
 *
 * Like Grammarly's: a DataFog badge just outside the chat box, sized and
 * rounded to match it, that turns into a red count when
 * something sensitive is found. Lives in a
 * shadow root so the site's styles can't reach it and its styles can't leak
 * into the page. Values stay inside the closed shadow root.
 */

import { icon, iconLabel, SR_ONLY } from "./icons";
import {
  actionControl,
  addField,
  detailCount,
  heading as findingHeading,
  explanation,
  type MaskAction,
} from "./mask-controls";
import { panelComparison } from "./inline-tooltip";
import { MARK } from "./logo";
import { LABELS } from "./settings";
import { siteFor, type BadgeShape, type Site } from "./site";
import { followTheme, unfollowTheme } from "./theme";
import { HOST_TOKENS } from "./tokens";
import { VAULT_DOWN_REASON, type Notice } from "./notices";

const HELP_EMAIL = "help@datafog.ai";

/** Why the badge is greyed out, on hover. */
export const OFF_TITLE = "datafog is off for this site in settings";

export type BadgeState =
  | { kind: "hidden" }
  /** Checking is turned off in settings. */
  | { kind: "off" }
  | { kind: "idle" }
  | { kind: "checking" }
  | {
      kind: "clean";
      /** Parts of datafog that aren't working right now. */
      notices?: readonly Notice[];
    }
  | {
      kind: "failed";
      code?: string;
      counts?: Record<string, number>;
      /** What failed, when it was an action on found values. */
      action?: "redact" | "pseudonymize";
    }
  | {
      kind: "found";
      counts: Record<string, number>;
      /** How many values couldn't be checked with the rest. */
      unresolved?: number;
      /** Parts of datafog that aren't working right now. */
      notices?: readonly Notice[];
    };

/** The badge's gap from the chat box, in pixels. */
const GAP = 8;

/** Room the page tab takes at the page's right edge, in pixels. */
const TAB_ROOM = 0;

const STYLE = `
  ${HOST_TOKENS}
  :host { all: initial; }
  ${SR_ONLY}
  /* A point at the circle's bottom-right corner: the circle, tooltip and
     toast stack up and to the left of it */
  .wrap {
    position: fixed; z-index: 2147483647; display: flex; width: 0; height: 0;
    flex-direction: column-reverse; align-items: flex-end; gap: 8px;
    pointer-events: none;
    font: 13px/1.45 var(--df-sans); color: var(--df-text);
  }
  .dot {
    box-sizing: border-box; flex: none; width: var(--size);
    height: var(--size); padding: 0; border: 1px solid var(--df-circle-border); border-radius: var(--radius);
    display: grid; place-items: center; cursor: pointer;
    background: #1A2226; color: #fff; font-family: inherit;
    /* The logo, dots and count grow with the badge, up to a 48px badge's */
    --inner: min(var(--size), 48px);
    font-size: calc(var(--inner) * 0.4); font-weight: 600; line-height: 1;
    font-variant-numeric: tabular-nums;
    transition: background-color 140ms ease-out, color 140ms ease-out, border-color 140ms ease-out, box-shadow 140ms ease-out, opacity 140ms ease-out;
  }
  .dot, .panel, .paste-toast { pointer-events: auto; }
  .dot:focus-visible { outline: 2px solid var(--df-focus); outline-offset: 2px; }
  .dot svg { display: block; width: calc(var(--inner) * 0.55); height: auto; }
  .dots {
    display: flex; gap: calc(var(--inner) * 0.08); align-items: center;
  }
  .dots i {
    width: calc(var(--inner) * 0.14); height: calc(var(--inner) * 0.14);
    border-radius: 50%; background: #A7B2B1;
    animation: pulse 1s ease-in-out infinite;
  }
  .dots i:nth-child(2) { animation-delay: 150ms; }
  .dots i:nth-child(3) { animation-delay: 300ms; }
  /* Found: the brand's catch color. No glow: the brand has none. */
  .dot.found { background: #C0362C; }
  .dot.off { filter: grayscale(1); opacity: 0.4; cursor: default; }
  .dot { position: relative; }
  .dot .mark, .dot .count { display: grid; place-items: center; }
  /* Passed: a small check on the mark, so clean differs from idle */
  .dot .ok {
    position: absolute; right: 2px; bottom: 2px; display: grid;
    place-items: center; width: calc(var(--inner) * 0.32);
    height: calc(var(--inner) * 0.32); border-radius: 50%;
    background: #EEF0EF; color: #1E7B34; box-shadow: 0 0 0 2px #1A2226;
  }
  .dot .ok svg { width: 70%; height: 70%; stroke-width: 3; }
  /* Something isn't working: a warning pip in place of the check */
  .dot .warn {
    position: absolute; right: -3px; top: -3px; display: grid;
    place-items: center; width: calc(var(--inner) * 0.4);
    height: calc(var(--inner) * 0.4); border-radius: 50%;
    background: #FF7A1A; color: #1A2226; box-shadow: 0 0 0 2px var(--df-surface);
  }
  .dot .warn svg { width: 66%; height: 66%; stroke-width: 2.5; }
  /* First check: the mark, then dots if it takes a moment */
  .dot.checking { position: relative; }
  .dot.checking .dots {
    position: absolute; opacity: 0; animation: show 0s 300ms forwards;
  }
  .dot.checking:not([data-previous]) .mark {
    animation: hide 0s 300ms forwards;
  }
  /* Re-check: the last result stays, with a quiet ring */
  .dot.checking[data-previous] .dots { display: none; }
  .dot.checking[data-previous="found"] { background: #C0362C; }
  .dot.checking[data-previous]::after {
    content: ""; position: absolute; inset: -3px; border-radius: inherit;
    box-shadow: 0 0 0 2px #A7B2B1; opacity: 0.45; animation: halo-in 140ms ease-out;
  }
  @keyframes show { to { opacity: 1; } }
  @keyframes hide { to { opacity: 0; } }
  @keyframes halo-in { from { opacity: 0; } to { opacity: 0.45; } }
  @keyframes popup-in { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: translateY(0); } }
  @keyframes toast-in { from { opacity: 0; } to { opacity: 1; } }
  /* Failed differs from found by shape and lightness, not hue alone */
  .dot.failed {
    background: #1A2226; color: #FF7A1A; box-shadow: inset 0 0 0 2px #FF7A1A;
  }
  @keyframes pulse { 50% { opacity: 0.3; } }
  @keyframes spin { to { transform: rotate(360deg); } }
  @media (prefers-reduced-motion: reduce) {
    .dots i, .spin, .dot.checking[data-previous]::after { animation: none; }
  }
  .tooltip {
    flex: none; width: max-content;
    max-width: 230px; padding: 6px 10px; background: #0E1316; color: #EEF0EF;
    border-radius: 8px; font: 12px/1.4 var(--df-sans);
  }
  .panel {
    position: fixed; box-sizing: border-box;
    width: min(560px, calc(100vw - 16px)); overflow: auto;
    border: 1px solid var(--df-line); border-radius: 14px;
    background: var(--df-surface); color: var(--df-text); padding: 12px;
  }
  .panel:not([hidden]) { animation: popup-in 140ms ease-out; }
  .tooltip:has(.inline-menu:not([hidden])) { position:relative; pointer-events:auto; max-width:calc(100vw - 24px); padding:6px; background:var(--df-surface); color:var(--df-text); border:1px solid var(--df-line); border-radius:14px; box-shadow:0 3px 12px #0002; }
  .tooltip:has(.inline-menu:not([hidden]))::after { content:""; position:absolute; left:0; right:0; top:100%; height:10px }
  .tooltip .inline-menu:not([hidden]) { margin:0 6px 0 0; }
  .tooltip .inline-start { background:transparent; border-color:transparent; }
  .inline-menu:not([hidden]) { display:flex; align-items:center; gap:12px; margin:0 0 10px; }
  .inline-start { display:flex; align-items:center; justify-content:space-between; gap:8px; flex:1; padding:8px 12px; border:1px solid var(--df-line); border-radius:10px; background:var(--df-raised); font:inherit; font-weight:600; color:var(--df-text); cursor:pointer; }
  .inline-start:hover { border-color:var(--df-muted); }
  .inline-start kbd { color:var(--df-muted); font:11px/1.3 var(--df-mono); }
  .inline-blur { display:flex; gap:5px; align-items:center; cursor:pointer; }
  .inline-blur input { accent-color:var(--df-accent); }
  .panel:has(.inline-blur input:checked) :is(.original,.unresolved .value) {filter:blur(5px)}
  .head { display: flex; align-items: center; gap: 4px; margin: 0 0 8px; }
  .head h2 {
    flex: 1; margin: 0; font-size: 14px; font-weight: 600;

  }
  .local { display: inline-grid; place-items: center; width: 28px; height: 28px; color: var(--df-muted); }
  .history { display: flex; gap: 2px; }
  .panel ul { margin: 0 0 8px; padding: 0; list-style: none; }
  .bulk,.preview li{display:flex;flex-wrap:wrap;align-items:center;gap:8px 12px;padding:8px 0;border-top:1px solid var(--df-line)}
  .bulk{display:grid;grid-template-columns:1fr auto;border:0;border-bottom:1px solid var(--df-line);padding:4px 0 12px}
  .bulk p{grid-column:1/-1;justify-self:end;margin:0;text-align:right}
  .bulk p:not(.kept-token){color:var(--df-muted);font-size:12px}
  .bulk strong{font-weight:500}
  .preview li:first-child{border-top:0}
  .preview .detail{flex:1 1 200px;min-width:0;display:flex;flex-direction:column;gap:2px}
  .preview .type{display:flex;align-items:center;gap:6px;color:var(--df-muted);font:10px/1.4 var(--df-mono);text-transform:uppercase;letter-spacing:.08em}
  .preview .repeat{padding:0 8px;border:1px solid var(--df-line);border-radius:999px;line-height:18px}
  .preview .flagopt{flex-basis:100%;display:flex;align-items:center;gap:8px;color:var(--df-muted);font-size:12px}
  .flagopt input{margin:0;accent-color:var(--df-accent)}
  .value-pair{display:flex;align-items:center;gap:8px;min-width:0}
  .maskadd{display:flex;align-items:center;gap:4px;padding:8px 0;border-block:1px solid var(--df-line)}
  .maskadd input{flex:1;min-width:0;height:32px;box-sizing:border-box;padding:0 12px;border-radius:999px;border:1px solid var(--df-line);background:var(--df-surface);color:inherit;font:inherit}
  .maskadd button{display:grid;place-items:center;border:none;background:transparent;color:var(--df-muted);width:32px;height:32px;cursor:pointer}
  .maskadd span{color:var(--df-muted);font:11px var(--df-mono)}
  .seg button:focus-visible,.maskadd button:focus-visible,.panel input:focus-visible{outline:2px solid var(--df-focus);outline-offset:1px}
  .seg button:disabled,.maskadd button:disabled{opacity:.5;cursor:default}
  .seg{flex:none;display:inline-flex;gap:2px;padding:2px;border-radius:999px;background:var(--df-hover)}
  .seg button{cursor:pointer;font-family:inherit;border-radius:999px;min-height:24px;padding:0 10px;border:1px solid transparent;background:none;color:var(--df-muted);font-size:11px;white-space:nowrap}
  .seg button:hover{background:none;color:var(--df-text)}
  .seg button[aria-pressed="true"]{border-color:var(--df-line);background:var(--df-surface);color:var(--df-text);font-weight:500}

  .preview .original {
    flex: 0 1 auto; max-width: 55%;
    min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
    color: var(--df-text); font-weight: 500;
  }
  .preview .to { flex: 0 1 auto; display: flex; align-items: center; gap: 6px; min-width: 0; }
  .kept-token { padding: 2px 8px; border: 1px dashed var(--df-line); border-radius: 999px; color: var(--df-muted); font: 11px/1.4 system-ui, sans-serif; }
  .preview [data-kept="true"] .original, .preview [data-kept="true"] .type { opacity: 0.65; }
  .preview .to svg { flex: none; color: var(--df-muted); opacity: .65; }
  .token {
    display: inline-block; min-width: 0; max-width: 150px; overflow: hidden;
    text-overflow: ellipsis; white-space: nowrap; padding: 1px 8px;
    border-radius: var(--df-radius-pill); background: var(--df-token-bg);
    color: var(--df-token-text); font: 11px/1.5 var(--df-mono);
  }
  .unresolved { margin: 0 0 8px; }
  .unresolved p { margin: 0 0 4px; color: var(--df-accent-text); font-size: 12px; font-weight: 600; }
  .unresolved li { display: flex; align-items: baseline; gap: 8px; min-width: 0; padding: 4px 0; border-top: 1px solid var(--df-line); }
  .unresolved li:first-child { border-top: 0; }
  .unresolved .type { flex: none; color: var(--df-muted); font: 10px/1.2 var(--df-mono); text-transform: uppercase; letter-spacing: 0.08em; }
  .unresolved .original { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: var(--df-text); font-weight: 500; }
  .note, .progress { margin: 0; color: var(--df-muted); font-size: 12px; }
  .note:empty, .progress:empty { display: none; }
  .files, .paused {
    display: flex; gap: 6px; align-items: flex-start;
    margin: 0 0 8px; color: var(--df-accent-text); font-size: 12px; font-weight: 600;
  }
  .files svg { flex: none; margin-top: 1px; }
  .notices:empty { display: none; }
  .notice {
    display: flex; gap: 8px; align-items: flex-start; margin: 0 0 8px;
    padding: 8px 10px; border-left: 3px solid var(--df-accent);
    border-radius: 6px; background: var(--df-token-bg); font-size: 12px;
  }
  .notice svg { flex: none; margin-top: 2px; color: var(--df-accent-text); }
  .notice strong { display: block; color: var(--df-accent-text); }
  .report { margin: 8px 0 0; color: var(--df-muted); font-size: 12px; }
  .report a { color: inherit; }
  .actions {
    position: relative; display: flex; flex-wrap: wrap; align-items: center;
    gap: 8px; margin-top: 12px;
  }
  .resolve { display: flex; gap: 6px; margin-left: auto; }
  .send { flex-basis: 100%; }
  button.act {
    display: inline-flex; align-items: center; justify-content: center; gap: 6px;
    min-height: 32px; border-radius: var(--df-radius-pill); padding: 0 12px;
    cursor: pointer; font: inherit; font-weight: 500;
    border: 1px solid var(--df-line); background: transparent; color: var(--df-text);
  }
  button.act:hover:not(:disabled) { background: var(--df-hover); }
  button.act:focus-visible { outline: 2px solid var(--df-focus); outline-offset: 2px; }
  button.icon { width: 32px; padding: 0; border-color: transparent; color: var(--df-muted); }
  button.icon:hover:not(:disabled), button.icon[aria-expanded="true"] { color: var(--df-text); }
  button.primary {
    background: var(--df-primary); color: var(--df-primary-text); border-color: var(--df-primary);
  }
  button.act.primary:hover:not(:disabled), button.act.primary:focus-visible {
    background: var(--df-primary); color: var(--df-primary-text); border-color: var(--df-primary);
    box-shadow: 0 0 0 2px var(--df-line);
  }
  .action-count {
    display: inline-grid; place-items: center; box-sizing: border-box;
    min-width: 18px; height: 18px; padding: 0 5px; border-radius: var(--df-radius-pill);
    background: var(--df-primary-text); color: var(--df-primary); font: 600 11px/1 system-ui, sans-serif;
  }
  button.act.primary:disabled { opacity: 1; background: var(--df-hover); color: var(--df-muted); border-color: var(--df-line); }
  button.act:disabled { opacity: 0.4; cursor: default; }
  /* In flow under the actions, so it never covers Undo or the findings */
  .paste-toast { flex: none; width: max-content; padding: 8px 12px; border: 1px solid var(--df-line); border-radius: 999px; background: var(--df-surface); color: var(--df-text); }
  .paste-toast:not([hidden]) { animation: toast-in 140ms ease-out; }
  .paste-toast button { border:0; background:transparent; color:inherit; font:inherit; text-decoration:underline; cursor:pointer; }
  .spin { animation: spin 1s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .dot { transition: none; }
    .panel:not([hidden]), .paste-toast:not([hidden]), .dots i, .spin,
    .dot.checking .dots, .dot.checking:not([data-previous]) .mark,
    .dot.checking[data-previous]::after { animation: none; }
  }
  [hidden] { display: none !important; }
`;

const ACTIONS = ["pseudonymize", "undo", "redo", "send"] as const;
type Action = (typeof ACTIONS)[number];

const DOTS = '<span class="dots"><i></i><i></i><i></i></span>';

/** A box in viewport coordinates. */
interface Box {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * The part of an element that's on screen: its box clipped by every
 * scrolling or clipping ancestor below the page body, and by the viewport,
 * which clips the page itself.
 *
 * @param element The element.
 * @returns The visible box, or null when none of it is on screen.
 */
function visibleBox(element: Element): Box | null {
  let { top, right, bottom, left } = element.getBoundingClientRect();
  for (
    let parent = element.parentElement;
    parent && parent !== document.body;
    parent = parent.parentElement
  ) {
    if (getComputedStyle(parent).overflowY === "visible") continue;
    const clip = parent.getBoundingClientRect();
    top = Math.max(top, clip.top);
    right = Math.min(right, clip.right);
    bottom = Math.min(bottom, clip.bottom);
    left = Math.max(left, clip.left);
  }
  top = Math.max(top, 0);
  right = Math.min(right, window.innerWidth);
  bottom = Math.min(bottom, window.innerHeight);
  left = Math.max(left, 0);
  return bottom > top && right > left ? { top, right, bottom, left } : null;
}

interface PreviewItem {
  original: string;
  marker: string;
  entityType?: string;
  kept?: boolean;
  action?: MaskAction;
  added?: string;
}
function modeOf(item: PreviewItem) {
  return item.kept ? "keep" : (item.action ?? "replace");
}
/**
 * Say on a Mask button why it's off while the vault can't be
 * opened, as a tooltip and to screen readers.
 *
 * @param button The button.
 * @param vaultDown Whether it's off because the vault can't be opened.
 */
function explainVaultDown(
  button: HTMLButtonElement | HTMLInputElement,
  vaultDown: boolean,
): void {
  if (vaultDown) {
    button.title = VAULT_DOWN_REASON;
    button.setAttribute("aria-description", VAULT_DOWN_REASON);
  } else {
    button.removeAttribute("title");
    button.removeAttribute("aria-description");
  }
}

export type CircleSurface = "circle" | "tooltip" | "popup";

export class Badge {
  private readonly host = document.createElement("datafog-badge");
  private readonly wrap: HTMLDivElement;
  private readonly dot: HTMLButtonElement;
  private readonly panel: HTMLDivElement;
  private readonly menu: HTMLElement;
  private readonly title: HTMLHeadingElement;
  private readonly field: ReturnType<typeof addField>;
  private added = 0;
  private chosen = 0;
  private redactions = 0;
  private flagged = new Set<string>();
  private restoreFocus?: string;
  private readonly files: HTMLParagraphElement;
  private readonly paused: HTMLParagraphElement;
  private readonly note: HTMLParagraphElement;
  private readonly report: HTMLParagraphElement;
  /** What isn't working right now, as last shown. */
  private notices: readonly Notice[] = [];
  private readonly buttons: Record<Action, HTMLButtonElement>;
  private history: { undo: boolean; redo: boolean } = {
    undo: false,
    redo: false,
  };
  private readonly shape: BadgeShape;
  private anchor: Element | null = null;
  private kind: BadgeState["kind"] = "hidden";
  /** The last state that wasn't a check in progress. */
  private settled: BadgeState["kind"] = "hidden";
  /** The last count shown, so a rise can be pointed out. */
  private total = 0;
  /** How many found values can be masked, leaving out any set aside. */
  private maskable = 0;
  private readonly unresolvedBox: HTMLDivElement;
  private resize = new ResizeObserver(() => this.reposition());
  private readonly controller = new AbortController();
  private frame = 0;
  private busy = false;
  private readonly toast: HTMLDivElement;
  private readonly comparison: HTMLDivElement;
  private readonly previewList: HTMLUListElement;
  private readonly progress: HTMLParagraphElement;
  /** Whether Mask is unavailable because originals cannot be saved. */
  private maskOnlyMode = false;
  private readonly mode?: (original: string, mode: MaskAction) => void;
  private readonly modeAll?: (mode: MaskAction) => void;
  /**
   * Build the badge and wire its buttons.
   *
   * @param actions What to do for each button.
   */
  constructor(
    actions: Record<Action, () => void> & {
      retry?: () => void;
      review?: () => void;
      blur?: (on: boolean) => void;
      mode?: (original: string, mode: MaskAction) => void;
      modeAll?: (mode: MaskAction) => void;
      count?: (phrase: string) => number;
      listed?: (phrase: string) => boolean;
      add?: (phrase: string) => void;
    },
    site: Site = siteFor(location.hostname),
  ) {
    this.mode = actions.mode;
    this.modeAll = actions.modeAll;
    this.shape = site.badge;
    const root = this.host.attachShadow({ mode: "closed" });
    followTheme(this.host);
    root.innerHTML = `
      <style>${STYLE}</style>
      <div class="wrap" hidden>
        <button class="dot" type="button" aria-describedby="checking-status"></button><div class="tooltip" id="checking-status" role="tooltip" hidden></div>
        <div class="panel" role="dialog" aria-label="Current draft" hidden>
          <div class="head">
            <h2></h2>
            <div class="history">
              <button class="act icon undo" type="button"
                title="Undo changes to the draft">${iconLabel("undo", "Undo")}</button>
              <button class="act icon redo" type="button"
                title="Redo changes to the draft">${iconLabel("redo", "Redo")}</button>
            </div>
            <button class="act icon close" type="button" title="Close">${iconLabel("remove", "Close")}</button>
          </div>
          <div class="notices" role="status"></div>
          <p class="files" hidden title="datafog only checks text in the chat box.">${icon("attachment", 14)}<span>Attached files aren't protected.</span></p>
          <p class="paused" hidden></p>
          <div class="inline-menu" hidden><button type="button" class="inline-start"><span></span><kbd>Ctrl Shift Space</kbd></button><label class="inline-blur"><input type="checkbox" role="switch" aria-label="Blur detected text">Blur</label></div>
          <div class="bulk" hidden></div><ul class="preview" hidden></ul><div class="unresolved" hidden><p>Couldn't check these, so they stay as typed. Edit or remove them before sending.</p><ul></ul></div><p class="progress" role="status"></p><p class="note"></p>
          <p class="report" hidden>
            Report this problem to
            <a href="mailto:${HELP_EMAIL}">${HELP_EMAIL}</a>
          </p>
          <div class="actions">
            <button class="act primary pseudonymize" type="button"></button>
            <button class="act retry" type="button" hidden>${icon("retry", 14)}Retry checking</button>
            <button class="act send" type="button" hidden>Send anyway</button>
          </div>
        </div>
      </div>`;

    this.wrap = root.querySelector(".wrap")!;
    this.applyShape();
    this.dot = root.querySelector(".dot")!;
    this.panel = root.querySelector(".panel")!;
    this.comparison = panelComparison(this.panel, root);
    this.title = root.querySelector("h2")!;
    this.menu = root.querySelector(".inline-menu")!;
    root
      .querySelector(".inline-start")!
      .addEventListener("click", () => actions.review?.());
    const blur = root.querySelector<HTMLInputElement>(".inline-blur input")!;
    blur.addEventListener("change", () => actions.blur?.(blur.checked));

    this.files = root.querySelector(".files")!;
    this.paused = root.querySelector(".paused")!;
    this.note = root.querySelector(".note")!;
    this.report = root.querySelector(".report")!;
    this.toast = document.createElement("div");
    this.toast.className = "paste-toast";
    this.toast.setAttribute("role", "status");
    this.toast.hidden = true;
    const toastText = document.createElement("span");
    const toastUndo = document.createElement("button");
    toastUndo.type = "button";
    toastUndo.className = "toast-undo";
    toastUndo.textContent = "Undo";
    toastUndo.addEventListener("click", () => {
      this.toast.hidden = true;
      actions.undo();
    });
    this.toast.append(toastText, toastUndo);
    this.wrap.append(this.toast);
    this.previewList = root.querySelector(".preview")!;
    this.unresolvedBox = root.querySelector(".unresolved")!;
    this.progress = root.querySelector(".progress")!;
    const tooltip = root.querySelector<HTMLElement>(".tooltip")!;
    const showTooltip = () => {
      if (!this.panel.hidden) return;
      const status = document.createElement("span");
      status.textContent = this.dot.title;
      status.className = this.menu.hidden ? "" : "sr";
      tooltip.replaceChildren(status);
      if (!this.menu.hidden) tooltip.append(this.menu);
      tooltip.hidden = false;
    };
    this.dot.addEventListener("mouseenter", showTooltip);
    this.dot.addEventListener("focus", showTooltip);
    // The pointer briefly leaves the round badge on its way to the menu.
    let dismiss: number | undefined;
    this.wrap.addEventListener("mouseenter", () =>
      window.clearTimeout(dismiss),
    );
    this.wrap.addEventListener("mouseleave", () => {
      dismiss = window.setTimeout(() => {
        if (!tooltip.matches(":focus-within")) tooltip.hidden = true;
      }, 200);
    });
    this.controller.signal.addEventListener("abort", () =>
      window.clearTimeout(dismiss),
    );
    this.dot.addEventListener("mouseleave", () => {
      if (this.menu.hidden) tooltip.hidden = true;
    });
    this.wrap.addEventListener("focusout", (event) => {
      if (!(
        event.relatedTarget instanceof Node &&
        tooltip.contains(event.relatedTarget)
      ))
        tooltip.hidden = true;
    });
    this.dot.setAttribute("aria-haspopup", "dialog");
    this.dot.setAttribute("aria-expanded", "false");
    const dismissPanel = () => {
      this.close();
      this.dot.focus();
    };
    root.querySelector(".close")!.addEventListener("click", dismissPanel);
    root
      .querySelector(".retry")!
      .addEventListener("click", () => actions.retry?.());
    this.field = addField(
      "Add text to mask",
      actions.count ?? (() => 0),
      (phrase) => actions.add?.(phrase),
      actions.listed,
    );
    this.previewList.after(this.field.form);
    // Chat sites move stray keystrokes into their composer. Keep keys typed
    // in the add field from reaching page handlers. Text still goes in.
    const { signal } = this.controller;
    for (const type of ["keydown", "keypress", "keyup", "paste"])
      window.addEventListener(
        type,
        (event) => {
          if (event.target !== this.host) return;
          if (root.activeElement !== this.field.input) return;
          if (
            event instanceof KeyboardEvent &&
            (event.key === "Escape" || event.key === "Tab")
          )
            return;
          event.stopImmediatePropagation();
        },
        { capture: true, signal },
      );
    root.addEventListener("keydown", (event) => {
      if (
        event instanceof KeyboardEvent &&
        event.key === "Escape" &&
        !event.isComposing
      ) {
        event.preventDefault();
        event.stopPropagation();
        dismissPanel();
      }
    });

    root.addEventListener("keydown", (event) => {
      if (!(event instanceof KeyboardEvent)) return;
      const target = event.target;
      if (
        event.key === "Enter" &&
        (event.repeat || event.isComposing) &&
        target instanceof HTMLButtonElement
      ) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (
        target instanceof HTMLElement &&
        target !== this.buttons.pseudonymize &&
        target.closest(
          "button, input, textarea, select, [contenteditable=true]",
        )
      )
        return;
      if (this.keyboard(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    });

    this.dot.addEventListener("click", () => {
      tooltip.hidden = true;
      if (this.surface === "popup") this.close();
      else this.openPopup();
      this.place();
      // Start on the recommended action, so Enter replaces
      if (!this.panel.hidden)
        (
          this.panel.querySelector<HTMLButtonElement>(
            ".pseudonymize:not([hidden]):not(:disabled)",
          ) ??
          this.panel.querySelector<HTMLButtonElement>(
            "button:not([hidden]):not(:disabled)",
          )
        )?.focus();
    });
    this.buttons = {
      pseudonymize: root.querySelector(".pseudonymize")!,
      undo: root.querySelector(".undo")!,
      redo: root.querySelector(".redo")!,
      send: root.querySelector(".send")!,
    };
    for (const action of ACTIONS) {
      this.buttons[action].addEventListener("click", () => {
        // Closing an unchanged draft must never run the apply or send path.
        if (
          action === "pseudonymize" &&
          this.paused.hidden &&
          !this.changeCount
        ) {
          dismissPanel();
          return;
        }
        // Undo and Redo can be repeated; the others resolve the warning
        if (action === "send") this.close();
        actions[action]();
      });
    }

    // Close the panel on a click anywhere else, as Grammarly does
    document.addEventListener(
      "pointerdown",
      (event) => {
        if (!event.composedPath().includes(this.host)) this.close();
      },
      { signal },
    );
    window.addEventListener("resize", () => this.reposition(), { signal });
    window.addEventListener("scroll", () => this.reposition(), {
      capture: true,
      signal,
    });
    document.documentElement.append(this.host);
  }

  inlineMenu(count: number, shortcuts: boolean) {
    const menu = this.menu;
    menu.hidden = !count;
    const start = menu.querySelector("button")!;
    if (shortcuts)
      start.setAttribute("aria-keyshortcuts", "Control+Shift+Space");
    else start.removeAttribute("aria-keyshortcuts");
    menu.querySelector("span")!.textContent = `Review ${detailCount(count)}`;
    menu.querySelector("kbd")!.hidden = !shortcuts;
    this.place();
  }
  reviewing(active: boolean) {
    if (active) {
      this.wrap.querySelector<HTMLElement>(".tooltip")!.hidden = true;
      this.close();
      this.toast.hidden = true;
    }
    this.host.style.display = active ? "none" : "";
  }
  showDetails() {
    this.openPopup();
    this.place();
  }

  /** Remove the circle and popup for good, for a retired copy. */
  destroy(): void {
    this.controller.abort();
    if (this.frame) {
      cancelAnimationFrame(this.frame);
      this.frame = 0;
    }
    this.close();
    this.resize.disconnect();
    this.anchor = null;
    unfollowTheme(this.host);
    this.host.remove();
  }

  /**
   * Follow a (possibly new) chat box.
   *
   * @param anchor The element to sit beside.
   */
  attach(anchor: Element): void {
    if (anchor === this.anchor) return;
    this.resize.disconnect();
    this.anchor = anchor;
    this.resize.observe(anchor);
    this.place();
  }

  /**
   * Show a state.
   *
   * @param state What to show.
   */
  show(state: BadgeState): void {
    // A re-check keeps the last result in view instead of flashing dots
    const previous: BadgeState["kind"] =
      state.kind === "checking" && this.kind === "checking"
        ? this.settled
        : this.kind;
    const recheck =
      state.kind === "checking" &&
      (previous === "found" || previous === "clean");
    this.settled = state.kind === "checking" ? previous : state.kind;
    this.kind = state.kind;
    if (state.kind !== "found") this.menu.hidden = true;
    this.wrap.hidden = state.kind === "hidden";
    this.dot.className = `dot ${state.kind}`;
    if (recheck) this.dot.dataset.previous = previous;
    else delete this.dot.dataset.previous;

    // Values set aside belong to a result; a re-check keeps them in view
    if (state.kind !== "found" && state.kind !== "checking")
      this.setUnresolved([]);
    if (state.kind === "found") {
      this.maskable = Object.values(state.counts).reduce(
        (sum, count) => sum + count,
        0,
      );
      const total = this.maskable + (state.unresolved ?? 0);
      const count = document.createElement("span");
      count.className = "count";
      count.textContent = total > 99 ? "99+" : String(total);
      this.dot.replaceChildren(count);
      if (total > this.total) this.bump();
      this.total = total;
      const heading = findingHeading(total, this.added);
      this.title.textContent = heading;
      this.dot.title = state.notices?.length
        ? `${heading} · ${state.notices.map((notice) => notice.title).join(" · ")}`
        : `${heading} · click to review`;
    } else if (state.kind === "failed") {
      // Say so rather than look like a check still running
      const updated = state.code === "extension_reloaded";
      const action = state.action || state.counts ? "mask" : "check";
      const title = updated
        ? "datafog was updated"
        : `datafog couldn't ${action} this text`;
      this.dot.textContent = "!";
      this.dot.title = `${title} · click for details`;
      this.title.textContent = title;

      this.total = 0;
    } else if (state.kind === "checking") {
      // The last result stays underneath; dots only fade in on a first
      // check that takes a moment (CSS delays them)
      const count =
        previous === "found" ? this.dot.textContent?.match(/^\d+\+?/)?.[0] : "";
      this.dot.innerHTML =
        (count
          ? `<span class="count">${count}</span>`
          : `<span class="mark">${MARK}</span>`) + DOTS;
      this.dot.title = "Checking…";
      // An open popup keeps the last result until the new one lands
      if (!recheck) {
        this.title.textContent = "Checking this chat box…";
      }
    } else {
      this.dot.innerHTML =
        state.kind === "clean"
          ? `<span class="mark">${MARK}</span><span class="ok">${icon("check", 10)}</span>`
          : MARK;
      if (state.kind === "off") this.dot.title = OFF_TITLE;
      else
        this.dot.title =
          state.kind !== "clean"
            ? "Ready"
            : state.notices?.length
              ? `Nothing found · ${state.notices.map((notice) => notice.title).join(" · ")}`
              : "Checked · nothing found";
      this.title.textContent = state.kind === "clean" ? "Nothing found" : "";
      this.showReady();

      this.total = 0;
      if (state.kind === "hidden" || state.kind === "off") this.close();
    }

    if (state.kind === "failed" && state.code === "extension_reloaded") {
      this.note.textContent =
        "Reload this page to keep checking this chat box.";
    } else if (state.kind === "failed") {
      // The code alone says what went wrong, without any of the text
      const action = state.counts
        ? "Remove these before sending, or reload the page to try again."
        : "Reload the page to try again.";
      this.note.textContent = state.code
        ? `${action} Error code: ${state.code}`
        : action;
    } else {
      // The lock icon in the header says this; no repeated footer copy
      this.note.textContent = "";
    }
    this.showNotices(
      state.kind === "found" || state.kind === "clean"
        ? (state.notices ?? [])
        : state.kind === "checking"
          ? this.notices
          : [],
    );
    // Reloading fixes an update, so there's nothing to report
    this.report.hidden =
      state.kind !== "failed" || state.code === "extension_reloaded";
    const retry = this.panel.querySelector<HTMLButtonElement>(".retry")!;
    retry.hidden = state.kind !== "failed";
    this.showActions();
    this.dot.setAttribute("aria-label", this.dot.title);
    this.wrap.querySelector<HTMLElement>(".tooltip")!.textContent =
      this.dot.title;
    this.place();
  }

  /**
   * Show what isn't working right now at the top of the popup, and mark the
   * circle. A newly broken part opens the popup, so it isn't missed.
   *
   * @param notices What isn't working; none when everything is.
   */
  private showNotices(notices: readonly Notice[]): void {
    const fresh = notices.some(
      (notice) => !this.notices.some((shown) => shown.title === notice.title),
    );
    this.notices = notices;
    this.panel.querySelector(".notices")!.replaceChildren(
      ...notices.map(({ title, body }) => {
        const row = document.createElement("p");
        row.className = "notice";
        row.innerHTML = icon("warning", 14);
        const text = document.createElement("span");
        const heading = document.createElement("strong");
        heading.textContent = title;
        text.append(heading, body);
        row.append(text);
        return row;
      }),
    );
    if (notices.length) {
      const pip = document.createElement("span");
      pip.className = "warn";
      pip.innerHTML = icon("warning", 10);
      this.dot.querySelector(".ok")?.remove();
      this.dot.append(pip);
    }
    if (fresh) this.openPopup();
  }

  /**
   * Head an empty draft's popup "Ready", so clicking the circle never opens a
   * blank one. A file warning speaks for itself.
   */
  private showReady(): void {
    if (this.kind === "idle")
      this.title.textContent = this.files.hidden ? "Ready" : "";
  }

  /**
   * Warn that attached files aren't protected, opening the panel to say so,
   * or take the warning down.
   *
   * @param attached Whether files are attached.
   */
  warnFiles(attached: boolean): void {
    const warned = !this.files.hidden;
    this.files.hidden = !attached;
    this.showReady();
    if (attached && this.kind !== "hidden" && this.kind !== "off")
      this.openPopup();
    else if (warned || attached) this.close();
    this.place();
  }

  /**
   * Say why a send was held and offer Send anyway, or take that down.
   *
   * @param reason Why it was held, or null if it no longer is.
   */
  holdSend(reason: string | null): void {
    this.paused.textContent = reason;
    this.paused.hidden = reason === null;
    this.buttons.send.hidden = reason === null || this.kind !== "failed";
    this.buttons.send.textContent = "Send as is";
    this.showActions();
    if (reason !== null) this.openPopup();
    this.place();
  }

  /** Keyboard action only for an already-open popup; never the opening send key. */
  keyboard(event: KeyboardEvent): boolean {
    if (
      this.panel.hidden ||
      event.isComposing ||
      event.shiftKey ||
      event.ctrlKey ||
      event.altKey ||
      event.metaKey
    )
      return false;
    if (event.key === "Escape") {
      this.close();
      return true;
    }
    if (event.key !== "Enter") return false;
    if (event.repeat || this.busy) return true;
    const primary = this.buttons.pseudonymize;
    if (primary.hidden) return false;
    if (primary.disabled) return true;
    primary.click();
    return true;
  }

  replaced(count: number, sent = false, redacted = 0): void {
    const action = !redacted
      ? "Masked"
      : redacted === count
        ? "Redacted"
        : "Protected";
    this.showUndoToast(`${action} ${count}${sent ? " and sent" : ""}`);
  }

  inserted(): void {
    this.showUndoToast("Inserted");
  }

  private showUndoToast(message: string): void {
    this.toast.querySelector("span")!.textContent = message + " · ";
    this.toast.hidden = false;
    this.place();
  }

  /**
   * Set which of Undo and Redo the panel offers.
   *
   * @param history Whether each is available.
   */
  offer(history: { undo: boolean; redo: boolean }): void {
    this.history = history;
    if (!history.undo) this.toast.hidden = true;
    this.showActions();
  }

  /** Popup workflow progress belongs to the current draft operation. */
  operation(text: string, busy = false): void {
    this.busy = busy;
    this.progress.textContent = text;
    if (busy && text)
      this.progress.insertAdjacentHTML(
        "afterbegin",
        icon("loading", 12).replace('class="lucide"', 'class="lucide spin"') +
          " ",
      );
    this.showActions();
    this.place();
  }

  /**
   * Disable Mask while the vault is unavailable. The notices explain why.
   *
   * @param on Whether originals can't be saved right now.
   */
  setMaskOnly(on: boolean): void {
    this.maskOnlyMode = on;
    const label = on ? "Add text to redact" : "Add text to mask";
    this.field.input.placeholder = label;
    this.field.input.setAttribute("aria-label", label);
    this.showActions();
  }

  /**
   * Add text to mask as if it was typed in the popup. Text that can't be added
   * stays in the field, which says why.
   *
   * @param phrase The selected text.
   */
  addSelection(phrase: string): void {
    this.openPopup();
    this.field.input.value = phrase;
    this.field.update();
    this.field.form.requestSubmit();
    this.place();
  }

  /**
   * Clear the draft's add field.
   *
   * @param keep Added phrases still in the draft, whose Always flag choice
   *   stays.
   */
  resetDraft(keep: readonly string[] = []) {
    this.restoreFocus = undefined;
    const kept = new Set(keep.map((phrase) => phrase.toLowerCase()));
    for (const phrase of this.flagged)
      if (!kept.has(phrase.toLowerCase())) this.flagged.delete(phrase);
    this.field.input.value = "";
  }

  flags() {
    return Array.from(this.flagged);
  }

  /** Group repeated values for display only. Core still reviews every occurrence. */
  preview(findings: readonly PreviewItem[]): void {
    this.comparison.hidden = true;
    const groups = new Map<string, PreviewItem[]>();
    for (const finding of findings) {
      const key = finding.added ?? finding.original;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(finding);
    }
    this.chosen = findings.filter((item) => modeOf(item) !== "keep").length;
    this.redactions = findings.filter(
      (item) => modeOf(item) === "redact",
    ).length;
    this.added = findings.filter((item) => item.added).length;
    const ordered = Array.from(groups.values()).toSorted(
      ([a], [b]) =>
        Number(!!a.added) - Number(!!b.added) ||
        (groups.size > 6
          ? (a.entityType ?? "").localeCompare(b.entityType ?? "")
          : 0),
    );
    this.previewList.hidden = !findings.length;
    this.previewList.replaceChildren();
    let previousType: string | undefined;
    for (const [index, items] of ordered.entries()) {
      const { original, entityType, added, marker } = items[0];
      const mode = modeOf(items[0]);
      const row = document.createElement("li");
      const details = document.createElement("div");
      details.className = "detail";
      const type = document.createElement("span");
      type.className = "type";
      const label = added
        ? "Added by you"
        : entityType
          ? (LABELS[entityType] ?? entityType)
          : "";
      if (groups.size <= 6 || label !== previousType || added)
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
          this.restoreFocus = `[data-row="${index}"] [data-mode="${choice}"]`;
          this.mode?.(original, choice);
        }),
      );
      if (added) {
        const flag = document.createElement("label");
        flag.className = "flagopt";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = this.flagged.has(added);
        box.addEventListener("change", () => {
          if (box.checked) this.flagged.add(added);
          else this.flagged.delete(added);
        });
        flag.append(box, "Always flag this phrase");
        row.append(flag);
      }
      this.previewList.append(row);
    }
    const bulk = this.panel.querySelector<HTMLElement>(".bulk")!;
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
          this.restoreFocus = `.bulk [data-mode="${choice}"]`;
          this.modeAll?.(choice);
        }),
        note,
      );
    }
    this.showActions();
    this.place();
  }
  /**
   * List the values that couldn't be checked with the rest, which stay as
   * typed.
   *
   * @param values Each value's type and text, in text order.
   */
  setUnresolved(
    values: readonly { entityType: string; original: string }[],
  ): void {
    this.unresolvedBox.querySelector("ul")!.replaceChildren(
      ...values.map(({ entityType, original }) => {
        const row = document.createElement("li");
        const type = document.createElement("span");
        type.className = "type";
        type.textContent = LABELS[entityType] ?? entityType;
        const value = document.createElement("span");
        value.className = "original";
        value.title = original;
        value.textContent = original;
        row.append(type, value);
        return row;
      }),
    );
    this.unresolvedBox.hidden = values.length === 0;
    this.place();
  }

  /** The DOM visibility is the sole surface owner; this typed projection adds no duplicate state. */
  get surface(): CircleSurface {
    if (!this.panel.hidden) return "popup";
    return this.wrap.querySelector<HTMLElement>(".tooltip")!.hidden
      ? "circle"
      : "tooltip";
  }

  private openPopup(): void {
    this.panel.querySelector(".bulk")!.before(this.menu);
    this.panel.hidden = false;
    this.wrap.querySelector<HTMLElement>(".tooltip")!.hidden = true;
    this.dot.setAttribute("aria-expanded", "true");
  }

  close(): void {
    this.comparison.hidden = true;
    this.panel.hidden = true;
    this.dot.setAttribute("aria-expanded", "false");
  }

  /** Pop the count without resizing the circle's hit target or popup anchor. */
  private bump(): void {
    const count = this.dot.querySelector<HTMLElement>(".count");
    if (
      typeof count?.animate !== "function" ||
      window.matchMedia?.("(prefers-reduced-motion: reduce)").matches
    )
      return;
    count.animate(
      [
        { transform: "scale(1)" },
        { transform: "scale(1.06)" },
        { transform: "scale(1)" },
      ],
      { duration: 160, easing: "ease-out" },
    );
  }

  private get changeCount(): number {
    if (this.settled !== "found") return 0;
    return this.previewList.hidden ? this.maskable : this.chosen;
  }

  private showActions(): void {
    // During a re-check the last findings' actions stay, but wait
    const rechecking =
      this.kind === "checking" && this.dot.dataset.previous === "found";
    const found = this.kind === "found" || rechecking;
    const intercepted = !this.paused.hidden;
    this.buttons.send.disabled = this.busy;
    const primary = this.buttons.pseudonymize;
    const chosen = this.changeCount;
    primary.hidden = !found && this.kind !== "clean";
    primary.removeAttribute("aria-describedby");
    if (chosen) {
      const action =
        this.maskOnlyMode || this.redactions === chosen
          ? "Redact"
          : this.redactions
            ? "Apply"
            : "Mask";
      if (action !== "Apply")
        primary.setAttribute("aria-describedby", this.comparison.id);
      const count = document.createElement("span");
      count.className = "action-count";
      count.textContent = String(chosen);
      const suffix = intercepted ? " and send" : "";
      primary.replaceChildren(action + " ", count, suffix);
      const verb = action === "Apply" ? "Apply changes to" : action;
      primary.setAttribute(
        "aria-label",
        `${verb} ${detailCount(chosen)}${suffix}`,
      );
    } else {
      primary.removeAttribute("aria-label");
      primary.textContent = intercepted ? "Send as is" : "Close (no changes)";
    }
    primary.disabled = this.busy || rechecking;
    const locked = this.busy || this.kind === "checking";
    this.field.form.hidden = !found && this.kind !== "clean";
    this.menu.querySelector<HTMLButtonElement>(".inline-start")!.disabled =
      locked;
    this.field.input.disabled = locked;
    this.field.update();
    for (const control of this.panel.querySelectorAll<HTMLButtonElement>(
      ".seg button",
    )) {
      const reversible = control.dataset.mode === "replace";
      if (reversible || control.dataset.mode === "redact")
        control.setAttribute("aria-describedby", this.comparison.id);
      if (reversible) explainVaultDown(control, this.maskOnlyMode);
      control.disabled = locked || (reversible && this.maskOnlyMode);
    }
    for (const box of this.panel.querySelectorAll<HTMLInputElement>(
      ".flagopt input",
    ))
      box.disabled = locked || this.maskOnlyMode;
    this.buttons.undo.hidden = !this.history.undo;
    this.buttons.redo.hidden = !this.history.redo;
    this.buttons.undo.disabled = this.busy || !this.history.undo;
    this.buttons.redo.disabled = this.busy || !this.history.redo;
    if (!locked && this.restoreFocus) {
      this.panel.querySelector<HTMLElement>(this.restoreFocus)?.focus();
      this.restoreFocus = undefined;
    }
  }
  /**
   * Move the badge on the next frame, for when the chat box may have moved.
   * Many calls in one frame cost one layout.
   */
  reposition(): void {
    if (this.frame || this.controller.signal.aborted) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.place();
    });
  }

  /**
   * Keep the badge just outside the chat box: beside its bottom-right corner,
   * or above that corner when there's no room beside it.
   */
  private place(): void {
    if (!this.anchor) return;
    const box = visibleBox(this.anchor);
    this.wrap.style.visibility = box ? "" : "hidden";
    if (!box) return;
    const { size } = this.shape;
    const beside = window.innerWidth - box.right >= GAP + size + TAB_ROOM;
    // The wrapper is the circle's bottom-right corner, placed from the box's
    // own edges so the window's width and scrollbars don't move it
    this.wrap.style.left = `${beside ? box.right + GAP + size : box.right - GAP}px`;
    this.wrap.style.top = `${
      beside ? box.bottom : Math.max(box.top - GAP, size + GAP)
    }px`;
    this.placePanel();
  }

  /** Size and round the badge to its shape, the same in every state. */
  private applyShape(): void {
    this.wrap.style.setProperty("--size", `${this.shape.size}px`);
    this.wrap.style.setProperty("--radius", this.shape.radius);
  }

  /** Keep the popup on screen without moving the badge away from the editor. */
  private placePanel(): void {
    if (this.panel.hidden || this.wrap.hidden) return;
    const dot = this.dot.getBoundingClientRect();
    // The Undo toast occupies the strip above the circle. Keep the fixed
    // popup outside that strip so its controls cannot intercept Undo clicks.
    const anchorTop = this.toast.hidden
      ? dot.top
      : Math.min(dot.top, this.toast.getBoundingClientRect().top);
    const above = anchorTop - GAP * 2;
    const below = window.innerHeight - dot.bottom - GAP * 2;
    this.panel.style.maxHeight = `${Math.max(0, above, below)}px`;
    const { width, height } = this.panel.getBoundingClientRect();
    this.panel.style.left = `${Math.max(
      GAP,
      Math.min(dot.right - width, window.innerWidth - width - GAP),
    )}px`;
    const top = anchorTop - GAP - height;
    this.panel.style.top = `${top >= GAP ? top : dot.bottom + GAP}px`;
  }
}
