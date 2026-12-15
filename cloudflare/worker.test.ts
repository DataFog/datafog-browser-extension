import { readFileSync, readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { expect, onTestFinished, test, vi } from "vitest";

import {
  HEALTH_EVENTS,
  RELEASE_VERSIONS,
  USAGE_EVENTS,
} from "../src/usage-schema";
import worker from "./worker";

const release = RELEASE_VERSIONS[0];

function fixture() {
  const db = new DatabaseSync(":memory:");
  onTestFinished(() => db.close());
  const migrations = new URL("./migrations/", import.meta.url);
  for (const name of readdirSync(migrations).toSorted()) {
    db.exec(readFileSync(new URL(name, migrations), "utf8"));
  }
  const env = {
    DB: {
      async batch(statements: { run(): Promise<unknown> }[]) {
        db.exec("BEGIN");
        try {
          for (const stmt of statements) await stmt.run();
          db.exec("COMMIT");
        } catch (error) {
          db.exec("ROLLBACK");
          throw error;
        }
      },
      prepare(sql: string) {
        const statement = db.prepare(sql);
        let args: (string | number)[] = [];
        return {
          bind(...values: (string | number)[]) {
            args = values;
            return this;
          },
          async run() {
            return statement.run(...args);
          },
        };
      },
    },
    LIMITER: { limit: vi.fn(async () => ({ success: true })) },
  };
  return { db, env };
}

const url = "https://example.test/v1/count";
const origin = "chrome-extension://" + "a".repeat(32);
const post = (body = "pdf_processed:1", headers: Record<string, string> = {}) =>
  new Request(url, { method: "POST", headers: { origin, ...headers }, body });

test("the migrated event catalogue matches the extension's allowlist", async () => {
  const { db, env } = fixture();
  const rows = db.prepare("SELECT event FROM events ORDER BY event").all();
  expect(rows.map((row) => row.event)).toEqual(USAGE_EVENTS.toSorted());
  for (const event of USAGE_EVENTS) {
    expect((await worker.fetch(post(event + ":1"), env)).status).toBe(204);
  }
});

test("accepted reports only increment the UTC day's aggregate", async () => {
  const { db, env } = fixture();
  const response = await worker.fetch(
    post("pdf_processed:100", {
      "content-type": "text/plain",
      "cf-connecting-ip": "192.0.2.5",
      "user-agent": "example",
    }),
    env,
  );
  expect(response.status).toBe(204);
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.body).toBeNull();
  expect((await worker.fetch(post(), env)).status).toBe(204);
  expect(env.LIMITER.limit.mock.calls).toEqual([
    [{ key: "v1/count" }],
    [{ key: "v1/count" }],
  ]);
  expect(db.prepare("SELECT * FROM daily_counts").all()).toEqual([
    {
      day: new Date().toISOString().slice(0, 10),
      event: "pdf_processed",
      total: 101,
    },
  ]);
});

test("only the extension's simple POST on the exact path can increment counts", async () => {
  const { db, env } = fixture();
  for (const request of [
    new Request(url),
    new Request(url, { method: "OPTIONS" }),
    new Request(url + "?id=123", post()),
    new Request(url + "/", post()),
    new Request(url, { method: "POST", body: "pdf_processed:1" }),
    post(undefined, { origin: "https://example.test" }),
    post(undefined, { origin: origin + ".test" }),
    post(undefined, { cookie: "id=123" }),
    post(undefined, { authorization: "Bearer example" }),
    post(undefined, { referer: "https://example.test" }),
    post(undefined, { "content-type": "application/json" }),
    post(undefined, { "content-encoding": "gzip" }),
  ]) {
    const response = await worker.fetch(request, env);
    expect(response.status).toBeGreaterThanOrEqual(400);
    expect(response.body).toBeNull();
  }
  expect(env.LIMITER.limit).not.toHaveBeenCalled();
  expect(db.prepare("SELECT * FROM daily_counts").all()).toEqual([]);
});

test("rejects extra fields, malformed counts and oversized streams before storage", async () => {
  const { env } = fixture();
  for (const body of [
    "",
    "unknown:1",
    "pdf_processed:1:123",
    "pdf_processed:1:123.0.0",
    "pdf_processed:1:1.3.0-id",
    "pdf_processed:1:1.3.0:2",
    "pdf_processed:1:",
    `extension_installed:1:${release}`,
    `active_day:1:${release}`,
    "pdf_processed:1\n",
    "pdf_processed:1\npdf_processed:1",
    "\ufeffpdf_processed:1",
    ...["0", "01", "101", "-1", " 1", "1.2", "1e1", "+1"].map(
      (n) => "pdf_processed:" + n,
    ),
  ]) {
    expect((await worker.fetch(post(body), env)).status).toBe(400);
  }
  expect((await worker.fetch(post("x".repeat(65)), env)).status).toBe(413);
  expect(env.LIMITER.limit).not.toHaveBeenCalled();
});

