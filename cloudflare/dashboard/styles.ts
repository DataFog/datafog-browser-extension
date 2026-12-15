export const styles = `
* { box-sizing: border-box }
:root { color-scheme: light dark; --bg:#eef0ef; --card:white; --ink:#0e1316; --muted:#46505a; --line:#d2d8d7; --accent:#c0362c }
@media (prefers-color-scheme: dark) {
  :root { --bg:#0e1316; --card:#1a2226; --ink:#eef0ef; --muted:#a7b2b1; --line:#334247; --accent:#ff7a1a }
}
body { background:var(--bg); color:var(--ink); font:14px/1.5 system-ui,sans-serif; margin:0; font-variant-numeric:tabular-nums }
.wrap { width:min(1080px,92%); margin:auto }
header { border-bottom:1px solid var(--line); background:var(--card) }
header div,header b,.heading,nav { display:flex; align-items:center }
header div { padding:17px 0; gap:16px }
header b { font-size:23px; letter-spacing:-1px; gap:8px }
header svg { width:30px; height:30px }
header span { color:var(--muted); padding-left:16px; border-left:1px solid var(--line) }
small { margin-left:auto; letter-spacing:.08em; text-transform:uppercase; font:12px ui-monospace, monospace }
.heading { margin:34px 0 24px; justify-content:space-between; gap:16px; flex-wrap:wrap }
h1 { font-size:clamp(28px,4vw,38px); margin:0; letter-spacing:-.04em; line-height:1.2 }
p,footer { color:var(--muted); margin:8px 0 0 }
nav,.panel,article,aside,details { border:1px solid var(--line); border-radius:16px; background:var(--card) }
nav { padding:4px; border-radius:12px }
a { color:var(--muted); padding:8px 16px; font-weight:600; text-decoration:none; border-radius:8px }
a:hover { background:var(--bg) }
a[aria-current] { color:var(--card); background:var(--ink) }
a:focus-visible,summary:focus-visible { outline:3px solid var(--accent) }
aside { padding:14px 20px; margin-bottom:16px; border-left:4px solid var(--accent) }
section { display:grid; gap:16px; grid-template-columns:repeat(3,minmax(0,1fr)); margin-bottom:20px }
article { padding:18px 22px }
h2 { font-size:14px; margin:0; font-weight:550; color:var(--muted) }
strong { display:block; font-size:34px; letter-spacing:-.035em; margin:2px 0 8px }
main svg { display:block; width:100%; height:36px }
.bar { fill:var(--accent) }
.base { fill:var(--line) }
table { border-collapse:collapse; width:100%; text-align:right }
th,td { padding:11px 22px; font-weight:500; overflow-wrap:anywhere }
thead th { color:var(--muted); font-size:13px; padding-block:14px }
tbody tr { border-top:1px solid var(--line) }
tbody tr:hover { background:var(--bg) }
th:first-child { text-align:left }
.panel { margin-top:20px }
.panel thead th:first-child { font-size:15px; font-weight:650; color:var(--ink) }
.panel table { table-layout:fixed }
.panel th:first-child { width:36% }
.panel th:nth-child(2) { width:32%; text-align:left }
.panel td:last-child { font-weight:700 }
.panel svg { height:26px }
.panel + p { font-size:13px }
details { margin-top:20px }
summary { padding:16px 22px; font-weight:600; cursor:pointer }
details div { max-height:380px; overflow:auto }
details table { min-width:2540px }
details th { position:sticky; background:var(--card) }
details th:first-child { left:0; white-space:nowrap }
details thead th { top:0; z-index:1 }
details thead th:first-child { z-index:2 }
footer { margin:26px 0 44px; max-width:84ch }
@media(max-width:700px) {
  header span { display:none }
  .heading { margin:22px 0 16px }
  nav { width:100% }
  a { flex:1; text-align:center; padding-inline:2px }
  section { grid-template-columns:1fr; gap:8px; margin-bottom:14px }
  article { display:grid; grid-template-columns:1.4fr 1fr; padding:12px 16px; align-items:center; gap:0 10px }
  article svg { grid-area:1/2/3/3 }
  strong { font-size:24px; margin:0 }
  th,td { padding:10px 6px; font-size:13px }
  th:first-child { padding-left:12px }
  td:last-child,th:last-child { padding-right:12px }
  .panel th:first-child { width:39% }
  .panel th:nth-child(2) { width:23% }
  .panel thead th { font-size:12px }
  .panel thead th:first-child { font-size:13px }
}
`;
