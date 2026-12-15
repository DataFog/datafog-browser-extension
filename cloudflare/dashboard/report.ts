import { LOGO } from "../../src/logo";
import { USAGE_EVENTS, type UsageEvent } from "../../src/usage-schema";
import { styles } from "./styles";

export interface DailyTotal {
  day: string;
  event: string;
  total: number;
}

const labels: Record<UsageEvent, string> = {
  extension_installed: "Opt-in installs",
  onboarding_completed: "Onboarding completions",
  first_successful_masking: "First successful masks",
  pdf_processed: "PDFs processed",
  pdf_review_completed: "PDF reviews completed",
  manual_mask_applied: "Manual masks applied",
  automatic_finding_dismissed: "Automatic findings dismissed",
  reversible_masking_used: "Reversible masks used",
  restoration_completed: "Restorations completed",
  sixth_pdf_within_30_days: "Sixth PDF within 30 days",
  processing_error: "Processing errors",
};

const format = (value: number) => value.toLocaleString("en-US");
const calendar = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function trend(values: number[]): string {
  const peak = Math.max(1, ...values);
  const bars = values.map((n, i) => {
    const height = n ? Math.max(2, Math.round((38 * n) / peak)) : 1;
    return `<rect x="${10 * i}" y="${40 - height}" width="8" height="${height}" rx="1" class="${n ? "bar" : "base"}"/>`;
  });
  return `<svg aria-hidden="true" viewBox="0 0 ${values.length * 10 - 2} 40" preserveAspectRatio="none">${bars.join("")}</svg>`;
}

export function render(
  dates: string[],
  rows: DailyTotal[],
  nonce: string,
): string {
  // Only known labels, server dates and validated numbers reach the page.
  const data = new Map<string, number>();
  for (const { day, event, total } of rows) {
    if (!Number.isSafeInteger(total) || total < 0)
      throw new Error("Invalid total");
    data.set(day + "/" + event, total);
  }
  const metrics = USAGE_EVENTS.map((event) => {
    const values = dates.map((day) => data.get(day + "/" + event) ?? 0);
    return {
      label: labels[event],
      values,
      sum: values.reduce((a, b) => a + b, 0),
    };
  });
  const range = calendar.formatRange(
    new Date(dates[0]),
    new Date(dates[dates.length - 1]),
  );
  const tabs = [7, 30, 90]
    .map(
      (n) =>
        `<a href="?days=${n}"${n === dates.length ? ' aria-current="page"' : ""}>${n} days</a>`,
    )
    .join("");
  const cards = metrics
    .slice(0, 3)
    .map(
      ({ label, values, sum }) =>
        `<article><h2>${label}</h2><strong>${format(sum)}</strong>${trend(values)}</article>`,
    )
    .join("");
  const activity = metrics
    .slice(3)
    .map(
      ({ label, values, sum }) =>
        `<tr><th scope="row">${label}</th><td>${trend(values)}</td><td>${format(values[dates.length - 1])}</td><td>${format(sum)}</td></tr>`,
    )
    .join("");
  const daily = dates
    .map(
      (day, i) =>
        `<tr><th scope="row">${day}</th>${metrics.map(({ values }) => `<td>${format(values[i])}</td>`).join("")}</tr>`,
    )
    .toReversed()
    .join("");
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Extension activity · datafog</title>
<style nonce="${nonce}">${styles}</style>
</head>
<body>
<header><div class="wrap"><b>${LOGO}datafog</b><span>Browser extension</span><small>Team access</small></div></header>
<main class="wrap">
  <div class="heading">
    <div><h1>Extension activity</h1><p>${range} · UTC · Today is partial</p></div>
    <nav aria-label="Reporting period">${tabs}</nav>
  </div>
  ${metrics.some((m) => m.sum) ? "" : "<aside>No counts received for this period. Reports arrive in batches after opt-in.</aside>"}
  <section aria-label="Getting started">${cards}</section>
  <div class="panel">
    <table aria-label="Feature activity">
      <thead><tr><th scope="col">Feature</th><th scope="col">Daily trend</th><th scope="col">Today</th><th scope="col">Total</th></tr></thead>
      <tbody>${activity}</tbody>
    </table>
  </div>
  <p>Bars run from oldest to newest. Each chart uses its own scale.</p>
  <details>
    <summary>Daily totals for all events</summary>
    <div tabindex="0" role="region" aria-label="Daily totals, newest first">
      <table><thead><tr><th scope="col">UTC date</th>${metrics.map(({ label }) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
      <tbody>${daily}</tbody></table>
    </div>
  </details>
  <footer><b>Opt-in reports only.</b> Totals count actions by the day they arrived. Reports can be delayed or missed.
    These figures cannot tell us how many people used the extension or how they moved between steps.</footer>
</main>
</body>
</html>`;
}