test("throttling drops writes and storage errors stay private", async () => {
  const { env, db } = fixture();
  env.LIMITER.limit.mockResolvedValueOnce({ success: false });
  expect((await worker.fetch(post(), env)).status).toBe(429);
  expect(db.prepare("SELECT * FROM daily_counts").all()).toEqual([]);
  db.exec("DROP TABLE daily_counts");
  const response = await worker.fetch(post(), env);
  expect(response.status).toBe(503);
  expect(response.body).toBeNull();
});

test("cleanup retains today and the previous 89 UTC days", async () => {
  const { db, env } = fixture();
  db.exec(`INSERT INTO daily_counts VALUES
    (date('now', '-90 days'), 'pdf_processed', 1),
    (date('now', '-89 days'), 'pdf_processed', 2),
    (date('now'), 'pdf_processed', 3)`);
  db.exec(
    `INSERT INTO release_counts SELECT day, '1.3.0', event, total FROM daily_counts`,
  );
  await worker.scheduled(null, env);
  expect(
    db.prepare("SELECT total FROM release_counts ORDER BY day").all(),
  ).toEqual([{ total: 2 }, { total: 3 }]);
  expect(
    db.prepare("SELECT total FROM daily_counts ORDER BY day").all(),
  ).toEqual([{ total: 2 }, { total: 3 }]);
});

test("categories roll up exactly once alongside generic reports from older clients", async () => {
  const { env, db } = fixture();
  for (const body of [
    "processing_error:2",
    "masking_error:3",
    "pdf_error:1",
    "pdf_error:2",
    "vault_error:2",
    "restoration_error:1",
    "masking_completed:5",
  ]) {
    expect((await worker.fetch(post(body), env)).status).toBe(204);
  }
  expect(
    db.prepare("SELECT event,total FROM daily_counts ORDER BY event").all(),
  ).toEqual([
    { event: "masking_completed", total: 5 },
    { event: "masking_error", total: 3 },
    { event: "pdf_error", total: 3 },
    { event: "processing_error", total: 11 },
    { event: "restoration_error", total: 1 },
    { event: "vault_error", total: 2 },
  ]);
});

test("a rejected total cannot leave a partial category write", async () => {
  const { db, env } = fixture();
  db.exec("DELETE FROM events WHERE event='processing_error'");
  expect((await worker.fetch(post("vault_error:1"), env)).status).toBe(503);
  expect(db.prepare("SELECT * FROM daily_counts").all()).toEqual([]);
});

test("only fixed reliability counters and reviewed public versions can form subtotals", async () => {
  const { env } = fixture();
  expect(RELEASE_VERSIONS.length).toBeLessThanOrEqual(16);
  expect(new Set(RELEASE_VERSIONS).size).toBe(RELEASE_VERSIONS.length);
  for (const version of RELEASE_VERSIONS) {
    expect(version).toMatch(/^\d{1,5}\.\d{1,5}\.\d{1,5}$/);
    for (const event of USAGE_EVENTS) {
      const allowed = HEALTH_EVENTS.some((name) => name === event);
      const response = await worker.fetch(post(event + ":1:" + version), env);
      expect(response.status).toBe(allowed ? 204 : 400);
    }
  }
});

test("versioned reports contribute once to totals and their own error breakdown", async () => {
  const { env, db } = fixture();
  for (const body of [
    "pdf_error:2",
    `pdf_error:4:${release}`,
    `pdf_error:3:${release}`,
    `masking_completed:1:${release}`,
    `restoration_completed:2:${release}`,
  ])
    expect((await worker.fetch(post(body), env)).status).toBe(204);
  expect(
    db.prepare("SELECT event,total FROM daily_counts ORDER BY event").all(),
  ).toEqual([
    { event: "masking_completed", total: 1 },
    { event: "pdf_error", total: 9 },
    { event: "processing_error", total: 9 },
    { event: "restoration_completed", total: 2 },
  ]);
  expect(
    db
      .prepare(
        "SELECT event,total FROM release_counts WHERE version=? ORDER BY event",
      )
      .all(release),
  ).toEqual([
    { event: "masking_completed", total: 1 },
    { event: "pdf_error", total: 7 },
    { event: "processing_error", total: 7 },
    { event: "restoration_completed", total: 2 },
  ]);
});

test("a failed release breakdown leaves no partial global totals", async () => {
  const { env, db } = fixture();
  db.exec(
    "CREATE TRIGGER reject_subtotal BEFORE INSERT ON release_counts BEGIN SELECT RAISE(ABORT, 'test'); END;",
  );
  expect(
    (await worker.fetch(post(`vault_error:2:${release}`), env)).status,
  ).toBe(503);
  expect(db.prepare("SELECT * FROM daily_counts").all()).toEqual([]);
});
