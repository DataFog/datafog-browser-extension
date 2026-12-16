import assert from "node:assert/strict";
import { test } from "vitest";
import { submitStore } from "./submit-store.mjs";

const env = {
  GITHUB_REF_NAME: "v1.10.0",
  CWS_PUBLISHER_ID: "publisher-1",
  CWS_ITEM_ID: "a".repeat(32),
  CWS_CLIENT_ID: "client",
  CWS_CLIENT_SECRET: "secret",
  CWS_REFRESH_TOKEN: "refresh",
};
const name = `publishers/publisher-1/items/${env.CWS_ITEM_ID}`;
const item = { name, itemId: env.CWS_ITEM_ID };
const token = { access_token: "test-token" };
const zip = Buffer.from("fake ZIP bytes");
const published = (...versions) => ({
  ...item,
  publishedItemRevisionStatus: {
    state: "PUBLISHED",
    distributionChannels: versions.map((crxVersion) => ({ crxVersion })),
  },
});
const ready = published("1.9.0");
const uploaded = { ...item, uploadState: "SUCCEEDED", crxVersion: "1.10.0" };
const uploading = { ...item, uploadState: "IN_PROGRESS" };
const pending = { ...item, state: "PENDING_REVIEW" };

function scenario(...responses) {
  const requests = [];
  const delays = [];
  async function fetcher(url, options) {
    requests.push({ url, ...options });
    const response = responses.shift();
    if (response instanceof Error) throw response;
    return response instanceof Response ? response : Response.json(response);
  }
  return {
    requests,
    delays,
    run: (config = env) =>
      submitStore(config, zip, fetcher, async (ms) => delays.push(ms)),
  };
}

test("uploads the supplied bytes and requests normal review with automatic publication", async () => {
  const { requests, run } = scenario(token, ready, uploaded, ready, pending);
  assert.equal(await run(), "PENDING_REVIEW");
  const base = "https://chromewebstore.googleapis.com";
  assert.deepEqual(
    requests.map(({ method, url }) => [method, url]),
    [
      ["POST", "https://oauth2.googleapis.com/token"],
      ["GET", `${base}/v2/${name}:fetchStatus`],
      ["POST", `${base}/upload/v2/${name}:upload`],
      ["GET", `${base}/v2/${name}:fetchStatus`],
      ["POST", `${base}/v2/${name}:publish`],
    ],
  );
  assert.equal(requests[0].body.get("refresh_token"), "refresh");
  assert.ok(requests.every((r) => r.redirect === "error"));
  assert.equal(requests[2].body, zip);
  assert.equal(requests[2].headers.Authorization, "Bearer test-token");
  assert.equal(requests[2].headers["Content-Type"], "application/zip");
  assert.deepEqual(JSON.parse(requests[4].body), {
    publishType: "DEFAULT_PUBLISH",
    skipReview: false,
    blockOnWarnings: true,
  });
});

test("waits for an asynchronous upload before submitting", async () => {
  const { run, delays } = scenario(
    token,
    ready,
    uploading,
    { ...ready, lastAsyncUploadState: "IN_PROGRESS" },
    { ...ready, lastAsyncUploadState: "SUCCEEDED" },
    ready,
    { ...item, state: "PUBLISHED" },
  );
  assert.equal(await run(), "PUBLISHED");
  assert.deepEqual(delays, [5000, 5000]);
});

test("missing credentials or invalid publisher, item and tag fail offline", async () => {
  for (const override of [
    { CWS_REFRESH_TOKEN: "" },
    { CWS_PUBLISHER_ID: "../another" },
    { CWS_ITEM_ID: "invalid" },
    { GITHUB_REF_NAME: "main" },
  ]) {
    const { run, requests } = scenario();
    await assert.rejects(run({ ...env, ...override }), /configuration|Tag/);
    assert.equal(requests.length, 0);
  }
});

test("rejects stale releases, unknown listings and competing uploads before writing", async () => {
  for (const status of [
    published("1.10.0"),
    published("1.10"),
    published("1.9.0", "1.10.0.1"),
    published("1.11.0"),
    published(),
    published("invalid"),
    { ...ready, itemId: "b".repeat(32) },
    { ...ready, lastAsyncUploadState: "IN_PROGRESS" },
    { ...ready, submittedItemRevisionStatus: { state: "PENDING_REVIEW" } },
    { ...ready, submittedItemRevisionStatus: { state: "STAGED" } },
  ]) {
    const { run, requests } = scenario(token, status);
    await assert.rejects(run(), /published|item|progress|pending/);
    assert.equal(requests.length, 2);
  }
});

test("never publishes on a failed, mismatched or ambiguous upload or concurrent submission", async () => {
  for (const responses of [
    [{ ...item, uploadState: "FAILED" }],
    [{ ...uploaded, crxVersion: "1.9.9" }],
    [{ ...uploaded, crxVersion: undefined }],
    [{ ...uploaded, name: "another listing" }],
    [{ ...uploading, crxVersion: "1.9.0" }],
    [uploading, { ...ready, lastAsyncUploadState: "FAILED" }],
    [
      uploading,
      ...Array.from({ length: 30 }, () => ({
        ...ready,
        lastAsyncUploadState: "IN_PROGRESS",
      })),
    ],
    [uploaded, { ...ready, submittedItemRevisionStatus: { state: "STAGED" } }],
    [uploaded, { ...ready, lastAsyncUploadState: "IN_PROGRESS" }],
    [uploaded, published("1.10.0")],
  ]) {
    const { run, requests } = scenario(token, ready, ...responses);
    await assert.rejects(run(), /upload|version|item|pending|published/i);
    assert.ok(!requests.some((r) => r.url.endsWith(":publish")));
  }
});

test("a blocked publish reports only the warning reasons and descriptions", async () => {
  const response = Response.json(
    {
      error: {
        message: "sensitive",
        details: [
          { metadata: "sensitive" },
          {
            warnings: [
              {
                reason: "LISTING",
                description: "Check the listing.",
                extra: "sensitive",
              },
              { reason: "invalid", description: { data: "sensitive" } },
            ],
          },
          {
            warnings: [
              { reason: "PERMISSIONS", description: "Review\r\npermissions." },
            ],
          },
        ],
      },
    },
    { status: 400 },
  );
  const { run, requests } = scenario(token, ready, uploaded, ready, response);
  await assert.rejects(run(), {
    message:
      "publish failed (HTTP 400).\nWarning: LISTING: Check the listing.\nWarning: PERMISSIONS: Review permissions.",
  });
  assert.equal(requests.length, 5);
});

test("warning details stay private outside publish failures", async () => {
  const response = Response.json(
    {
      error: {
        details: [
          { warnings: [{ reason: "private", description: "sensitive" }] },
        ],
      },
    },
    { status: 401 },
  );
  const { run } = scenario(response);
  await assert.rejects(run(), { message: "OAuth failed (HTTP 401)." });
});

test("an uncertain publish fails once without logging server responses", async () => {
  for (const response of [
    new Response("sensitive", { status: 503 }),
    new Response("sensitive"),
    new Error("sensitive"),
    { ...item, state: "REJECTED" },
  ]) {
    const { run, requests } = scenario(token, ready, uploaded, ready, response);
    await assert.rejects(run(), (err) => !err.message.includes("sensitive"));
    assert.equal(requests.length, 5);
  }
});
