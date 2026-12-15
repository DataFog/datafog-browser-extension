# Opt-in usage counts

The Worker accepts one `text/plain` POST to `/v1/count` per counter, e.g.
`pdf_processed:3`. The collector validates the [shared event list](../src/usage-schema.ts)
and an integer from 1 to 100, adds it to the UTC **receipt** day's total
and returns an empty 204. The collector has no read endpoint.

Nine reliability counters can include an approved extension version as a
third field, e.g. `pdf_processed:3:1.3.0`. D1 commits the matching
`release_counts` subtotal and `daily_counts` total in [one transaction](https://developers.cloudflare.com/d1/worker-api/d1-database/#batch).
Never sum these two tables. Existing unversioned reports still update only
`daily_counts`. No other properties are accepted.

## Privacy and interpretation

- The application stores `day`, `event`, `total` and, for release subtotals,
  an approved public `version` alongside the fixed event catalogue. No client ID, IP address, document or prompt content,
  site, device details or individual event rows are stored by the Worker.
  Small totals can still reveal activity. Restrict D1 access.
- Cloudflare handles [network metadata](https://developers.cloudflare.com/fundamentals/reference/http-headers/)
  including IP addresses in transit. Keep [Workers Logs](https://developers.cloudflare.com/workers/observability/logs/workers-logs/),
  traces and Logpush disabled. Check account-wide logging separately.
  Use aggregate Worker metrics for health and avoid tailing live requests.
- A [cron trigger](https://developers.cloudflare.com/workers/configuration/cron-triggers/)
  at 00:05 UTC removes days older than today and the previous 89 days.
  Check scheduled runs for failures. D1 [recovery history](https://developers.cloudflare.com/d1/platform/limits/)
  may retain earlier database states for up to 30 more days on paid plans.
- Treat counts as directional. Only opted-in clients report, reports can
  be dropped, and anyone can spoof the extension origin. The shared
  [rate limit](https://developers.cloudflare.com/workers/runtime-apis/bindings/rate-limit/)
  is approximately 600 valid requests per minute per Cloudflare location.
  It uses a constant key. Counts cannot establish unique users or link steps
  to a person.

## Test and deploy

With Node 24 and the repository dependencies installed, run from the repo root.

```sh
npx tsc --noEmit -p cloudflare
npx vitest run --root cloudflare
cd cloudflare
npx wrangler@4 d1 migrations apply datafog-extension-counts --local
npx wrangler@4 dev --local
```

For production, authenticate Wrangler to the intended Cloudflare account.
Check the database ID and rate-limit namespace in `wrangler.jsonc`. For a
fresh environment, create a dedicated D1 database and replace the binding ID
first. Apply [migrations](https://developers.cloudflare.com/d1/reference/migrations/)
before deploying the Worker and releasing clients. From `cloudflare/` run

```sh
npx wrangler@4 d1 migrations apply datafog-extension-counts --remote
npx wrangler@4 deploy
```

Verify the resulting `workers.dev` URL matches the extension endpoint. Test
valid submissions locally to avoid inflating production totals.

Roll out an extension of the event catalogue by applying the additive D1
migration first, then deploying the collector and dashboard, then shipping
the extension. Older builds can continue to report the original events.
Previous activity is never backfilled.

Apply migration 0003 before either new Worker. It creates an empty
`release_counts` table without modifying existing rows. Both tables share
the same 90-day cleanup. For each release, prepend its approved version
to `RELEASE_VERSIONS` in the shared schema and deploy both Workers before
the client. Tests limit the catalogue to 16 public versions. Keep active
versions and the entire 90-day reporting window covered. Retiring a version
makes the collector reject reports carrying that value, so review the
retention window and client adoption before rotating entries. Existing
clients without a version continue to work.

If a rollback is needed, leave the additive table and collector in place.
The previous dashboard can still read all daily totals. Restoring an old
collector too would reject versioned reports and suspend release cleanup.

Each classified error request increments the category and `processing_error`
together in each applicable table. Generic reports from older clients increment
only `processing_error`. The dashboard shows any difference as uncategorized.
Never add the parent total to its categories. See [metric definitions](../docs/usage-counts.md).

## Read aggregates

In the authenticated [D1 console](https://developers.cloudflare.com/d1/sql-api/sql-statements/),
get all 19 totals over the last 90 UTC dates, including zeros.

```sql
SELECT e.event, COALESCE(SUM(d.total), 0) AS total
FROM events AS e
LEFT JOIN daily_counts AS d
  ON d.event = e.event AND d.day >= date('now', '-89 days')
GROUP BY e.event ORDER BY e.event;
```

For a single day's full report, replace the date condition with
`d.day = date('now', '-1 day')` for yesterday. For a daily series with
zeroes for missing events and dates, use

```sql
WITH RECURSIVE days(day) AS (
  SELECT date('now', '-89 days')
  UNION ALL
  SELECT date(day, '+1 day') FROM days WHERE day < date('now')
)
SELECT days.day, e.event, COALESCE(d.total, 0) AS total
FROM days CROSS JOIN events AS e
LEFT JOIN daily_counts AS d ON d.day = days.day AND d.event = e.event
ORDER BY days.day, e.event;
```

## Team dashboard

The separate `datafog-extension-metrics` Worker serves HTML at a private HTTPS link
ending in `/<DASHBOARD_PATH>/` (including the trailing slash). Sign in as `team` with the shared password. Choose 7, 30 (default)
or 90 UTC days. Select Active profile days, Masking actions or PDFs processed
to switch the daily chart with the mouse or arrow keys. Expand **Daily totals
for all events** to read exact values. Missing days show zero. An unavailable
database returns 503.

**Release health** compares the same nine reliability counters across
versions. Within each row all versions use the same daily scale. The
unversioned column is the difference between the daily totals and all
displayed release subtotals. It includes legacy clients. Counts depend on
report volume and cannot establish failure rates or installation share.

**Version adoption** is optional. The authenticated dashboard Worker can
read aggregate daily users by version with the [Store metrics API](https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/queryMetrics).
It requests only `users` grouped by `app-version` and displays the most recent
available day from the previous seven days, regardless of the report range.
Percentages use the sum of reported version counts. No Store records are
joined to extension reports or stored in D1. The Worker caches only this
aggregate snapshot in memory for up to an hour.

Use a separate OAuth client and refresh token with **only** the
`https://www.googleapis.com/auth/chromewebstore.readonly` scope. Never reuse
the release workflow's publishing credentials. Follow the [Store OAuth guide](https://developer.chrome.com/docs/webstore/using-api)
with the read-only scope. From `cloudflare/dashboard/`, set the following
Worker secrets using the interactive prompts.

```sh
npx wrangler@4 secret put STORE_PUBLISHER_ID
npx wrangler@4 secret put STORE_ITEM_ID
npx wrangler@4 secret put STORE_CLIENT_ID
npx wrangler@4 secret put STORE_CLIENT_SECRET
npx wrangler@4 secret put STORE_REFRESH_TOKEN
```

If access is unconfigured or data is unavailable, the dashboard still shows
the D1 totals and directions to [Store analytics](https://developer.chrome.com/docs/extensions/develop/concepts/extensions-update-lifecycle).
Only the authenticated dashboard Worker contacts Google. No reader or
extension credentials are sent to the Store.

Wrangler bundles the shared extension theme, Geist fonts and their license
through `dashboard/index.ts`. The same credentials protect the page and its
fonts. Changes to `theme.css` or either font take effect on the dashboard at
the next dashboard Worker deployment.

Deploy from `cloudflare/dashboard/` after migrating the collector database.
Verify both Workers point to the same D1 ID. At first deployment, the page
stays closed until both [Worker secrets](https://developers.cloudflare.com/workers/configuration/secrets/)
are set.

```sh
npx wrangler@4 deploy
npx wrangler@4 secret put DASHBOARD_PATH
npx wrangler@4 secret put DASHBOARD_PASSWORD
```

Generate an independent random path (32 to 64 URL-safe Base64 characters,
without padding). Share the full link privately. It can appear in browser
history and link previews. Use a separate randomly generated password, ideally
at least 24 printable ASCII characters without spaces. Keep it in a team
password manager. Never put the password in a URL, config, shell command,
extension or PR. Rotate both secrets when access changes. [Basic authentication](https://developers.cloudflare.com/workers/examples/basic-auth/)
uses one shared credential. Browsers can remember it until the session ends,
so use a private window on shared devices. Failed authentication is limited
to about 30 attempts per minute per Cloudflare location.

The dashboard only performs a fixed, parameterized SELECT. The D1 binding
itself has write capability, so restrict who can deploy changes to this Worker.
