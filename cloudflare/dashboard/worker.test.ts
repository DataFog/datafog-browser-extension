import { readdirSync, readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vitest";

import { USAGE_EVENTS } from "../../src/usage-schema";
import dashboard from "./worker";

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
  expect(html.match(/preserveAspectRatio=/g)).toHaveLength(USAGE_EVENTS.length);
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
    const counts = USAGE_EVENTS.map((event, i) => {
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
      USAGE_EVENTS.length + 1,
    );
    expect(html.match(/class="(?:base|bar)"/g)).toHaveLength(
      (USAGE_EVENTS.length + 1) * days,
    );
    expect(html).toContain("<td>200</td><td>200</td>");
    expect(html).toContain("Uncategorized errors");
    const legacy =
      200 -
      ["pdf_error", "masking_error", "vault_error", "restoration_error"].reduce(
        (sum, category) =>
          sum + counts[USAGE_EVENTS.findIndex((event) => event === category)],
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
