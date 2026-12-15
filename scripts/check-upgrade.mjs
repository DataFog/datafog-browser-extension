// Exercise an actual released vault in an isolated, disposable Chrome profile.
// Keep the unpacked path constant so Chrome retains the extension identity.
import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [baseline, candidate] = process.argv.slice(2);
const published =
  "e9571ad0145d2cb0267a75500c0baeb7c99c2f9fa5157b63cc51ce539580a10b";
const digest = createHash("sha256")
  .update(await readFile(baseline))
  .digest("hex");
assert.equal(digest, published, "Expected the published DataFog v1.3.0 ZIP");
const root = await mkdtemp(join(tmpdir(), "datafog-upgrade-"));
const extension = join(root, "extension");
const manifestPath = join(extension, "manifest.json");
const originals = new Map();
let identity;

async function run(zip, phase, version) {
  await rm(extension, { recursive: true, force: true });
  execFileSync("unzip", ["-q", zip, "-d", extension]);
  const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  // Chrome rolls back by republishing the old code under a higher version.
  if (version) {
    manifest.version = version;
    await writeFile(manifestPath, JSON.stringify(manifest));
  }
  const context = await chromium.launchPersistentContext(
    join(root, "profile"),
    {
      channel: "chrome",
      headless: true,
      ignoreDefaultArgs: ["--disable-extensions"],
      args: [
        "--enable-unsafe-extension-debugging",
        "--remote-debugging-port=0",
      ],
    },
  );
  try {
    const session = await context.browser().newBrowserCDPSession();
    const { id } = await session.send("Extensions.loadUnpacked", {
      path: extension,
    });
    identity ??= id;
    assert.equal(id, identity);
    const matches = (worker) =>
      worker.url().startsWith(`chrome-extension://${id}/`);
    const background =
      context.serviceWorkers().find(matches) ??
      (await context.waitForEvent("serviceworker", { predicate: matches }));
    assert.equal(
      await background.evaluate(() => chrome.runtime.getManifest().version),
      manifest.version,
    );
    // Wait for install initialization to finish before opening Settings.
    await background.evaluate(async () => {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (
          "unreachedTabs" in (await chrome.storage.local.get("unreachedTabs"))
        )
          return;
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      throw new Error("Install did not finish");
    });
    const page = await context.newPage();
    await page.goto(`chrome-extension://${id}/options.html`);
    assert.equal(
      await page.evaluate(() => chrome.runtime.getManifest().version),
      manifest.version,
    );
    await page.locator("#sites input").first().waitFor({ state: "attached" });
    const send = (request) =>
      page.evaluate((message) => chrome.runtime.sendMessage(message), request);
    const settings = await send({ type: "settings-get" });
    assert.ok(
      settings && !settings.error,
      settings?.error ?? "Unable to read preferences",
    );
    if (phase === "baseline") {
      assert.equal(
        (
          await send({
            type: "settings-save",
            settings: { ...settings, blockSends: true },
          })
        ).saved,
        true,
      );
      await page.evaluate(() =>
        chrome.storage.local.set({ onboarded: true, usageConsentV1: false }),
      );
    } else {
      assert.equal(settings.blockSends, true);
      const local = await page.evaluate(() =>
        chrome.storage.local.get(["onboarded", "usageConsentV1"]),
      );
      assert.deepEqual(local, { onboarded: true, usageConsentV1: false });
    }
    if (phase !== "rollback") {
      const source = `${phase}-fixture@example.org`;
      const masked = await send({ type: "pseudonymize", text: source });
      assert.ok(masked.saved, "Original was not committed");
      assert.ok(
        !originals.has(masked.text),
        "A new original reused an old marker",
      );
      originals.set(masked.text, source);
      assert.match(masked.text, /^\[\[EMAIL_[A-Z0-9]+\]\]$/);
    }
    for (const [marker, source] of originals) {
      const restored = await send({ type: "restore", text: marker });
      assert.equal(restored.restored, 1);
      assert.equal(restored.text, source);
    }
    // The next phase must observe its own install handler, not this one.
    await page.evaluate(() => chrome.storage.local.remove("unreachedTabs"));
    console.log(`${phase} ${manifest.version} verified`);
    return manifest.version;
  } finally {
    await context.close();
  }
}

try {
  await run(baseline, "baseline");
  const version = await run(candidate, "upgrade");
  const parts = version.split(".").map(Number);
  parts[2]++;
  await run(baseline, "rollback", parts.join("."));
} finally {
  await rm(root, { recursive: true, force: true });
}
