// Chrome Web Store API v2. Submit an existing listing for normal review.
// https://developer.chrome.com/docs/webstore/using-api
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { tagVersion } from "./check-release.mjs";

// Only expose documented publish warnings, each on one prefixed log line.
async function publishWarnings(response) {
  const { error } = (await response.json().catch(() => null)) ?? {};
  if (!Array.isArray(error?.details)) return "";

  const lines = [];
  for (const detail of error.details) {
    if (!Array.isArray(detail?.warnings)) continue;
    for (const warning of detail.warnings) {
      const { reason, description } = warning ?? {};
      if (typeof reason !== "string" || typeof description !== "string")
        continue;
      const message = `${reason}: ${description}`.replace(/\s+/g, " ");
      lines.push(`\nWarning: ${message}`);
    }
  }
  return lines.join("");
}

// Tokens, raw server responses and request bodies must stay out of Actions logs.
async function request(fetcher, operation, url, options) {
  let response;
  try {
    response = await fetcher(url, {
      ...options,
      redirect: "error",
      signal: AbortSignal.timeout(120_000),
    });
  } catch {
    throw new Error(`${operation} request failed or timed out.`);
  }
  if (!response.ok) {
    const warnings =
      operation === "publish" ? await publishWarnings(response) : "";
    throw new Error(
      `${operation} failed (HTTP ${response.status}).${warnings}`,
    );
  }
  try {
    return await response.json();
  } catch {
    throw new Error(`Invalid ${operation} response.`);
  }
}

// Chrome compares up to four numeric components, padding missing ones with 0.
function newerThan(version, published) {
  if (typeof published !== "string" || !/^\d+(\.\d+){0,3}$/.test(published))
    return false;
  const next = version.split(".").map(Number);
  const current = published.split(".").map(Number);
  for (let i = 0; i < 4; i++) {
    const difference = (next[i] ?? 0) - (current[i] ?? 0);
    if (difference !== 0) return difference > 0;
  }
  return false;
}

function checkAvailable(status, version) {
  if (status.lastAsyncUploadState === "IN_PROGRESS")
    throw new Error("An upload is already in progress.");
  // A publish request against a staged item can immediately release it.
  const submission = status.submittedItemRevisionStatus;
  if (submission && !["CANCELLED", "REJECTED"].includes(submission.state))
    throw new Error("Another submission is pending or staged.");
  const channels = status.publishedItemRevisionStatus?.distributionChannels;
  if (!Array.isArray(channels) || !channels.length)
    throw new Error("Cannot confirm the currently published version.");
  if (!channels.every((channel) => newerThan(version, channel.crxVersion)))
    throw new Error("The tag must be newer than every published version.");
}

export async function submitStore(env, zip, fetcher = fetch, sleep = delay) {
  const {
    GITHUB_REF_NAME,
    CWS_PUBLISHER_ID: publisher,
    CWS_ITEM_ID: item,
    CWS_CLIENT_ID: client_id,
    CWS_CLIENT_SECRET: client_secret,
    CWS_REFRESH_TOKEN: refresh_token,
  } = env;
  const version = tagVersion(GITHUB_REF_NAME);
  if (
    !/^[a-zA-Z0-9_-]+$/.test(publisher ?? "") ||
    !/^[a-p]{32}$/.test(item ?? "") ||
    !client_id ||
    !client_secret ||
    !refresh_token
  )
    throw new Error(
      "Missing or invalid Chrome Web Store configuration. See RELEASING.md.",
    );

  const token = await request(
    fetcher,
    "OAuth",
    "https://oauth2.googleapis.com/token",
    {
      method: "POST",
      body: new URLSearchParams({
        client_id,
        client_secret,
        refresh_token,
        grant_type: "refresh_token",
      }),
    },
  );
  if (!token?.access_token) throw new Error("No OAuth access token returned.");

  const name = `publishers/${publisher}/items/${item}`;
  async function store(operation, body, contentType) {
    const prefix = operation === "upload" ? "/upload" : "";
    const url = `https://chromewebstore.googleapis.com${prefix}/v2/${name}:${operation}`;
    const headers = { Authorization: `Bearer ${token.access_token}` };
    if (contentType) headers["Content-Type"] = contentType;
    const result = await request(fetcher, operation, url, {
      method: body ? "POST" : "GET",
      headers,
      body,
    });
    if (result?.itemId !== item || result.name !== name)
      throw new Error(`Unexpected Store item in ${operation} response.`);
    return result;
  }

  const current = await store("fetchStatus");
  checkAvailable(current, version);

  const upload = await store("upload", zip, "application/zip");
  if (upload.crxVersion !== undefined && upload.crxVersion !== version)
    throw new Error("Uploaded version does not match the tag.");
  if (upload.uploadState === "IN_PROGRESS") {
    // Asynchronous uploads omit crxVersion. The ZIP was checked before upload.
    let state = upload.uploadState;
    for (let i = 0; i < 30 && state === "IN_PROGRESS"; i++) {
      await sleep(5000);
      state = (await store("fetchStatus")).lastAsyncUploadState;
    }
    if (state !== "SUCCEEDED")
      throw new Error("Store upload failed or timed out.");
  } else if (upload.uploadState !== "SUCCEEDED" || !upload.crxVersion) {
    throw new Error("Store upload did not succeed.");
  }

  // Recheck after uploading. Never retry publish on an ambiguous response.
  checkAvailable(await store("fetchStatus"), version);
  const result = await store(
    "publish",
    JSON.stringify({
      publishType: "DEFAULT_PUBLISH",
      skipReview: false,
      blockOnWarnings: true,
    }),
    "application/json",
  );
  if (!["PENDING_REVIEW", "PUBLISHED"].includes(result.state))
    throw new Error("Unexpected submission status.");
  return result.state;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  try {
    const version = tagVersion(process.env.GITHUB_REF_NAME);
    const zip = readFileSync(`release/datafog-${version}.zip`);
    const state = await submitStore(process.env, zip);
    console.log(`Chrome Web Store submission for ${version}: ${state}.`);
  } catch (error) {
    console.error(error.message);
    console.error("Check the Store dashboard before retrying the submission.");
    process.exitCode = 1;
  }
}
