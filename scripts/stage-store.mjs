// Chrome Web Store v2. The only publish request here is for staged review.
// https://developer.chrome.com/docs/webstore/api/reference/rest/v2/publishers.items/publish
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { newerVersion } from "../src/update.ts";
import { tagVersion } from "./check-release.mjs";
import { archiveVersion } from "./build-version.mjs";

async function json(fetcher, url, options) {
  const response = await fetcher(url, {
    ...options,
    redirect: "error",
    signal: AbortSignal.timeout(120000),
  });
  // Never print OAuth response bodies, credentials or store metadata.
  if (!response.ok)
    throw new Error(
      `Store request failed (HTTP ${response.status}). Check the developer dashboard before retrying.`,
    );
  return response.json();
}

export async function stageStore(
  env,
  version,
  zip,
  fetcher = fetch,
  sleep = delay,
) {
  const {
    CWS_PUBLISHER_ID: publisher,
    CWS_ITEM_ID: item,
    CWS_CLIENT_ID: client_id,
    CWS_CLIENT_SECRET: client_secret,
    CWS_REFRESH_TOKEN: refresh_token,
  } = env;
  if (
    !publisher ||
    !/^[a-zA-Z0-9_-]+$/.test(publisher) ||
    !item ||
    !/^[a-p]{32}$/.test(item) ||
    !client_id ||
    !client_secret ||
    !refresh_token
  )
    throw new Error("Missing or invalid Chrome Web Store configuration.");
  const token = await json(fetcher, "https://oauth2.googleapis.com/token", {
    method: "POST",
    body: new URLSearchParams({
      client_id,
      client_secret,
      refresh_token,
      grant_type: "refresh_token",
    }),
  });
  if (!token.access_token) throw new Error("No access token returned.");
  const headers = { Authorization: `Bearer ${token.access_token}` };
  const base = "https://chromewebstore.googleapis.com";
  const path = `/v2/publishers/${publisher}/items/${item}`;
  const status = () => json(fetcher, `${base}${path}:fetchStatus`, { headers });
  function checkAvailable(current) {
    if (current.lastAsyncUploadState === "IN_PROGRESS")
      throw new Error("An upload is already in progress.");
    const existing = current.submittedItemRevisionStatus;
    if (existing && !["CANCELLED", "REJECTED"].includes(existing.state))
      throw new Error(
        "Another submission is pending or staged. Review it manually.",
      );
    const channels =
      current.publishedItemRevisionStatus?.distributionChannels ?? [];
    for (const channel of channels) {
      if (!newerVersion(version, channel.crxVersion))
        throw new Error("Release must be newer than every published version.");
    }
  }
  checkAvailable(await status());
  const upload = await json(
    fetcher,
    `${base}/upload${path}:upload?uploadType=media`,
    {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/zip" },
      body: zip,
    },
  );
  let state = upload.uploadState;
  for (let i = 0; i < 30 && state === "IN_PROGRESS"; i++) {
    await sleep(5000);
    state = (await status()).lastAsyncUploadState;
  }
  if (
    state !== "SUCCEEDED" ||
    (upload.uploadState === "SUCCEEDED" && !upload.crxVersion) ||
    (upload.crxVersion !== undefined && upload.crxVersion !== version)
  )
    throw new Error(
      "Upload failed, timed out or returned an unexpected version. Check the dashboard.",
    );
  // A second publish call can release an already staged item. Never retry it.
  checkAvailable(await status());
  const result = await json(fetcher, `${base}${path}:publish`, {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ publishType: "STAGED_PUBLISH" }),
  });
  if (!["PENDING_REVIEW", "STAGED"].includes(result.state))
    throw new Error(
      "Unexpected review status. Inspect the developer dashboard.",
    );
  return result.state;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const version = tagVersion(process.env.GITHUB_REF_NAME);
  const file = `release/datafog-${version}.zip`;
  const manifest = JSON.parse(
    execFileSync("unzip", ["-p", file, "manifest.json"], { encoding: "utf8" }),
  );
  if (archiveVersion(manifest, true) !== version)
    throw new Error("Packaged version does not match the tag.");
  const state = await stageStore(process.env, version, readFileSync(file));
  console.log(
    `Chrome Web Store review for ${version}: ${state}. Production publishing remains manual.`,
  );
}
