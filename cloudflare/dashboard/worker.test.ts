import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vitest";

import * as schema from "../../src/usage-schema";
import createDashboard from "./worker";

const release = schema.RELEASE_VERSIONS[0];
const dashboard = createDashboard(
  readFileSync(new URL("../../theme.css", import.meta.url), "utf8"),
  {
    "fonts/geist-latin.woff2": new ArrayBuffer(8),
    "fonts/OFL.txt": "font license",
  },
);

const path = crypto.randomUUID();
const url = "https://example.test/" + path + "/";
const password: string = crypto.randomUUID();
const credentials = (username = "team", secret = password) => ({
  authorization: "Basic " + btoa(username + ":" + secret),
});
const get = (query = "") =>
  new Request(url + query, { headers: credentials() });

function fixture() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const migrations = new URL("../migrations/", import.meta.url);
  for (const name of readdirSync(migrations).toSorted()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  const env = {
    DASHBOARD_PASSWORD: password,
    DASHBOARD_PATH: path,
    FAILURES: { limit: vi.fn(async () => ({ success: true })) },
    DB: {
      prepare: vi.fn((sql: string) => ({
        bind: (...args: string[]) => ({
          async all() {
            return {
              results: db
                .prepare(sql)
                .all(...args)
                .map((row) => ({
                  day: String(row.day),
                  version: row.version === null ? null : String(row.version),
                  event: String(row.event),
                  total: Number(row.total),
                })),
            };
          },
        }),
      })),
    },
  };
  return { env, db };
}

test("the private font routes require team access and never query D1", async () => {
  const { env } = fixture();
  const font = "fonts/geist-latin.woff2";
  expect((await dashboard.fetch(new Request(url + font), env)).status).toBe(
    401,
  );
  const response = await dashboard.fetch(get(font), env);
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("font/woff2");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect((await response.arrayBuffer()).byteLength).toBe(8);
  expect(await (await dashboard.fetch(get("fonts/OFL.txt"), env)).text()).toBe(
    "font license",
  );
  for (const file of [
    "fonts/other.woff2",
    font + "?days=7",
    "constructor",
    "__proto__",
  ]) {
    expect((await dashboard.fetch(get(file), env)).status).toBe(404);
  }
  expect(env.DB.prepare).not.toHaveBeenCalled();
});

test("only valid HTTPS Basic credentials can reach the database", async () => {
  const { env } = fixture();
  for (const headers of [
    { authorization: "" },
    credentials("other"),
    credentials("team", "invalid"),
  ]) {
    const response = await dashboard.fetch(new Request(url, { headers }), env);
    expect(response.status).toBe(401);
    expect(response.headers.get("www-authenticate")).toMatch(/^Basic /);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.body).toBeNull();
  }
  env.FAILURES.limit.mockResolvedValueOnce({ success: false });
  expect((await dashboard.fetch(new Request(url), env)).status).toBe(429);
  expect(
    (await dashboard.fetch(new Request("http://example.test/"), env)).status,
  ).toBe(403);
  for (const secret of [undefined, "", "short"]) {
    expect(
      (await dashboard.fetch(get(), { ...env, DASHBOARD_PASSWORD: secret }))
        .status,
    ).toBe(503);
  }
  expect(env.DB.prepare).not.toHaveBeenCalled();
});

test("a password alone cannot reveal a report or discover the link", async () => {
  const { env } = fixture();
  for (const target of [
    "https://example.test/",
    "https://example.test/" + crypto.randomUUID() + "/",
  ]) {
    const response = await dashboard.fetch(
      new Request(target, { headers: credentials() }),
      env,
    );
    expect(response.status).toBe(404);
    expect(response.headers.has("www-authenticate")).toBe(false);
  }
  for (const link of [undefined, "short", ""]) {
    expect(
      (await dashboard.fetch(get(), { ...env, DASHBOARD_PATH: link })).status,
    ).toBe(503);
  }
  expect(env.DB.prepare).not.toHaveBeenCalled();
});

