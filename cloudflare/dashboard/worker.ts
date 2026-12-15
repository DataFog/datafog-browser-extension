import { createHash, timingSafeEqual } from "node:crypto";
import { render, type DailyTotal } from "./report";

interface Env {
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

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const nonce = crypto.randomUUID();
    const headers = new Headers({
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": `default-src 'none'; style-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'`,
      "X-Frame-Options": "DENY",
      "X-Content-Type-Options": "nosniff",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "Strict-Transport-Security": "max-age=31536000",
    });
    const reject = (status: number) => new Response(null, { status, headers });
    const url = new URL(request.url);
    if (url.protocol !== "https:") return reject(403);
    if (request.method !== "GET") return reject(405);
    // Challenge only on the team's private link. Require a high-entropy path
    // in addition to the shared password, even for already signed-in browsers.
    const path = env.DASHBOARD_PATH;
    if (!path || !/^[A-Za-z0-9_-]{32,64}$/.test(path)) return reject(503);
    if (!timingSafeEqual(digest(url.pathname), digest("/" + path + "/")))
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

      const days = Number(range?.[1] ?? 30);
      const now = Date.now();
      const dates = Array.from({ length: days }, (_, index) =>
        new Date(now - (days - 1 - index) * 86400000)
          .toISOString()
          .slice(0, 10),
      );
      const { results } = await env.DB.prepare(
        "SELECT day, event, total FROM daily_counts WHERE day BETWEEN ? AND ?",
      )
        .bind(dates[0], dates[days - 1])
        .all();

      const html = render(dates, results, nonce);
      headers.set("Content-Type", "text/html; charset=utf-8");
      return new Response(html, { headers });
    } catch {
      return reject(503);
    }
  },
};
