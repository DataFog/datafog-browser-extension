/** Dedicated read-only credentials, separate from the release workflow. */
export interface StoreConfig {
  STORE_PUBLISHER_ID?: string;
  STORE_ITEM_ID?: string;
  STORE_CLIENT_ID?: string;
  STORE_CLIENT_SECRET?: string;
  STORE_REFRESH_TOKEN?: string;
}

export interface Adoption {
  day: string;
  versions: { version: string; users: number }[];
}

const readOnly = "https://www.googleapis.com/auth/chromewebstore.readonly";
const pageSize = 250;

function object(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

// Chrome versions have one to four components and at least one non-zero part.
function chromeVersion(value: unknown): value is string {
  return (
    typeof value === "string" &&
    /^(?:0|[1-9]\d{0,4})(?:\.(?:0|[1-9]\d{0,4})){0,3}$/.test(value) &&
    /[1-9]/.test(value) &&
    value.split(".").every((part) => Number(part) <= 65535)
  );
}

function parseRow(row: unknown, days: string[]) {
  if (!object(row) || !object(row.date)) return undefined;
  const { year, month, day } = row.date;
  if (
    typeof year !== "number" ||
    typeof month !== "number" ||
    typeof day !== "number"
  )
    return undefined;
  // Match actual calendar dates, without allowing Date to normalize e.g. Feb 30.
  const date = days.find((iso) => {
    const [y, m, d] = iso.split("-").map(Number);
    return year === y && month === m && day === d;
  });
  const dimensions: unknown = row.dimensionValues;
  const metrics: unknown = row.metricValues;
  if (
    !date ||
    !Array.isArray(dimensions) ||
    dimensions.length !== 1 ||
    !Array.isArray(metrics) ||
    metrics.length !== 1
  )
    return undefined;
  const version: unknown = dimensions[0];
  const metric: unknown = metrics[0];
  if (
    !chromeVersion(version) ||
    !object(metric) ||
    metric.metric !== "users" ||
    typeof metric.value !== "string" ||
    !/^(0|[1-9]\d{0,15})$/.test(metric.value)
  )
    return undefined;
  const users = Number(metric.value);
  if (!Number.isSafeInteger(users)) return undefined;
  return { date, version, users };
}

/** Fetch a complete snapshot or omit adoption. Never add daily users across days. */
export async function storeAdoption(
  config: StoreConfig,
): Promise<Adoption | undefined> {
  const {
    STORE_PUBLISHER_ID: publisher,
    STORE_ITEM_ID: item,
    STORE_CLIENT_ID: client,
    STORE_CLIENT_SECRET: secret,
    STORE_REFRESH_TOKEN: refresh,
  } = config;
  if (
    !publisher ||
    !/^[A-Za-z0-9_-]{1,128}$/.test(publisher) ||
    !item ||
    !/^[a-p]{32}$/.test(item) ||
    !client ||
    !secret ||
    !refresh
  )
    return undefined;

  try {
    const options = {
      signal: AbortSignal.timeout(4000),
      redirect: "error",
    } as const;
    const token = await fetch("https://oauth2.googleapis.com/token", {
      ...options,
      method: "POST",
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refresh,
        client_id: client,
        client_secret: secret,
      }),
    });
    if (!token.ok) return undefined;
    const auth: unknown = await token.json();
    if (
      !object(auth) ||
      auth.scope !== readOnly ||
      auth.token_type !== "Bearer" ||
      typeof auth.access_token !== "string" ||
      !/^[!-~]{1,4096}$/.test(auth.access_token)
    )
      return undefined;

    const now = Date.now();
    const days = Array.from({ length: 7 }, (_, index) =>
      new Date(now - (index + 1) * 86400000).toISOString().slice(0, 10),
    );
    const url = new URL(
      `https://chromewebstore.googleapis.com/v2/publishers/${publisher}/items/${item}:queryMetrics`,
    );
    const params = url.searchParams;
    params.set("metrics", "users");
    params.set("dimensions", "app-version");
    params.set("pageSize", String(pageSize));
    function setDate(field: string, iso: string) {
      const [year, month, day] = iso.split("-").map(Number);
      params.set(field + ".year", String(year));
      params.set(field + ".month", String(month));
      params.set(field + ".day", String(day));
    }
    setDate("timeSpec.firstDate", days[6]);
    setDate("timeSpec.lastDate", days[0]);

    const byDay = new Map<string, Map<string, number>>();
    const seen = new Set<string>();
    for (let page = 0; page < 4; page++) {
      const response = await fetch(url.href, {
        ...options,
        headers: { Authorization: "Bearer " + auth.access_token },
      });
      if (!response.ok) return undefined;
      const data: unknown = await response.json();
      if (
        !object(data) ||
        !Array.isArray(data.metricRows) ||
        data.metricRows.length > pageSize
      )
        return undefined;
      for (const value of data.metricRows) {
        const row = parseRow(value, days);
        if (!row) return undefined;
        const versions = byDay.get(row.date) ?? new Map<string, number>();
        if (versions.has(row.version)) return undefined;
        versions.set(row.version, row.users);
        byDay.set(row.date, versions);
      }
      const next = data.nextPageToken;
      if (next === undefined || next === "") {
        const day = days.find((date) => byDay.has(date));
        if (!day) return undefined;
        const versions = Array.from(byDay.get(day)!, ([version, users]) => ({
          version,
          users,
        }));
        if (
          !Number.isSafeInteger(
            versions.reduce((sum, row) => sum + row.users, 0),
          )
        )
          return undefined;
        return {
          day,
          versions: versions.toSorted((a, b) => b.users - a.users),
        };
      }
      if (typeof next !== "string" || next.length > 2048 || seen.has(next))
        return undefined;
      seen.add(next);
      params.set("pageToken", next);
    }
  } catch {
    // Network and OAuth failures must never leak credentials or suppress local counts.
  }
  return undefined;
}
