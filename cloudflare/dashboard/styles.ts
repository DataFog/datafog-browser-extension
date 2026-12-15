// Shared type, light/dark colors and radii come from the extension's theme.css.
export const styles = `
* { box-sizing:border-box }
body { background:var(--surface); color:var(--text); font:14px/20px var(--sans); font-variant-numeric:tabular-nums; margin:0 }
.wrap { max-width:1200px; margin:auto; padding:0 32px }
header { border-bottom:1px solid var(--line) }
header div,header b,nav,.heading { display:flex; align-items:center }
header div { min-height:60px; gap:16px }
header b { font-weight:500; font-size:20px; letter-spacing:-.03em; gap:8px }
header svg { width:28px; height:28px }
header span { padding-left:16px; border-left:1px solid var(--line); color:var(--muted) }
small { margin-left:auto; color:var(--muted); font-size:13px }
p,figure,h1 { margin:0 }
.heading { margin:32px 0 24px; justify-content:space-between; gap:16px; flex-wrap:wrap }
h1 { font-size:32px; font-weight:400; line-height:40px; letter-spacing:-.03em }
.heading p { margin-top:4px; color:var(--muted); font-size:13px }
nav { border:1px solid var(--line); border-radius:var(--radius-pill); gap:2px; padding:2px }
a { padding:8px 16px; color:var(--muted); border-radius:inherit; text-decoration:none; font-size:13px }
a:hover,label:hover,summary:hover { background:var(--hover); color:var(--text) }
a[aria-current] { background:var(--primary); color:var(--primary-text); font-weight:500 }
:focus-visible,input:focus-visible + label { outline:2px solid var(--focus); outline-offset:2px }
.overview { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); border:1px solid var(--line); border-radius:var(--radius-card) }
label { padding:16px 24px; color:var(--muted); cursor:pointer; display:grid; grid-template-rows:1fr auto; gap:4px; border-bottom:1px solid var(--line) }
label:first-of-type { border-top-left-radius:var(--radius-card) }
label:last-of-type { border-top-right-radius:var(--radius-card) }
strong { font-size:32px; font-weight:500; line-height:40px; color:var(--text); overflow-wrap:anywhere }
input:checked + label { color:var(--text); font-weight:500; border-bottom-color:var(--accent-text); box-shadow:inset 0 -1px var(--accent-text) }
figure { grid-column:1/-1; grid-row:2; display:none; padding:24px }
input:checked + label + figure { display:block }
figcaption,.guide,footer { color:var(--muted); font-size:13px }
.empty { margin-bottom:4px }
.timeline { display:grid; grid-template-columns:auto 1fr; gap:12px; margin:8px 0 16px; color:var(--muted); font:12px/16px var(--mono) }
.axis,.dates { display:flex; justify-content:space-between }
.axis { flex-direction:column; text-align:right; margin-block:-8px }
.dates { grid-column:2 }
.timeline svg { display:block; width:100%; height:180px }
.timeline path { stroke:var(--line); stroke-dasharray:4 4 }
.timeline polygon { fill:var(--token-bg) }
.timeline polyline { stroke:var(--accent-text); stroke-width:2; stroke-linejoin:round; fill:none }
.guide { margin-top:12px }
table { width:100%; text-align:right; border-collapse:collapse }
th,td { padding:8px 12px; font-weight:400; overflow-wrap:anywhere }
td { font:13px/20px var(--mono) }
thead th { color:var(--muted); font-size:13px; padding-block:12px }
th:first-child { text-align:left }
tbody tr { border-top:1px solid var(--line) }
tbody tr:hover { background:var(--hover) }
h2 { margin:28px 0 0; font-size:20px; font-weight:500; line-height:28px; letter-spacing:-.02em }
.adoption { border-bottom:1px solid var(--line) }
.adoption th:first-child { padding-left:0; width:22% }
.adoption td:nth-child(2) { width:50% }
.adoption td:nth-child(3) { white-space:nowrap }
.adoption svg { display:block; width:100%; height:16px }
.adoption .bar { fill:var(--accent-text) }
.adoption th:last-child,.adoption td:last-child { padding-right:0; white-space:nowrap }
.releases { overflow:auto; border-bottom:1px solid var(--line); margin-top:8px }
.releases th:first-child { position:sticky; left:0; background:var(--surface); min-width:180px; padding-left:0 }
.releases td div { display:grid; grid-template-columns:minmax(0,1fr) minmax(9ch,max-content); align-items:center; min-width:180px; white-space:nowrap; gap:8px }
.releases svg { width:100%; height:24px }
.releases td:last-child { color:var(--muted) }
.releases td:not(:last-child) .bar { fill:var(--accent-text) }
.panel { margin-top:20px; border-bottom:1px solid var(--line) }
.panel table { table-layout:fixed }
.panel th:first-child { width:36%; padding-left:0 }
.panel thead th:first-child { color:var(--text); font-weight:500; font-size:16px }
.panel th:nth-child(2) { width:32%; text-align:left }
.panel td:nth-child(2) { text-align:left; color:var(--muted) }
.panel td:last-child,.panel th:last-child { padding-right:0 }
.panel td:last-child { font-weight:500 }
.panel svg { display:block; width:100%; height:24px }
.bar { fill:var(--muted) }
.base { fill:var(--line) }
details { margin-top:24px; border-radius:var(--radius-control); border:1px solid var(--line) }
summary { padding:12px 16px; border-radius:inherit; font-weight:500; cursor:pointer }
details div { max-height:380px; overflow:auto }
details table { min-width:2320px }
details th { position:sticky; background:var(--surface) }
details th:first-child { left:0; white-space:nowrap; font:12px/20px var(--mono) }
details thead th { top:0; z-index:1 }
details thead th:first-child { z-index:2 }
footer { margin:24px 0 48px }
footer p + p { margin-top:4px }
@media(max-width:700px) {
  .wrap { padding-inline:16px }
  header span { display:none }
  header div { min-height:56px }
  .heading { margin:20px 0 16px }
  h1 { font-size:28px; line-height:36px }
  nav { width:100% }
  a { flex:1; text-align:center; padding:8px 0 }
  label { padding:12px 8px; font-size:13px; line-height:16px }
  strong { font-size:24px; line-height:32px }
  figure { padding:16px 12px }
  .timeline { font-size:11px; column-gap:8px }
  .timeline svg { height:120px }
  th,td { padding:8px 4px; font-size:13px }
  .adoption td:nth-child(2) { width:30% }
  .releases th:first-child { min-width:112px }
  .releases td div { grid-template-columns:1fr; min-width:90px; gap:2px }
  .releases td div > * { grid-row:2 }
  .releases svg { height:16px }
  .panel th:first-child { width:39% }
  .panel th:nth-child(2) { width:23% }
  .panel thead th { font-size:12px }
  .panel thead th:first-child { font-size:14px }
  .panel td { font-size:12px }
}
`;
