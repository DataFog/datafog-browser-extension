import { LOGO } from "../../src/logo";
import {
  HEALTH_EVENTS,
  RELEASE_VERSIONS,
  type UsageEvent,
} from "../../src/usage-schema";
import type { Adoption } from "./adoption";
import { styles } from "./styles";

export interface DailyTotal {
  day: string;
  version: string | null;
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

function trend(
  values: number[],
  peak = Math.max(...values),
  dates?: string[],
): string {
  if (!peak) return '<span aria-hidden="true">—</span>';
  const bars = values.map((n, i) => {
    const height = n ? Math.max(2, Math.round((38 * n) / peak)) : 1;
    const title = dates ? `<title>${dates[i]} · ${format(n)}</title>` : "";
    return `<rect x="${10 * i}" y="${40 - height}" width="8" height="${height}" rx="1" class="${n ? "bar" : "base"}">${title}</rect>`;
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

// Each column is a subset of the all-version totals. Show the residual
// separately so old builds never read as reports from the newest release.
function releaseHealth(
  dates: string[],
  totals: DailyTotal[],
  overall: Map<string, number>,
): string {
  const columns = RELEASE_VERSIONS.map((version) => {
    const data = new Map<string, number>();
    for (const row of totals) {
      if (row.version === version)
        data.set(row.day + "/" + row.event, row.total);
    }
    return { version, data };
  }).filter(({ data }) => data.size);
  if (!columns.length)
    return '<p class="guide">No reports with a release version in this period.</p>';

  const rows = HEALTH_EVENTS.map((event) => {
    const keys = dates.map((day) => day + "/" + event);
    const series = columns.map(({ data }) =>
      keys.map((key) => data.get(key) ?? 0),
    );
    const residual = keys.map(
      (key, i) =>
        (overall.get(key) ?? 0) -
        series.reduce((sum, values) => sum + values[i], 0),
    );
    if (residual.some((value) => value < 0))
      throw new Error("Invalid subtotal");
    series.push(residual);
    const peak = Math.max(...series.flat());
    const cells = series
      .map((values) => {
        const sum = values.reduce((a, b) => a + b, 0);
        return `<td><div>${trend(values, peak, dates)}${format(sum)}</div></td>`;
      })
      .join("");
    return `<tr><th scope="row">${labels[event]}</th>${cells}</tr>`;
  }).join("");
  return `
    <p class="guide">Bars show daily counts on a shared scale within each row. Numbers show period totals. Unversioned includes older builds and batches spanning an upgrade.</p>
    <div class="releases" tabindex="0" role="region" aria-label="Release comparison">
      <table aria-label="Reliability by extension version"><thead><tr>
        <th scope="col">Activity</th>${columns.map(({ version }) => `<th scope="col">${version}</th>`).join("")}<th scope="col">Unversioned</th>
      </tr></thead><tbody>${rows}</tbody></table>
    </div>
    <p class="guide">Higher usage can lead to more errors. These counts cannot establish failure rates.</p>`;
}

function adoptionTable(snapshot?: Adoption): string {
  const fallback =
    '<p class="guide">For version adoption, use the Chrome Web Store developer dashboard under Analytics → Users → Daily users by item.</p>';
  if (!snapshot || !/^\d{4}-\d{2}-\d{2}$/.test(snapshot.day)) return fallback;
  const date = new Date(snapshot.day);
  if (!Number.isFinite(date.getTime())) return fallback;
  const { versions } = snapshot;
  if (
    versions.some(
      ({ version, users }) =>
        !/^\d{1,5}(?:\.\d{1,5}){0,3}$/.test(version) ||
        !Number.isSafeInteger(users) ||
        users < 0,
    )
  )
    return fallback;
  const total = versions.reduce((sum, v) => sum + v.users, 0);
  if (!total || !Number.isSafeInteger(total)) return fallback;
  const rows = versions
    .toSorted((a, b) => b.users - a.users)
    .map(({ version, users }) => {
      const percent = (users / total) * 100;
      const share =
        percent > 0 && percent < 0.1 ? "&lt;0.1" : percent.toFixed(1);
      return `<tr><th scope="row">${version}</th><td><svg aria-hidden="true" viewBox="0 0 100 8" preserveAspectRatio="none"><rect y="2" height="4" width="100" class="base"/><rect y="2" height="4" width="${percent}" class="bar"/></svg></td><td>${share}%</td><td>${format(users)}</td></tr>`;
    })
    .join("");
  return `<section aria-labelledby="adoption">
    <h2 id="adoption">Version adoption</h2>
    <p class="guide">Chrome Web Store · ${calendar.format(date)} · Share of daily users reported by version. These figures are separate from opt-in counts.</p>
    <table class="adoption"><thead><tr><th scope="col">Version</th><th scope="col" colspan="2">Share</th><th scope="col">Daily users</th></tr></thead><tbody>${rows}</tbody></table>
  </section>`;
}

export function render(
  dates: string[],
  totals: DailyTotal[],
  nonce: string,
  theme = "",
  adoption?: Adoption,
): string {
  // Only known labels, server dates and validated numbers reach the page.
  const data = new Map<string, number>();
  for (const { day, event, total, version } of totals) {
    if (!Number.isSafeInteger(total) || total < 0)
      throw new Error("Invalid total");
    if (version === null) data.set(day + "/" + event, total);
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
      ? "Opt-in reports by day received. Trends run from oldest to newest."
      : "No counts received for this period. The extension schedules its first report five to seven hours after opt-in."
  }</p>
  <section aria-labelledby="health">
    <h2 id="health">Release health</h2>
    ${releaseHealth(dates, totals, data)}
  </section>
  ${adoptionTable(adoption)}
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
