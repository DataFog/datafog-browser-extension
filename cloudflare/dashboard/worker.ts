import { createHash, timingSafeEqual } from "node:crypto";
import { render, type DailyTotal } from "./report";
import { storeAdoption, type StoreConfig } from "./adoption";

interface Env extends StoreConfig {
  DASHBOARD_PASSWORD?: string;
  DASHBOARD_PATH?: string;
  FAILURES: { limit(input: { key: string }): Promise<{ success: boolean }> };
  DB: {
    prepare(sql: string): {
      bind(...values: string[]): {
        all(): Promise<{ results: DailyTotal[] }>;
      };
    };
  };
}

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export default function createDashboard(
  theme: string,
  files: Readonly<Record<string, ArrayBuffer | string>>,
  readStore = storeAdoption,
) {
  // Cache only public release labels and aggregate counts in this isolate.
  // No credentials, tokens or authenticated HTML go into shared caches.
  let cached:
    | {
        key: string;
        until: number;
        snapshot: Awaited<ReturnType<typeof readStore>>;
      }
    | undefined;
  async function adoption(env: Env) {
    if (
      !env.STORE_ITEM_ID ||
      !env.STORE_PUBLISHER_ID ||
      !env.STORE_CLIENT_ID ||
      !env.STORE_REFRESH_TOKEN ||
      !env.STORE_CLIENT_SECRET
    )
      return undefined;
    const key = env.STORE_PUBLISHER_ID + "/" + env.STORE_ITEM_ID;
    const now = Date.now();
    if (cached?.key === key && cached.until > now) return cached.snapshot;
    const snapshot = await readStore(env).catch(() => undefined);
    cached = { key, until: now + (snapshot ? 3600000 : 60000), snapshot };
    return snapshot;
  }
  return {
    async fetch(request: Request, env: Env): Promise<Response> {
      const nonce = crypto.randomUUID();
      const headers = new Headers({
        "Cache-Control": "private, no-store",
        "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; font-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
        "X-Frame-Options": "DENY",
        "X-Content-Type-Options": "nosniff",
        "Referrer-Policy": "no-referrer",
        "X-Robots-Tag": "noindex, nofollow",
        "Strict-Transport-Security": "max-age=31536000",
      });
      const reject = (status: number) =>
        new Response(null, { status, headers });
      const url = new URL(request.url);
      if (url.protocol !== "https:") return reject(403);
      if (request.method !== "GET") return reject(405);
      // Challenge only on the team's private link. Require a high-entropy path
      // in addition to the shared password, even for already signed-in browsers.
      const path = env.DASHBOARD_PATH;
      if (!path || !/^[A-Za-z0-9_-]{32,64}$/.test(path)) return reject(503);
      const root = "/" + path + "/";
      if (
        !timingSafeEqual(
          digest(url.pathname.slice(0, root.length)),
          digest(root),
        )
      )
        return reject(404);
      const file = url.pathname.slice(root.length);
      if (file && (!Object.hasOwn(files, file) || url.search))
        return reject(404);
      const range = /^\?days=(7|30|90)$/.exec(url.search);
      if (url.search && !range) return reject(400);

      try {
        const secret = env.DASHBOARD_PASSWORD;
        if (!secret || !/^[!-~]{7,}$/.test(secret)) return reject(503);
        const expected = "Basic " + btoa("team:" + secret);
        const supplied = request.headers.get("authorization") ?? "";
        if (!timingSafeEqual(digest(expected), digest(supplied))) {
          const { success } = await env.FAILURES.limit({ key: "dashboard" });
          if (!success) return reject(429);
          headers.set("WWW-Authenticate", 'Basic realm="DataFog team"');
          return reject(401);
        }

        // Fonts and their license use the same access checks as the report.
        // No public asset bucket, database lookup or external font requests.
        if (file) {
          const body = files[file];
          headers.set(
            "Content-Type",
            typeof body === "string"
              ? "text/plain; charset=utf-8"
              : "font/woff2",
          );
          return new Response(body, { headers });
        }
        const days = Number(range?.[1] ?? 30);
        const now = Date.now();
        const dates = Array.from({ length: days }, (_, index) =>
          new Date(now - (days - 1 - index) * 86400000)
            .toISOString()
            .slice(0, 10),
        );
        const { results } = await env.DB.prepare(
          `SELECT day, event, total, NULL AS version FROM daily_counts WHERE day BETWEEN ?1 AND ?2
           UNION ALL
           SELECT day, event, total, version FROM release_counts WHERE day BETWEEN ?1 AND ?2`,
        )
          .bind(dates[0], dates[days - 1])
          .all();

        const html = render(dates, results, nonce, theme, await adoption(env));
        headers.set("Content-Type", "text/html; charset=utf-8");
        return new Response(html, { headers });
      } catch {
        return reject(503);
      }
    },
  };
}
