/** Shadow-DOM stylesheet for the inline badge and draft popup. */

import { SR_ONLY } from "./icons";
import { HOST_TOKENS } from "./tokens";

export const STYLE = `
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
  .paste-toast { flex: none; display: flex; align-items: center; width: max-content; padding: 6px 6px 6px 12px; border: 1px solid var(--df-line); border-radius: 999px; background: var(--df-surface); color: var(--df-text); }
  .paste-toast:not([hidden]) { animation: toast-in 140ms ease-out; }
  .paste-toast button { border:0; background:transparent; color:inherit; font:inherit; text-decoration:underline; cursor:pointer; }
  .paste-toast .toast-close { display: grid; place-items: center; width: 24px; height: 24px; margin-left: 4px; padding: 0; border-radius: 50%; color: var(--df-muted); }
  .paste-toast .toast-close:hover { background: var(--df-hover); color: var(--df-text); }
  .spin { animation: spin 1s linear infinite; }
  @media (prefers-reduced-motion: reduce) {
    .dot { transition: none; }
    .panel:not([hidden]), .paste-toast:not([hidden]), .dots i, .spin,
    .dot.checking .dots, .dot.checking:not([data-previous]) .mark,
    .dot.checking[data-previous]::after { animation: none; }
  }
  [hidden] { display: none !important; }
`;