test("rejects arbitrary queries, paths and writes before reading D1", async () => {
  const { env } = fixture();
  for (const request of [
    get("?days=1"),
    get("?days=7&days=90"),
    get("?sql=SELECT"),
    get("api"),
    new Request(url, { method: "POST", headers: credentials() }),
  ]) {
    const response = await dashboard.fetch(request, env);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body).toBeNull();
  }
  expect(env.DB.prepare).not.toHaveBeenCalled();
});

test("empty dashboard shows all counters with privacy and framing protections", async () => {
  const { env } = fixture();
  const response = await dashboard.fetch(get(), env);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("No counts received");
  expect(html).toContain('?days=30" aria-current="page"');
  expect(html).toContain("five to seven hours after opt-in");
  expect(html).not.toContain("preserveAspectRatio=");
  expect(html.match(/type="radio"/g)).toHaveLength(3);
  expect(html).toContain('id="metric-0" aria-controls="chart-0" checked');
  expect(html).toContain('font-family: "Geist"');
  expect(html).not.toMatch(/<script|https?:|SELECT /i);
  expect(html).not.toContain(password);
  const csp = response.headers.get("content-security-policy");
  expect(csp).toContain("default-src 'none'");
  expect(csp).toContain("frame-ancestors 'none'");
  expect(csp).toContain(
    "style-src 'nonce-" + html.match(/<style nonce="([^"]+)"/)?.[1] + "'",
  );
  expect(response.headers.get("referrer-policy")).toBe("no-referrer");
  expect(response.headers.get("cache-control")).toContain("no-store");
  expect(env.FAILURES.limit).not.toHaveBeenCalled();
});

test.each([7, 30, 90])(
  "reports %i UTC dates including today and zero-filled gaps",
  async (days) => {
    const { env, db } = fixture();
    db.exec(`INSERT INTO daily_counts VALUES
    (date('now', '-${days} days'), 'extension_installed', 500),
    (date('now', '-${days - 1} days'), 'extension_installed', 12),
    (date('now'), 'extension_installed', 1);
    PRAGMA query_only = ON;`);
    const html = await (
      await dashboard.fetch(get("?days=" + days), env)
    ).text();
    expect(html).toContain("<td>1</td><td>13</td>");
    expect(html.match(/<th scope="row">\d{4}-/g)).toHaveLength(days);
    expect(html).not.toContain("No counts received");
    expect(env.DB.prepare).toHaveBeenCalledTimes(1);
  },
);

test("D1 failures return a generic error instead of SQL details or misleading zeroes", async () => {
  const { env, db } = fixture();
  db.exec("DROP TABLE daily_counts");
  const response = await dashboard.fetch(get(), env);
  expect(response.status).toBe(503);
  expect(response.body).toBeNull();
});

test.each([7, 30, 90])(
  "shows each counter and daily trend with legacy errors in the %i-day view",
  async (days) => {
    const { env, db } = fixture();
    const put = db.prepare(
      "INSERT INTO daily_counts VALUES (date('now'), ?, ?)",
    );
    // Unique values distinguish the underlying events, including new counters.
    const counts = schema.USAGE_EVENTS.map((event, i) => {
      const count = event === "processing_error" ? 200 : i + 1;
      put.run(event, count);
      return count;
    });
    const html = await (
      await dashboard.fetch(get("?days=" + days), env)
    ).text();
    expect(html).toContain("Active profile days");
    expect(html).toContain("First mask within 24 hours of install");
    const daily = html.split("<details>")[1];
    for (const value of counts) {
      expect(daily).toContain("<td>" + value + "</td>");
    }
    expect(html.match(/preserveAspectRatio=/g)).toHaveLength(
      schema.USAGE_EVENTS.length + 1,
    );
    expect(html.match(/<polyline /g)).toHaveLength(3);
    expect(html.match(/<title>[^<]+ · [0-9,]+<\/title>/g)).toHaveLength(
      3 * days,
    );
    expect(html.match(/class="(?:base|bar)"/g)).toHaveLength(
      (schema.USAGE_EVENTS.length + 1 - 3) * days,
    );
    expect(html).toContain("<td>200</td><td>200</td>");
    expect(html).toContain("Uncategorized errors");
    const legacy =
      200 -
      ["pdf_error", "masking_error", "vault_error", "restoration_error"].reduce(
        (sum, category) =>
          sum +
          counts[schema.USAGE_EVENTS.findIndex((event) => event === category)],
        0,
      );
    expect(html).toContain(`<td>${legacy}</td><td>${legacy}</td>`);
  },
);

