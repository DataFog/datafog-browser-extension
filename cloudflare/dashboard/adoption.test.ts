import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { storeAdoption } from "./adoption";

const config = {
  STORE_PUBLISHER_ID: "sample-publisher",
  STORE_ITEM_ID: "a".repeat(32),
  STORE_CLIENT_ID: "test-client",
  STORE_CLIENT_SECRET: "test-secret",
  STORE_REFRESH_TOKEN: "test-refresh",
};
const auth = {
  access_token: "test-token",
  token_type: "Bearer",
  scope: "https://www.googleapis.com/auth/chromewebstore.readonly",
};
const row = (day: number, version: string, value: string) => ({
  date: { year: 2026, month: 12, day },
  dimensionValues: [version],
  metricValues: [{ metric: "users", value }],
});
const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.spyOn(Date, "now").mockReturnValue(Date.UTC(2027, 0, 2, 14));
  vi.stubGlobal("fetch", fetchMock.mockReset());
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

test("invalid or missing configuration never contacts Google", async () => {
  for (const field of Object.keys(config)) {
    expect(await storeAdoption({ ...config, [field]: "" })).toBeUndefined();
  }
  expect(
    await storeAdoption({ ...config, STORE_PUBLISHER_ID: "a/b" }),
  ).toBeUndefined();
  expect(
    await storeAdoption({ ...config, STORE_ITEM_ID: "z".repeat(32) }),
  ).toBeUndefined();
  expect(fetchMock).not.toHaveBeenCalled();
});

test("the same read-only query collects all pages and shows only the newest reported day", async () => {
  fetchMock
    .mockResolvedValueOnce(Response.json(auth))
    .mockResolvedValueOnce(
      Response.json({
        metricRows: [row(27, "1.2.0", "1000"), row(31, "1.2.0", "9")],
        nextPageToken: "next&=1",
      }),
    )
    .mockResolvedValueOnce(
      Response.json({
        metricRows: [row(31, "1.3.0.1", "30"), row(29, "1.3.0.1", "500")],
      }),
    );
  const timeout = vi.spyOn(AbortSignal, "timeout");
  expect(await storeAdoption(config)).toEqual({
    day: "2026-12-31",
    versions: [
      { version: "1.3.0.1", users: 30 },
      { version: "1.2.0", users: 9 },
    ],
  });
  expect(timeout).toHaveBeenCalledWith(4000);
  expect(fetchMock).toHaveBeenCalledTimes(3);
  const [endpoint, grant] = fetchMock.mock.calls[0];
  expect(endpoint).toBe("https://oauth2.googleapis.com/token");
  expect(grant).toMatchObject({ method: "POST", redirect: "error" });
  expect(grant?.body).toEqual(
    new URLSearchParams({
      grant_type: "refresh_token",
      refresh_token: config.STORE_REFRESH_TOKEN,
      client_id: config.STORE_CLIENT_ID,
      client_secret: config.STORE_CLIENT_SECRET,
    }),
  );
  for (const [index, [url, req]] of fetchMock.mock.calls.slice(1).entries()) {
    const target = new URL(url instanceof Request ? url.url : url);
    expect(target.origin).toBe("https://chromewebstore.googleapis.com");
    expect(target.pathname).toBe(
      `/v2/publishers/sample-publisher/items/${config.STORE_ITEM_ID}:queryMetrics`,
    );
    expect(Object.fromEntries(target.searchParams)).toEqual({
      metrics: "users",
      dimensions: "app-version",
      pageSize: "250",
      "timeSpec.firstDate.year": "2026",
      "timeSpec.firstDate.month": "12",
      "timeSpec.firstDate.day": "26",
      "timeSpec.lastDate.year": "2027",
      "timeSpec.lastDate.month": "1",
      "timeSpec.lastDate.day": "1",
      ...(index ? { pageToken: "next&=1" } : {}),
    });
    expect(req?.signal).toBe(grant?.signal);
    expect(req?.redirect).toBe("error");
    expect(req?.headers).toEqual({ Authorization: "Bearer test-token" });
    expect(req?.body).toBeUndefined();
  }
});

test("refuses broad or unconfirmed OAuth scopes and malformed access tokens", async () => {
  for (const replacement of [
    { scope: undefined },
    { scope: auth.scope + " https://www.googleapis.com/auth/chromewebstore" },
    { access_token: "line\nbreak" },
    { token_type: "Basic" },
  ]) {
    fetchMock.mockResolvedValueOnce(Response.json({ ...auth, ...replacement }));
    expect(await storeAdoption(config)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledOnce();
    fetchMock.mockClear();
  }
});

test("version, date and count validation rejects unexpected rows and duplicate cells", async () => {
  const valid = row(31, "1.3.0", "50");
  for (const other of [
    valid,
    row(25, "1.2", "8"),
    row(32, "1.2", "8"),
    { ...valid, date: { year: 2027, month: 1, day: 2 } },
    { ...valid, dimensionValues: ["1.2", "country"] },
    { ...valid, metricValues: [{ metric: "users-7d", value: "5" }] },
    ...["<b>", "1.0.0.1.0", "01.1", "0.0", "1.65536"].map((version) =>
      row(31, version, "1"),
    ),
    ...["1e2", "-1", "4.2", "9007199254740992", "9007199254740991"].map(
      (value) => row(31, "1.2", value),
    ),
  ]) {
    fetchMock
      .mockResolvedValueOnce(Response.json(auth))
      .mockResolvedValueOnce(Response.json({ metricRows: [valid, other] }));
    expect(await storeAdoption(config)).toBeUndefined();
  }
});

test("no partial results survive a timeout, malformed response, pagination loop or truncation", async () => {
  for (const ending of [
    new Response("", { status: 429 }),
    new Response("bad json"),
    Response.json({ metricRows: [], nextPageToken: "again" }),
    Response.json({ metricRows: [], nextPageToken: "x".repeat(2049) }),
    Response.json({ metricRows: Array(251).fill(null) }),
  ]) {
    fetchMock
      .mockResolvedValueOnce(Response.json(auth))
      .mockResolvedValueOnce(
        Response.json({
          metricRows: [row(31, "1.2", "3")],
          nextPageToken: "again",
        }),
      )
      .mockResolvedValueOnce(ending);
    expect(await storeAdoption(config)).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    fetchMock.mockClear();
  }
  fetchMock.mockResolvedValueOnce(Response.json(auth));
  for (let i = 0; i < 4; i++)
    fetchMock.mockResolvedValueOnce(
      Response.json({
        metricRows: [row(31, String(i + 1), "5")],
        nextPageToken: String(i),
      }),
    );
  expect(await storeAdoption(config)).toBeUndefined();
  expect(fetchMock).toHaveBeenCalledTimes(5);
  fetchMock
    .mockResolvedValueOnce(Response.json(auth))
    .mockRejectedValueOnce(new DOMException("timeout", "TimeoutError"));
  expect(await storeAdoption(config)).toBeUndefined();
});
