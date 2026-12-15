import { USAGE_EVENTS } from "../src/usage-schema";

interface Statement {
  bind(...values: (string | number)[]): Statement;
  run(): Promise<unknown>;
}

interface Env {
  DB: { prepare(sql: string): Statement };
  LIMITER: { limit(input: { key: string }): Promise<{ success: boolean }> };
}

const events = new Set<string>(USAGE_EVENTS);
const maxBytes = 64;
const errorCategories = new Set([
  "pdf_error",
  "masking_error",
  "vault_error",
  "restoration_error",
]);

function empty(status: number, cors = false): Response {
  const headers = new Headers({ "Cache-Control": "no-store" });
  if (cors) headers.set("Access-Control-Allow-Origin", "*");
  return new Response(null, { status, headers });
}

// Count raw bytes even without Content-Length. The protocol is strictly ASCII.
async function readBody(
  body: ReadableStream<Uint8Array>,
): Promise<string | null> {
  const reader = body.getReader();
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text;
    if (text.length + value.length > maxBytes) {
      await reader.cancel();
      return null;
    }
    text += String.fromCharCode(...value);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const { headers, url } = request;
    if (url !== new URL(url).origin + "/v1/count") return empty(404);
    if (request.method !== "POST") return empty(405);
    if (!/^chrome-extension:\/\/[a-p]{32}$/.test(headers.get("origin") ?? ""))
      return empty(403);
    if (
      headers.has("authorization") ||
      headers.has("cookie") ||
      headers.has("referer")
    )
      return empty(400, true);
    if (
      headers.has("content-encoding") ||
      !/^text\/plain(?:;\s*charset=utf-8)?$/i.test(
        headers.get("content-type") ?? "",
      )
    )
      return empty(415, true);
    if (!request.body) return empty(400, true);
    if (Number(headers.get("content-length")) > maxBytes)
      return empty(413, true);

    try {
      const body = await readBody(request.body);
      if (body === null) return empty(413, true);
      const match = /^([a-z0-9_]+):([1-9][0-9]?|100)$/.exec(body);
      if (!match || !events.has(match[1])) return empty(400, true);

      // Shared per location. No client-specific rate-limit keys.
      const { success } = await env.LIMITER.limit({ key: "v1/count" });
      if (!success) return empty(429, true);

      // A classified failure increments its category and the overall count
      // atomically. An older client sends processing_error alone.
      const includeTotal = errorCategories.has(match[1]) ? 1 : 0;
      await env.DB.prepare(
        `INSERT INTO daily_counts (day, event, total)
         SELECT date('now'), ?1, ?2
         UNION ALL SELECT date('now'), 'processing_error', ?2 WHERE ?3 = 1
         ON CONFLICT(day, event) DO UPDATE SET total = total + excluded.total`,
      )
        .bind(match[1], Number(match[2]), includeTotal)
        .run();
      return empty(204, true);
    } catch {
      return empty(503, true);
    }
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    // Retain today and the preceding 89 UTC days.
    await env.DB.prepare(
      "DELETE FROM daily_counts WHERE day < date('now', '-89 days')",
    ).run();
  },
};