test("fully categorized errors show the original total once without a residual", async () => {
  const { env, db } = fixture();
  db.exec(`INSERT INTO daily_counts VALUES
    (date('now'), 'processing_error', 5),
    (date('now'), 'pdf_error', 2),
    (date('now'), 'vault_error', 3)`);
  const html = await (await dashboard.fetch(get(), env)).text();
  expect(html).toContain("<td>5</td><td>5</td>");
  expect(html).not.toContain("Uncategorized errors");
});

test("one empty overview metric keeps the other daily charts available", async () => {
  const { env, db } = fixture();
  db.exec(`INSERT INTO daily_counts VALUES
    (date('now'), 'masking_completed', 5),
    (date('now'), 'pdf_processed', 3)`);
  const html = await (await dashboard.fetch(get(), env)).text();
  expect(html).not.toContain("No counts received");
  expect(html).toContain("No reports for this metric in the selected period");
  expect(html.match(/<polyline /g)).toHaveLength(2);
  expect(html).toContain("Masking actions<strong>5</strong>");
  expect(html).toContain("PDFs processed<strong>3</strong>");
});

test("release comparisons use a shared daily scale without inflating the overall counters", async () => {
  const { env, db } = fixture();
  db.exec(`INSERT INTO daily_counts VALUES
    (date('now'), 'masking_completed', 9),
    (date('now','-1 day'), 'masking_completed', 6),
    (date('now'), 'processing_error', 2),
    (date('now'), 'restoration_error', 2),
    (date('now'), 'restoration_completed', 12);
    INSERT INTO release_counts VALUES
    (date('now'), '${release}','masking_completed', 6),
    (date('now'), '${release}','processing_error', 1),
    (date('now'), '${release}','restoration_error', 1),
    (date('now'), '${release}','restoration_completed', 12),
    (date('now', '-7 days'), '${release}','pdf_processed', 500),
    (date('now'), '<b>tag</b>', 'masking_completed', 1);
    PRAGMA query_only = ON;`);
  const response = await dashboard.fetch(get("?days=7"), env);
  expect(response.status).toBe(200);
  const html = await response.text();
  expect(html).toContain("Masking actions<strong>15</strong>");
  expect(html).not.toContain("<b>tag</b>");
  const health = html
    .split('<section aria-labelledby="health">')[1]
    .split("</section>")[0];
  expect(health).toContain("Release health");
  expect(health).toContain(release);
  expect(health).toContain("Unversioned");
  expect(health).not.toContain("500");
  expect(health).not.toContain("Active profile days");
  const mask = health.split("Masking actions")[1].split("</tr>")[0];
  expect(mask).toContain("</svg>6</div>");
  expect(mask).toContain("</svg>9</div>");
  expect(mask).toContain('height="19"');
  const restore = health.split("Restorations completed")[1].split("</tr>")[0];
  expect(restore).toContain("</svg>12</div>");
  expect(restore).toContain("0</div>");
  expect(
    health
      .split("All processing errors")[1]
      .split("</tr>")[0]
      .match(/<\/svg>1<\/div>/g),
  ).toHaveLength(2);
  expect(env.DB.prepare).toHaveBeenCalledOnce();
});

