import assert from "node:assert/strict";
import { test } from "vitest";
import { stageStore } from "./stage-store.mjs";

const config = {
  CWS_PUBLISHER_ID: "publisher-1",
  CWS_ITEM_ID: "a".repeat(32),
  CWS_CLIENT_ID: "client",
  CWS_CLIENT_SECRET: "secret",
  CWS_REFRESH_TOKEN: "refresh",
};
const zip = new Uint8Array([80, 75]);
const uploaded = { uploadState: "SUCCEEDED", crxVersion: "1.10.0" };
const pending = { state: "PENDING_REVIEW" };
function scenario(...responses) {
  const requests = [];
  async function fetcher(url, options) {
    requests.push({ url, ...options });
    const next = responses.shift();
    assert.ok(next, "Unexpected request");
    return next instanceof Response ? next : Response.json(next);
  }
  return {
    requests,
    run: (env = config) =>
      stageStore(env, "1.10.0", zip, fetcher, async () => {}),
  };
}
const token = { access_token: "test-token" };
test("uploads the exact package and only requests staged review", async () => {
  const { run, requests } = scenario(
    token,
    {
      publishedItemRevisionStatus: {
        distributionChannels: [{ crxVersion: "1.9.0" }],
      },
    },
    uploaded,
    {},
    pending,
  );
  assert.equal(await run(), "PENDING_REVIEW");
  assert.equal(requests[0].body.get("refresh_token"), "refresh");
  assert.equal(requests[2].body, zip);
  assert.equal(requests[2].headers.Authorization, "Bearer test-token");
  assert.equal(
    requests[2].url,
    `https://chromewebstore.googleapis.com/upload/v2/publishers/publisher-1/items/${config.CWS_ITEM_ID}:upload?uploadType=media`,
  );
  assert.equal(requests.length, 5);
  assert.ok(requests[4].url.endsWith(":publish"));
  assert.deepEqual(JSON.parse(requests[4].body), {
    publishType: "STAGED_PUBLISH",
  });
});
test("waits for asynchronous upload processing", async () => {
  const { run } = scenario(
    token,
    {},
    { uploadState: "IN_PROGRESS" },
    { lastAsyncUploadState: "IN_PROGRESS" },
    { lastAsyncUploadState: "SUCCEEDED" },
    {},
    { state: "STAGED" },
  );
  assert.equal(await run(), "STAGED");
});
test("invalid configuration fails before any request", async () => {
  const { run, requests } = scenario();
  await assert.rejects(
    run({ ...config, CWS_ITEM_ID: "wrong" }),
    /configuration/,
  );
  assert.equal(requests.length, 0);
});
test("never submits a stale, failed, conflicting or mismatched upload", async () => {
  const staged = { submittedItemRevisionStatus: { state: "STAGED" } };
  for (const responses of [
    [staged],
    [{ submittedItemRevisionStatus: pending }],
    [{ lastAsyncUploadState: "IN_PROGRESS" }],
    [
      {
        publishedItemRevisionStatus: {
          distributionChannels: [{ crxVersion: "1.10.0" }],
        },
      },
    ],
    [
      {
        publishedItemRevisionStatus: {
          distributionChannels: [{ crxVersion: "1.10" }],
        },
      },
    ],
    [{}, uploaded, { lastAsyncUploadState: "IN_PROGRESS" }],
    [{}, { uploadState: "SUCCEEDED" }],
    [{}, { uploadState: "FAILED" }],
    [{}, { ...uploaded, crxVersion: "1.0.0" }],
    [{}, uploaded, staged],
    [
      {},
      { uploadState: "IN_PROGRESS" },
      ...Array.from({ length: 30 }, () => ({
        lastAsyncUploadState: "IN_PROGRESS",
      })),
    ],
  ]) {
    const { run, requests } = scenario(token, ...responses);
    await assert.rejects(run(), /progress|pending|newer|Upload failed/);
    assert.ok(!requests.some((r) => r.url.endsWith(":publish")));
  }
});
test("never retries a publish or logs API error bodies", async () => {
  const { run, requests } = scenario(
    token,
    {},
    uploaded,
    {},
    new Response("do not print", { status: 503 }),
  );
  await assert.rejects(
    run(),
    (err) =>
      err.message.includes("503") && !err.message.includes("do not print"),
  );
  assert.equal(requests.length, 5);
});
