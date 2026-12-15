import {
  isHealthEvent,
  isReleaseVersion,
  USAGE_EVENTS,
} from "../src/usage-schema";

interface Statement {
  bind(...values: (string | number)[]): Statement;
  run(): Promise<unknown>;
}

interface Env {
  DB: {
    prepare(sql: string): Statement;
    batch(statements: Statement[]): Promise<unknown>;
  };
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
      const match = /^([a-z0-9_]+):([1-9][0-9]?|100)(?::([0-9.]+))?$/.exec(
        body,
      );
      if (!match || !events.has(match[1])) return empty(400, true);

      const [, event, count, version] = match;
      if (version && (!isHealthEvent(event) || !isReleaseVersion(version)))
        return empty(400, true);

      // Shared per location. No client-specific rate-limit keys.
      const { success } = await env.LIMITER.limit({ key: "v1/count" });
      if (!success) return empty(429, true);

      // D1 batches commit together. Bind the same UTC receipt date to both
      // upserts even if they run on either side of midnight.
      const day = new Date().toISOString().slice(0, 10);
      const args = [
        day,
        event,
        Number(count),
        errorCategories.has(event) ? 1 : 0,
      ];
      const overall = env.DB.prepare(
        `INSERT INTO daily_counts (day, event, total)
         SELECT ?1, ?2, ?3
         UNION ALL SELECT ?1, 'processing_error', ?3 WHERE ?4 = 1
         ON CONFLICT(day, event) DO UPDATE SET total = total + excluded.total`,
      ).bind(...args);
      if (!version) await overall.run();
      else {
        const subtotal = env.DB.prepare(
          `INSERT INTO release_counts (day, version, event, total)
           SELECT ?1, ?5, ?2, ?3
           UNION ALL SELECT ?1, ?5, 'processing_error', ?3 WHERE ?4 = 1
           ON CONFLICT(day, version, event) DO UPDATE SET total = total + excluded.total`,
        ).bind(...args, version);
        await env.DB.batch([overall, subtotal]);
      }
      return empty(204, true);
    } catch {
      return empty(503, true);
    }
  },

  async scheduled(_controller: unknown, env: Env): Promise<void> {
    // Retain today and the preceding 89 UTC days.
    await env.DB.batch([
      env.DB.prepare(
        "DELETE FROM daily_counts WHERE day < date('now', '-89 days')",
      ),
      env.DB.prepare(
        "DELETE FROM release_counts WHERE day < date('now', '-89 days')",
      ),
    ]);
  },
};