test("a dashboard without approved version subtotals directs readers to Chrome for adoption", async () => {
  const { env, db } = fixture();
  db.exec("INSERT INTO daily_counts VALUES (date('now'), 'pdf_processed', 4)");
  const html = await (await dashboard.fetch(get(), env)).text();
  expect(html).toContain("No reports with a release version");
  expect(html).toContain("Daily users by item");
  expect(html).not.toContain("Unversioned");
});

test("inconsistent release subtotals fail closed rather than displaying negative counts", async () => {
  const { env, db } = fixture();
  db.exec(
    `INSERT INTO release_counts VALUES (date('now'), '${release}', 'processing_error', 5)`,
  );
  expect((await dashboard.fetch(get(), env)).status).toBe(503);
});

test("each rollout has a separate column in release order", async () => {
  // Simulate the next allowed release without accepting it on the wire.
  const catalogue: { RELEASE_VERSIONS: readonly string[] } = schema;
  const releases = vi.spyOn(catalogue, "RELEASE_VERSIONS", "get");
  onTestFinished(() => releases.mockRestore());
  releases.mockReturnValue(["1.4.0", "1.3.0"]);
  const { env, db } = fixture();
  db.exec(`INSERT INTO daily_counts VALUES (date('now'), 'pdf_processed', 23);
    INSERT INTO release_counts VALUES
      (date('now'), '1.3.0', 'pdf_processed', 8),
      (date('now'), '1.4.0', 'pdf_processed', 13);`);
  const html = await (await dashboard.fetch(get(), env)).text();
  const health = html
    .split('<section aria-labelledby="health">')[1]
    .split("</section>")[0];
  expect(health).toMatch(/1\.4\.0.*1\.3\.0.*Unversioned/);
  const pdf = health.split("PDFs processed")[1].split("</tr>")[0];
  expect(pdf).toMatch(/<\/svg>13<.*<\/svg>8<.*<\/svg>2</);
});

const storeConfig = {
  STORE_PUBLISHER_ID: "publisher",
  STORE_ITEM_ID: "b".repeat(32),
  STORE_CLIENT_ID: "local-test-client",
  STORE_CLIENT_SECRET: "dummy-test-client-secret",
  STORE_REFRESH_TOKEN: "dummy-refresh-token",
};

test("version adoption uses a separate, authenticated and cached Store snapshot", async () => {
  const read = vi.fn(async () => ({
    day: "2026-12-09",
    versions: [
      { version: "1.3.0", users: 250 },
      { version: "1.4.0", users: 750 },
    ],
  }));
  const app = createDashboard("", {}, read);
  const { env, db } = fixture();
  const configured = { ...env, ...storeConfig };
  await app.fetch(new Request(url), configured);
  await app.fetch(get(), env);
  expect(read).not.toHaveBeenCalled();
  db.exec("PRAGMA query_only = ON");
  for (const days of [7, 30]) {
    const html = await (
      await app.fetch(get("?days=" + days), configured)
    ).text();
    expect(html).toContain("Version adoption");
    expect(html).toContain("Dec 9, 2026");
    expect(html).toContain("75.0%</td><td>750");
    expect(html).toContain("25.0%</td><td>250");
    expect(html).toContain("No counts received");
    expect(html).not.toMatch(/dummy-|<script|https?:/);
  }
  expect(read).toHaveBeenCalledOnce();
});

test("Store outages or unexpected version labels cannot disrupt the private dashboard", async () => {
  const { env } = fixture();
  for (const read of [
    async () => {
      throw new Error("temporary outage");
    },
    async () => ({
      day: "2026-12-09",
      versions: [{ version: "<script>", users: 10 }],
    }),
  ]) {
    const app = createDashboard("", {}, read);
    const response = await app.fetch(get(), { ...env, ...storeConfig });
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Daily users by item");
    expect(html).not.toMatch(/<script>|temporary outage/);
  }
});
