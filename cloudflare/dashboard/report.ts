import { LOGO } from "../../src/logo";
import type { UsageEvent } from "../../src/usage-schema";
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
  first_pdf_processed: "First PDF previews",
  activation_within_24_hours: "First mask within 24 hours of install",
  active_day: "Active profile days",
  masking_completed: "Masking actions",
  pdf_processed: "PDFs processed",
  pdf_review_completed: "PDF reviews completed",
  manual_mask_applied: "Outputs with manual masks",
  automatic_finding_dismissed: "Reviews keeping automatic findings",
  reversible_masking_used: "Outputs with reversible masks",
  restoration_completed: "Restorations completed",
  sixth_pdf_within_30_days: "Sixth PDF within 30 days",
  processing_error: "All processing errors",
  pdf_error: "PDF errors",
  masking_error: "Masking errors",
  vault_error: "Vault errors",
  restoration_error: "Restoration errors",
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
  totals: DailyTotal[],
  nonce: string,
  theme = "",
): string {
  // Only known labels, server dates and validated numbers reach the page.
  const data = new Map<string, number>();
  for (const { day, event, total } of totals) {
    if (!Number.isSafeInteger(total) || total < 0)
      throw new Error("Invalid total");
    data.set(day + "/" + event, total);
  }
  function metric(event: UsageEvent) {
    const values = dates.map((day) => data.get(day + "/" + event) ?? 0);
    return {
      label: labels[event],
      values,
      sum: values.reduce((a, b) => a + b, 0),
    };
  }
  const highlights = [
    metric("active_day"),
    metric("masking_completed"),
    metric("pdf_processed"),
  ];
  const totalErrors = metric("processing_error");
  const categories = [
    metric("pdf_error"),
    metric("masking_error"),
    metric("vault_error"),
    metric("restoration_error"),
  ];
  // The collector increments a category and its parent in one statement.
  // Older clients only incremented the parent.
  const unclassified = totalErrors.values.map(
    (total, i) =>
      total - categories.reduce((sum, category) => sum + category.values[i], 0),
  );
  const hasLegacyReports = unclassified.some((n) => n > 0);
  if (hasLegacyReports) {
    categories.push({
      label: "Uncategorized errors",
      values: unclassified,
      sum: unclassified.reduce((a, b) => a + b, 0),
    });
  }
  const groups = [
    {
      title: "Getting started",
      rows: [
        metric("extension_installed"),
        metric("onboarding_completed"),
        metric("first_successful_masking"),
        metric("activation_within_24_hours"),
        metric("first_pdf_processed"),
      ],
    },
    {
      title: "Masking and recovery",
      rows: [
        metric("manual_mask_applied"),
        metric("automatic_finding_dismissed"),
        metric("reversible_masking_used"),
        metric("restoration_completed"),
      ],
    },
    {
      title: "PDF milestones",
      rows: [
        metric("pdf_review_completed"),
        metric("sixth_pdf_within_30_days"),
      ],
    },
    { title: "Processing errors", rows: [totalErrors, ...categories] },
  ];
  const metrics = [...highlights, ...groups.flatMap((group) => group.rows)];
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
  const cards = highlights
    .map(
      ({ label, values, sum }) =>
        `<article><h2>${label}</h2><strong>${format(sum)}</strong>${trend(values)}</article>`,
    )
    .join("");
  const activity = groups
    .map(
      ({ title, rows }) => `
    <div class="panel">
      <table aria-label="${title}">
        <thead><tr><th scope="col">${title}</th><th scope="col">Daily trend</th><th scope="col">Today</th><th scope="col">Total</th></tr></thead>
        <tbody>${rows
          .map(
            ({ label, values, sum }) =>
              `<tr><th scope="row">${label}</th><td>${trend(values)}</td><td>${format(values[dates.length - 1])}</td><td>${format(sum)}</td></tr>`,
          )
          .join("")}</tbody>
      </table>
    </div>`,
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
<style nonce="${nonce}">${theme}${styles}</style>
</head>
<body>
<header><div class="wrap"><b>${LOGO}datafog</b><span>Browser extension</span><small>Team access</small></div></header>
<main class="wrap">
  <div class="heading">
    <div><h1>Extension activity</h1><p>${range} · UTC · Today is partial</p></div>
    <nav aria-label="Reporting period">${tabs}</nav>
  </div>
  ${metrics.some((m) => m.sum) ? "" : "<aside>No counts received for this period. Reports arrive in batches after opt-in.</aside>"}
  <section aria-label="Activity overview">${cards}</section>
  <p><b>Active profile days</b> count each opted-in profile once per UTC day with a successful mask, PDF preview or delivery, explicit restoration or Keep action. A profile can contribute on multiple days.</p>
  <p>Counts are grouped by day received. Bars run from oldest to newest. Each chart uses its own scale.</p>
  ${activity}
  <p>The total includes every category.${hasLegacyReports ? " Older versions report errors without a category." : ""}</p>
  <details>
    <summary>Daily totals for all events</summary>
    <div tabindex="0" role="region" aria-label="Daily totals, newest first">
      <table><thead><tr><th scope="col">UTC date</th>${metrics.map(({ label }) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
      <tbody>${daily}</tbody></table>
    </div>
  </details>
  <footer><b>Opt-in reports only.</b> The 24-hour window starts at fresh install. Each successful masking action counts once, even when it covers several values.
    A PDF counts at its first successful preview and a review completes at the first successful copy or insertion.
    Reports can be delayed or missed. These counts cannot identify unique people or link actions across steps.</footer>
</main>
</body>
</html>`;
}
