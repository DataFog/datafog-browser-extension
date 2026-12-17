/** The launch film's red wipe, using fixed examples even when blur is on. */
export function comparisonTooltip(
  mask: HTMLButtonElement,
  redact: HTMLButtonElement,
  root: ShadowRoot | HTMLElement,
) {
  const style = document.createElement("style");
  style.textContent = `
    #df-compare {
      position: absolute; bottom:calc(100% + 8px); left:50%; transform:translateX(-50%);
      pointer-events:none; background:linear-gradient(115deg,#1d292a,#0c1013);
      padding:12px 6px; border:1px solid #ffffff24; border-radius:13px;
      box-shadow:0 6px 22px #0003; color:#f7f8f5; width:min(296px, calc(100vw - 32px));
      font:12px/1.4 var(--df-sans); text-align:center;
    }
    #df-compare:not([hidden]) { display:grid; grid-template-columns:1fr 1fr }
    #df-compare > div + div { border-left:1px solid #ffffff26 }
    #df-compare small { color:#b5c4c2; font-size:11px }
    #df-compare .sample { display:grid; margin:7px 3px; position:relative; overflow:hidden }
    #df-compare .sample > span { grid-area:1/1; padding:4px 0 }
    #df-compare .after { background:#fe73611b; color:#ff7564; font:11px/17px var(--df-mono); border-radius:999px }
    #df-compare .sample::after { content:""; position:absolute; top:0; bottom:0; background:#c0362c; border-radius:999px }
    @media (prefers-reduced-motion:no-preference) {
      #df-compare .sample::after, #df-compare .sample > span {
        animation: 1.85s cubic-bezier(.65,0,.35,1) both;
      }
      #df-compare div:first-child .sample::after, #df-compare div:first-child .sample > span {
        animation-direction:alternate; animation-iteration-count:2;
      }
      #df-compare .sample::after { animation-name:df-wipe }
      #df-compare .sample .before { animation-name:df-cover }
      #df-compare .sample .after { animation-name:df-reveal }
    }
    @media (prefers-reduced-motion:reduce) {
      #df-compare .sample .before { grid-area: auto; grid-row:1 }
      #df-compare .sample .after { grid-row:2 }
    }
    @keyframes df-cover { 0%,23% {clip-path:inset(0)} 42%,100% {clip-path:inset(0 0 0 100%)} }
    @keyframes df-reveal { 0%,31% {clip-path:inset(0 100% 0 0)} 55%,100% {clip-path:inset(0)} }
    @keyframes df-wipe {
      0%,23% {left:0; right:100%} 31% {left:0} 42% {right:0} 55%,100% {left:100%; right:0}
    }
  `;
  root.append(style);
  const tip = document.createElement("div");
  tip.id = "df-compare";
  tip.hidden = true;
  tip.setAttribute("role", "tooltip");
  tip.innerHTML = `<div><strong>Mask ↔</strong><div class="sample"><span class="before">Emily Carter</span><span class="after">[[PERSON_7KQ4ZM]]</span></div><small>Can be restored</small></div>
  <div><strong>Redact →</strong><div class="sample"><span class="before">Emily Carter</span><span class="after">[PERSON]</span></div><small>Cannot be restored</small></div>`;
  const bar = mask.parentElement!;
  bar.append(tip);
  function show() {
    tip.hidden = false;
    tip.style.marginLeft = "0";
    const rect = tip.getBoundingClientRect();
    const below = bar.getBoundingClientRect().top < rect.height + 12;
    tip.style.bottom = below ? "auto" : "";
    tip.style.top = below ? "calc(100% + 8px)" : "";
    tip.style.marginLeft =
      Math.max(8 - rect.left, Math.min(0, window.innerWidth - 8 - rect.right)) +
      "px";
  }
  for (const button of [mask, redact]) {
    button.setAttribute("aria-describedby", tip.id);
    button.addEventListener("mouseenter", show);
    button.addEventListener("focus", show);
    for (const event of ["mouseleave", "blur", "click"])
      button.addEventListener(event, () => {
        tip.hidden = true;
      });
  }
}
