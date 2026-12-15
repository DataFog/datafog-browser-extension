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

const shortDate = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  timeZone: "UTC",
});

function trend(values: number[]): string {
  const peak = Math.max(...values);
  if (!peak) return '<span aria-hidden="true">—</span>';
  const bars = values.map((n, i) => {
    const height = n ? Math.max(2, Math.round((38 * n) / peak)) : 1;
    return `<rect x="${10 * i}" y="${40 - height}" width="8" height="${height}" rx="1" class="${n ? "bar" : "base"}"/>`;
  });
  return `<svg aria-hidden="true" viewBox="0 0 ${values.length * 10 - 2} 40" preserveAspectRatio="none">${bars.join("")}</svg>`;
}

// Plot counts as received. A straight segment connects consecutive UTC days.
function timeline(dates: string[], values: number[]): string {
  const peak = Math.max(...values);
  if (!peak)
    return '<p class="empty">No reports for this metric in the selected period</p>';
  const top = Math.ceil(peak / 2) * 2;
  const step = 1000 / (dates.length - 1);
  const points = values
    .map(
      (value, i) =>
        Math.round(i * step) + "," + Math.round(160 * (1 - value / top)),
    )
    .join(" ");
  const ticks = dates.map((day) => shortDate.format(new Date(day)));
  const targets = values
    .map(
      (value, i) =>
        `<rect x="${Math.round((i - 0.5) * step)}" width="${Math.ceil(step)}" height="160" fill="transparent"><title>${ticks[i]} · ${format(value)}</title></rect>`,
    )
    .join("");
  return `
    <div class="timeline" aria-hidden="true">
      <div class="axis"><span>${format(top)}</span><span>${format(top / 2)}</span><span>0</span></div>
      <svg viewBox="0 0 1000 160" preserveAspectRatio="none">
        <path d="M0 0H1000M0 80H1000M0 160H1000" vector-effect="non-scaling-stroke"/>
        <polygon points="0,160 ${points} 1000,160"/>
        <polyline points="${points}" vector-effect="non-scaling-stroke"/>
        ${targets}
      </svg>
      <div class="dates"><span>${ticks[0]}</span><span>${ticks[Math.floor(ticks.length / 2)]}</span><span>${ticks.at(-1)}</span></div>
    </div>`;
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
    {
      ...metric("active_day"),
      note: "Each opted-in profile counts once per UTC day with a successful mask, PDF preview or delivery, explicit restoration or Keep action.",
    },
    {
      ...metric("masking_completed"),
      note: "Each successful masking action counts once, even if it covers several values.",
    },
    {
      ...metric("pdf_processed"),
      note: "Each PDF review counts at its first successful preview. Opening a file again starts a new review.",
    },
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
  const hasReports = metrics.some(({ sum }) => sum > 0);
  const overview = highlights
    .map(
      ({ label, values, sum, note }, i) => `
    <input class="sr" type="radio" name="metric" id="metric-${i}" aria-controls="chart-${i}"${i === 0 ? " checked" : ""}>
    <label for="metric-${i}">${label}<strong>${format(sum)}</strong></label>
    <figure id="chart-${i}" aria-label="${label}">
      ${hasReports ? timeline(dates, values) : ""}
      <figcaption>${note}</figcaption>
    </figure>`,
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
<header><div class="wrap"><b>${LOGO}datafog</b><span>Browser extension</span><small>Team dashboard</small></div></header>
<main class="wrap">
  <div class="heading">
    <div><h1>Extension activity</h1><p>${range} · UTC · Today is partial</p></div>
    <nav aria-label="Reporting period">${tabs}</nav>
  </div>
  <div class="overview" role="radiogroup" aria-label="Daily activity chart">${overview}</div>
  <p class="guide">${
    hasReports
      ? "Opt-in reports by day received. Each trend runs from oldest to newest on its own scale."
      : "No counts received for this period. The extension schedules its first report five to seven hours after opt-in."
  }</p>
  ${activity}
  <p class="guide">The error total includes every category.${hasLegacyReports ? " Older versions report errors without a category." : ""}</p>
  <details>
    <summary>Daily totals for all events</summary>
    <div tabindex="0" role="region" aria-label="Daily totals, newest first">
      <table><thead><tr><th scope="col">UTC date</th>${metrics.map(({ label }) => `<th scope="col">${label}</th>`).join("")}</tr></thead>
      <tbody>${daily}</tbody></table>
    </div>
  </details>
  <footer>
    <p>The 24-hour window starts at installation. A PDF review completes at the first successful copy or insertion.</p>
    <p>Reports may arrive late or go missing. The same profile can contribute on multiple days, so these totals cannot measure unique users or link their actions.</p>
  </footer>
</main>
</body>
</html>`;
}
