import { CONSENT_KEY } from "../src/usage-events";
import type { VaultStatus } from "../src/messages";
import { redactAll } from "./fixtures";
import type { Page, TestInfo } from "@playwright/test";

import { test, expect, SAMPLE } from "./fixtures";

const EMAIL = "jane@example.com";

/** CDP virtual time includes the extension's isolated content-script world. */
async function advanceRendererTime(page: Page, milliseconds: number) {
  const session = await page.context().newCDPSession(page);
  try {
    await session.send("Emulation.setVirtualTimePolicy", { policy: "pause" });
    const expired = new Promise<void>((resolve) => {
      session.once("Emulation.virtualTimeBudgetExpired", () => resolve());
    });
    await session.send("Emulation.setVirtualTimePolicy", {
      policy: "advance",
      budget: milliseconds,
    });
    await expired;
  } finally {
    await session.detach();
  }
}

test("reinjects the extension after navigating to another matched document", async ({
  extension,
}) => {
  const page = await extension.newChat();
  const badge = extension.badge(page);
  await page.locator("#prompt-textarea").fill(SAMPLE);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("2");
  await page.goto("https://chatgpt.com/c/integration-navigation");
  await page.locator("#prompt-textarea").fill(SAMPLE);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("2");
  await badge.click(".dot");
  expect((await badge.state("ul")).text).toContain("Email address");
});

test("reattaches to a replacement contenteditable editor", async ({
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill("An earlier message");
  await chat.evaluate(() => {
    const editor = document.querySelector("#prompt-textarea")!;
    const replacement = editor.cloneNode(false);
    if (!(replacement instanceof HTMLElement))
      throw new Error("No cloned editor");
    replacement.id = "editing-earlier-message";
    editor.replaceWith(replacement);
  });
  await chat.locator("#editing-earlier-message").fill(SAMPLE);
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("found");
  await badge.click(".dot");
  await redactAll(badge);
  await expect(chat.locator("#editing-earlier-message")).toContainText(
    "[EMAIL]",
  );
});

test("checks the textarea composer fallback", async ({ extension }) => {
  const page = await extension.newChat({ composer: "textarea" });
  const badge = extension.badge(page);
  await page.locator("textarea").evaluate((editor) => {
    const replacement = editor.cloneNode(true);
    if (!(replacement instanceof HTMLTextAreaElement))
      throw new Error("No cloned textarea");
    replacement.removeAttribute("id");
    editor.replaceWith(replacement);
  });
  await page.locator("textarea").fill(EMAIL);
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("found");
  await badge.click(".dot");
  await redactAll(badge);
  await expect(page.locator("textarea")).toHaveValue("[EMAIL]");
});

test("reports an unprotected page when no supported composer exists", async ({
  extension,
}) => {
  const page = await extension.newChat({ composer: "none" });
  await advanceRendererTime(page, 10_000);
  await expect
    .poll(() =>
      extension.worker.evaluate(async () => {
        const tabs = await chrome.tabs.query({ active: true });
        return Promise.all(
          tabs.map(async (tab) => ({
            text: await chrome.action.getBadgeText({ tabId: tab.id }),
            title: await chrome.action.getTitle({ tabId: tab.id }),
          })),
        );
      }),
    )
    .toContainEqual({
      text: "!",
      title:
        "datafog can't find the chat box, so this page isn't being checked. Try reloading it.",
    });
});

test("badge and side panel stay usable in each theme, a narrow window and 150% browser zoom", async ({
  extension,
}) => {
  for (const colorScheme of ["light", "dark"] as const)
    await test.step(colorScheme, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      await chat.emulateMedia({ colorScheme });
      await chat.setViewportSize({ width: 500, height: 800 });
      await chat.bringToFront();
      const zoom = await extension.worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({
          active: true,
          lastFocusedWindow: true,
        });
        if (tab?.id === undefined) throw new Error("No active ChatGPT tab");
        await chrome.tabs.setZoom(tab.id, 1.5);
        return chrome.tabs.getZoom(tab.id);
      });
      expect(zoom).toBe(1.5);
      await chat.locator("#prompt-textarea").fill(EMAIL);
      await expect
        .poll(async () => (await badge.state(".dot")).title)
        .toContain("found");
      await badge.click(".dot");
      const panel = await badge.state(".panel");
      const viewport = await chat.evaluate(() => ({
        width: innerWidth,
        height: innerHeight,
      }));
      expect(panel.visible).toBe(true);
      expect(panel.rect.x).toBeGreaterThanOrEqual(0);
      expect(panel.rect.y).toBeGreaterThanOrEqual(0);
      expect(panel.rect.x + panel.rect.width).toBeLessThanOrEqual(
        viewport.width,
      );
      expect(panel.rect.y + panel.rect.height).toBeLessThanOrEqual(
        viewport.height,
      );
      await redactAll(badge);
      await expect(chat.locator("#prompt-textarea")).toHaveText("[EMAIL]");
      const sidePanel = await extension.panel();
      await sidePanel.emulateMedia({ colorScheme });
      await expect(sidePanel.locator("#pdf-drop")).toBeVisible();
      await expect(
        sidePanel.locator("header.top .brand, header.top .logo"),
      ).toHaveCount(0);
      await expect(sidePanel.locator("header.top,#vault-chip")).toHaveCount(0);
      await expect(sidePanel.locator(".tabs [data-view]")).toHaveText([
        "Mask",
        "Vault",
      ]);
      await expect(sidePanel.locator(".tabs #settings")).toBeVisible();
      await expect(sidePanel.locator("body")).toHaveCSS(
        "background-color",
        colorScheme === "dark" ? "rgb(26, 34, 38)" : "rgb(255, 255, 255)",
      );
    });
});

test("settings page follows the light and dark themes", async ({
  extension,
}) => {
  const options = await extension.options();
  for (const colorScheme of ["light", "dark"] as const)
    await test.step(colorScheme, async () => {
      await options.emulateMedia({ colorScheme });
      const dark = colorScheme === "dark";
      await expect(options.locator("body")).toHaveCSS(
        "background-color",
        dark ? "rgb(26, 34, 38)" : "rgb(255, 255, 255)",
      );
      await expect(options.locator("body")).toHaveCSS(
        "color",
        dark ? "rgb(238, 240, 239)" : "rgb(14, 19, 22)",
      );
    });
});

test("a theme chosen in settings overrides the browser on every surface", async ({
  extension,
  chat,
  badge,
}) => {
  const options = await extension.options();
  await options.emulateMedia({ colorScheme: "light" });
  await options.locator('label:has(input[value="dark"])').click();
  await expect(options.locator("body")).toHaveCSS(
    "background-color",
    "rgb(26, 34, 38)",
  );
  const panel = await extension.panel();
  await panel.emulateMedia({ colorScheme: "light" });
  await expect(panel.locator("body")).toHaveCSS(
    "background-color",
    "rgb(26, 34, 38)",
  );
  await chat.emulateMedia({ colorScheme: "light" });
  await chat.locator("#prompt-textarea").fill("jane@example.com");
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await expect
    .poll(async () => (await badge.state(".panel")).visible)
    .toBe(true);
  expect(
    await chat.evaluate(() =>
      document.querySelector("datafog-badge")!.getAttribute("data-theme"),
    ),
  ).toBe("dark");
  await options.locator('label:has(input[value="system"])').click();
  await expect(panel.locator("body")).toHaveCSS(
    "background-color",
    "rgb(255, 255, 255)",
  );
});

test("settings show only category headings and all entity choices, preserving saved selections", async ({
  extension,
}, testInfo) => {
  const options = await extension.options();
  const types = options.locator("#types");
  await expect(
    options.getByRole("heading", { name: "Detection types", exact: true }),
  ).toBeVisible();
  await expect(types.locator("legend")).toHaveText([
    "Contact details",
    "Financial",
    "Identity",
    "Credentials",
    "Other identifiers",
  ]);
  await expect(types.locator('input[type="checkbox"]')).toHaveCount(19);
  const choices = await types
    .locator("input")
    .evaluateAll((inputs) =>
      inputs
        .flatMap((input) =>
          input instanceof HTMLInputElement ? [input.value] : [],
        )
        .toSorted(),
    );
  expect(choices).toEqual(
    [
      "ACCOUNT_NUMBER",
      "ADDRESS",
      "API_KEY",
      "BEARER_TOKEN",
      "CREDENTIAL_URI",
      "CREDIT_CARD",
      "DATE",
      "EMAIL",
      "IP_ADDRESS",
      "JWT",
      "NPI",
      "PERSON",
      "PHONE",
      "PRIVATE_KEY",
      "SSN",
      "STREET_ADDRESS",
      "US_ROUTING_NUMBER",
      "UUID",
      "ZIP_CODE",
    ].toSorted(),
  );
  await expect(options.locator('.info, [role="tooltip"]')).toHaveCount(0);
  await expect(types.locator("p")).toHaveCount(0);
  await expect(types).not.toContainText("?");
  await expect(types).not.toContainText(
    /Pattern matched|Best with a label|Best guess|May over-flag|Off by default/,
  );
  await expect(options.locator("#status")).toHaveText("");
  await expect(options.locator("#rules .muted")).toHaveText(
    "Applied in the chat box and in file review",
  );
  const checked = () =>
    types
      .locator("input:checked")
      .evaluateAll((inputs) =>
        inputs
          .flatMap((input) =>
            input instanceof HTMLInputElement ? [input.value] : [],
          )
          .toSorted(),
      );
  const initial = await checked();
  expect(initial).toHaveLength(15);
  expect(initial).toContain("PHONE");
  await options
    .getByRole("checkbox", { name: "Phone number", exact: true })
    .uncheck();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.getByRole("checkbox", { name: "Date", exact: true }).check();
  await expect
    .poll(() =>
      options.evaluate(async () => {
        const settings = await chrome.runtime.sendMessage({
          type: "settings-get",
        });
        return (
          settings.entities.includes("DATE") &&
          !settings.entities.includes("PHONE")
        );
      }),
    )
    .toBe(true);
  await expect
    .poll(checked)
    .toEqual(
      [...initial.filter((type) => type !== "PHONE"), "DATE"].toSorted((a, b) =>
        a.localeCompare(b),
      ),
    );
  await options.reload();
  await expect
    .poll(checked)
    .toEqual(
      [...initial.filter((type) => type !== "PHONE"), "DATE"].toSorted((a, b) =>
        a.localeCompare(b),
      ),
    );
  await options.screenshot({
    path: testInfo.outputPath("settings-categories-desktop.png"),
    fullPage: true,
  });
  await options.setViewportSize({ width: 390, height: 844 });
  expect(
    await options.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await options.screenshot({
    path: testInfo.outputPath("settings-categories-mobile.png"),
    fullPage: true,
  });
});

test("settings restore defaults after confirming", async ({ extension }) => {
  const options = await extension.options();
  await options.locator("#site-claude").uncheck();
  await options.locator('input[value="PHONE"]').uncheck();
  await expect(options.locator("#status")).toHaveText("Saved");

  options.once("dialog", (dialog) => void dialog.accept());
  await options.locator("#restore").click();
  await expect(options.locator("#site-claude")).toBeChecked();
  await options.reload();
  await expect(options.locator("#site-claude")).toBeChecked();
  await expect(options.locator('input[value="PHONE"]')).toBeChecked();
});

test("pastes several thousand words and records typing and scan timings", async ({
  chat,
  badge,
  extension,
}, testInfo) => {
  // A cold model scans thousands of words twice; this is a completion check,
  // while observed timings below remain evidence rather than a five-second SLA.
  test.slow();
  const text = `${"ordinary prompt words ".repeat(1500)} ${SAMPLE}`;
  const editor = chat.locator("#prompt-textarea");
  await extension.context.grantPermissions([
    "clipboard-read",
    "clipboard-write",
  ]);
  await chat.evaluate(
    (clipboardText) => navigator.clipboard.writeText(clipboardText),
    text,
  );
  await editor.click();
  const started = performance.now();
  await editor.press("ControlOrMeta+V");
  await expect(editor).toHaveText(text);
  const inserted = performance.now();
  await expect
    .poll(() => badge.state(".dot"), { timeout: 30_000 })
    .toMatchObject({ text: "2" });
  const scanned = performance.now();
  await editor.press("End");
  const typed = performance.now();
  await editor.pressSequentially(" followup@example.com");
  const finished = performance.now();
  await expect(editor).toContainText("followup@example.com");
  await expect
    .poll(() => badge.state(".dot"), { timeout: 30_000 })
    .toMatchObject({ text: "3" });
  const rescanned = performance.now();
  const timings = {
    words: text.trim().split(/\s+/).length,
    insertMs: inserted - started,
    scanObservedMs: scanned - inserted,
    keyboardInteractionMs: finished - typed,
    keyboardScanObservedMs: rescanned - finished,
    note: "Observed timings; no unapproved performance SLA is enforced.",
  };
  // Keep this evidence even when the CI artifact store is unavailable.
  console.log("Long-prompt timings:", JSON.stringify(timings));
  await testInfo.attach("long-prompt-timings", {
    contentType: "application/json",
    body: JSON.stringify(timings),
  });
});

test.describe("updates", () => {
  test.use({ ownBuild: true });

  test("an unpacked developer build reopens the welcome page after an update", async ({
    extension,
  }) => {
    const url = `chrome-extension://${extension.id}/welcome.html`;
    const welcomes = () =>
      extension.context.pages().filter((page) => page.url() === url).length;
    // The fixture closes the welcome page the install opened
    expect(welcomes()).toBe(0);
    await extension.loadNewerBuild();
    await expect.poll(welcomes).toBe(1);
  });

  test("keeps checking an open ChatGPT tab after an update, without a reload", async ({
    chat,
    badge,
    extension,
  }) => {
    await chat.locator("#prompt-textarea").fill(EMAIL);
    await expect
      .poll(async () => (await badge.state(".dot")).title)
      .toContain("found");
    const versions = await extension.loadNewerBuild();
    expect(versions.after).not.toBe(versions.before);
    // The update reaches the open tab: the old copy steps aside for a new one
    await expect(chat.locator("datafog-badge")).toHaveCount(1);
    await chat.locator("#prompt-textarea").fill("after-update@example.com");
    await expect
      .poll(async () => (await badge.state(".dot")).title)
      .toBe("1 found · click to review");
  });
});

test("a chat tab open before install is checked without a reload", async ({
  extension,
}) => {
  // Simulate an install over an already-open tab: remove the copy the page
  // got on load by injecting again from the service worker
  const chat = await extension.newChat();
  await extension.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://chatgpt.com/*" });
    await chrome.scripting.executeScript({
      target: { tabId: tab.id! },
      files: ["content.js"],
    });
  });
  // A second live copy stands down: still one circle
  await expect(chat.locator("datafog-badge")).toHaveCount(1);
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect
    .poll(async () => (await extension.badge(chat).state(".dot")).title)
    .toBe("1 found · click to review");
});

/** The welcome page must fit on narrow screens even with a review open. */
async function checkWelcomeLayout(
  page: Page,
  testInfo: TestInfo,
  screen: string,
) {
  await page.screenshot({
    path: testInfo.outputPath(`welcome-${screen}-desktop.png`),
    fullPage: true,
  });
  for (const width of [320, 361, 375, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth,
      ),
      `${screen} must fit a ${width}px viewport`,
    ).toBe(true);
  }
  await page.screenshot({
    path: testInfo.outputPath(`welcome-${screen}-mobile.png`),
    fullPage: true,
  });
  await page.setViewportSize({ width: 1280, height: 900 });
}

async function checkWelcomeClip(page: Page, step: "intro" | "pdf") {
  const name = step === "intro" ? "replace" : "upload";
  const video = page.locator(`#demo-${name}-video`);
  const playback = page.locator(`#${step}-playback`);
  await expect(video).toBeVisible();
  await expect(playback).toHaveAttribute("aria-controls", `demo-${name}-video`);
  await expect(video).toHaveJSProperty("paused", false);
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.readyState),
    )
    .toBeGreaterThanOrEqual(2);
  const media = await video.evaluate((element: HTMLVideoElement) => ({
    source: element.currentSrc,
    poster: element.poster,
    duration: element.duration,
    muted: element.muted,
    loop: element.loop,
  }));
  expect(media.source).toBe(
    new URL(`assets/onboarding/${name}.webm`, page.url()).href,
  );
  expect(media.poster).toBe(
    new URL(`assets/onboarding/${name}.png`, page.url()).href,
  );
  expect(media.duration).toBeCloseTo(step === "intro" ? 12 : 11, 1);
  expect(media.muted).toBe(true);
  expect(media.loop).toBe(true);
  await video.evaluate((element: HTMLVideoElement) => {
    element.currentTime = element.duration - 0.1;
  });
  await expect
    .poll(() =>
      video.evaluate((element: HTMLVideoElement) => element.currentTime),
    )
    .toBeLessThan(1);
  await playback.click();
  await expect(video).toHaveJSProperty("paused", true);
  await playback.click();
  await expect(video).toHaveJSProperty("paused", false);
}

test("welcome walks a new install through an unsent review, PDF and setup", async ({
  extension,
}, testInfo) => {
  const welcome = await extension.welcome();
  await welcome.emulateMedia({ reducedMotion: "no-preference" });
  await welcome.reload();
  const position = welcome.locator("#step-label");
  for (const step of ["intro", "practice"]) {
    await expect(welcome.locator(`#${step}-skip`)).toHaveText("Skip");
    await expect(welcome.locator(`#${step}-next`)).toHaveText("Next");
  }
  await expect(welcome.locator("#practice-title")).toHaveText(
    "Redact in place",
  );
  await expect(welcome.locator("#pdf-title")).toHaveText(
    "Upload PDFs securely",
  );
  await expect(welcome.locator("#pdf-caption")).toHaveCount(0);
  await expect(position).toHaveText("Step 1 of 4");
  await checkWelcomeClip(welcome, "intro");
  await checkWelcomeLayout(welcome, testInfo, "intro");

  await welcome.locator("#intro-next").click();
  await expect(position).toHaveText("Step 2 of 4");
  await expect(welcome.locator("#demo-replace-video")).toHaveJSProperty(
    "paused",
    true,
  );
  const practice = welcome.locator('[data-step="practice"]');
  const draft = practice.locator(".practice-draft");
  await expect(practice).toBeVisible();
  await welcome.keyboard.press("Control+Shift+Space");
  await expect(practice.locator("[data-act=apply]")).toBeVisible();
  await checkWelcomeLayout(welcome, testInfo, "practice");
  await welcome.keyboard.press("Shift+Tab");
  await expect(draft.locator("[aria-current=true]")).toHaveText("415-555-0123");
  await welcome.keyboard.press("Tab");
  await expect(draft.locator("[aria-current=true]")).toHaveText("Sarah Chen");
  await welcome.keyboard.press("m");
  await welcome.keyboard.press("r");
  await welcome.keyboard.press("Space");
  await welcome.keyboard.press("Enter");
  await expect(practice.locator("[data-act=undo]")).toBeVisible();
  await expect(draft).toContainText("[[PERSON_");
  await expect(draft).toContainText("[EMAIL]");
  await expect(draft).toContainText("415-555-0123");
  await expect(position).toHaveText("Step 2 of 4");

  await welcome.locator("#practice-next").click();
  await expect(position).toHaveText("Step 3 of 4");
  await checkWelcomeClip(welcome, "pdf");
  await checkWelcomeLayout(welcome, testInfo, "pdf");
  await expect(welcome.locator("#done-destinations")).toBeHidden();
  await welcome.locator("#pdf-next").click();
  await expect(welcome.locator("#demo-upload-video")).toHaveJSProperty(
    "paused",
    true,
  );
  await expect(position).toHaveText("Step 4 of 4");
  await expect(welcome.locator('[data-step="entities"]')).toBeVisible();
  await expect(
    welcome.getByRole("heading", { name: /Pin datafog/i }),
  ).toBeVisible();
  await expect(welcome.locator("#entities-summary")).toContainText(
    "Recommended",
  );
  await expect(welcome.locator("#entity-types")).toBeHidden();
  await checkWelcomeLayout(welcome, testInfo, "setup");
  await welcome.locator("#entities-customize").click();
  await expect(
    welcome.getByRole("checkbox", { name: "Phone number", exact: true }),
  ).toBeChecked();
  await checkWelcomeLayout(welcome, testInfo, "entities");
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  await expect(welcome.locator("#done-selection")).toHaveText(
    "Choose a chat to start protecting your messages.",
  );
  const destinations = welcome.locator("#done-destinations");
  await expect(destinations.getByRole("link")).toHaveCount(5);
  for (const [name, url] of [
    ["ChatGPT", "https://chatgpt.com/"],
    ["Claude", "https://claude.ai/"],
    ["Gemini", "https://gemini.google.com/"],
    ["Grok", "https://grok.com/"],
    ["DeepSeek", "https://chat.deepseek.com/"],
  ]) {
    const link = destinations.getByRole("link", { name, exact: true });
    await expect(link).toBeVisible();
    await expect(link.getByText(name, { exact: true })).toBeVisible();
    const logo = link.locator("img");
    await expect(logo).toHaveAttribute("alt", "");
    await expect(logo).toHaveAttribute(
      "src",
      `icons/chats/${name.toLowerCase()}.svg`,
    );
    await expect
      .poll(() =>
        logo.evaluate((image: HTMLImageElement) => image.naturalWidth),
      )
      .toBeGreaterThan(0);
    await expect(link).toHaveAttribute("href", url);
    await expect(link).toHaveAttribute("target", "_blank");
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");
  }
  const logoLinks = destinations.getByRole("link");
  for (const viewportWidth of [320, 1280]) {
    await welcome.setViewportSize({ width: viewportWidth, height: 900 });
    const sizes = await logoLinks.evaluateAll((links) =>
      links.map((link) => {
        const { top, width, height } = link.getBoundingClientRect();
        const logo = link.querySelector("img")!.getBoundingClientRect();
        const label = link.querySelector("span")!.getBoundingClientRect();
        return {
          top,
          width,
          height,
          below: label.top >= logo.bottom,
          fits: link.scrollWidth <= link.clientWidth,
        };
      }),
    );
    expect(sizes).toHaveLength(5);
    expect(new Set(sizes.map(({ top }) => top)).size).toBe(
      viewportWidth === 320 ? 2 : 1,
    );
    for (const size of sizes) {
      expect(size.below && size.fits).toBe(true);
      expect(Math.abs(size.width - sizes[0].width)).toBeLessThanOrEqual(1);
      expect(Math.abs(size.height - sizes[0].height)).toBeLessThanOrEqual(1);
    }
  }
  await checkWelcomeLayout(welcome, testInfo, "destinations");
  expect(
    await extension.worker.evaluate(
      async () => (await chrome.storage.local.get("onboarded")).onboarded,
    ),
  ).toBeUndefined();
  await welcome.locator("#done-close").click();
  await expect
    .poll(() =>
      extension.worker.evaluate(
        async () => (await chrome.storage.local.get("onboarded")).onboarded,
      ),
    )
    .toBe(true);
  expect(
    await extension.worker.evaluate(
      (key) => chrome.storage.local.get([key, "usageCountsV1"]),
      CONSENT_KEY,
    ),
  ).toEqual({});
});

test("welcome keeps a reload warning when skipping to setup and leaves the open draft untouched on Skip", async ({
  extension,
  chat,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("Unsent draft");
  await extension.worker.evaluate(async () => {
    const [tab] = await chrome.tabs.query({ url: "https://chatgpt.com/*" });
    await chrome.storage.local.set({ unreachedTabs: [tab.id] });
  });
  const welcome = await extension.welcome();
  await welcome.locator("#intro-skip").click();
  const reload = welcome.locator('[data-step="reload"]');
  await expect(reload).toBeVisible();
  await expect(reload).toContainText("chatgpt.com");
  await expect(reload).toContainText(/unsent/i);
  await reload.getByRole("button", { name: "Skip" }).click();
  await expect(welcome.locator('[data-step="entities"]')).toBeVisible();
  await expect(editor).toHaveText("Unsent draft");
});

test("welcome replay from Settings practices locally without changing settings, onboarding or usage", async ({
  extension,
}) => {
  const settings = await extension.options();
  expect(
    await settings.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "usage-consent",
        source: "settings",
        enabled: true,
      }),
    ),
  ).toBe(true);
  const state = () =>
    settings.evaluate(async (consent) => {
      const status: VaultStatus = await chrome.runtime.sendMessage({
        type: "vault-status",
        autoUnlock: true,
      });
      return {
        originals: status.originals,
        preferences: await chrome.runtime.sendMessage({ type: "settings-get" }),
        storage: await chrome.storage.local.get([
          consent,
          "onboarded",
          "usageCountsV1",
        ]),
      };
    }, CONSENT_KEY);
  const before = await state();
  const opened = settings.waitForEvent("popup");
  await settings.locator("#replay-guide").click();
  const replay = await opened;
  await expect(replay.locator("#step-label")).toHaveText("Step 1 of 3");
  await replay.locator("#intro-next").click();
  const practice = replay.locator('[data-step="practice"]');
  const start = practice.locator("[data-act=start]");
  await start.click();
  await practice.locator("[data-choice=redact]").click();
  await replay.keyboard.press("Escape");
  await expect(start).toBeVisible();
  await start.click();
  await practice.locator("[data-act=apply]").click();
  await practice.locator("[data-act=undo]").click();
  await expect(practice).toContainText("sarah@example.com");
  await start.click();
  await practice.locator("[data-act=apply]").click();
  await replay.locator("#practice-next").click();
  await expect(replay.locator("#step-label")).toHaveText("Step 3 of 3");
  const closed = replay.waitForEvent("close");
  await replay.locator("#pdf-next").click();
  await closed;
  expect(await state()).toEqual(before);
});

test("welcome skips the PDF and Back returns to the unsent review", async ({
  extension,
}) => {
  const page = await extension.welcome();
  await page.locator("#intro-next").click();
  await page.keyboard.press("Control+Shift+Space");
  await page.keyboard.press("r");
  await page.locator("#practice-skip").click();
  await expect(page.locator("#entities-save")).toBeEnabled();
  await page.locator("#entities-back").click();
  await expect(page.locator(".practice-draft")).toContainText("[PERSON]");
  await page.keyboard.press("Enter");
  await expect(page.locator("[data-act=undo]")).toBeVisible();
  await expect(
    page.locator('[data-step="restore"], [data-act=copy]'),
  ).toHaveCount(0);
});

test("welcome asks separately for usage counts, saves on Continue and finishes once", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  const usageState = () =>
    extension.worker.evaluate(async (key) => {
      const state = await chrome.storage.local.get<{
        [key: string]: unknown;
        usageCountsV1?: { pending: { onboarding_completed?: number } };
      }>([key, "usageCountsV1"]);
      return {
        enabled: state[key],
        completed: state.usageCountsV1?.pending?.onboarding_completed,
      };
    }, CONSENT_KEY);
  await welcome.evaluate(() => {
    // Exercise destination clicks without opening an external provider.
    document
      .getElementById("done-destinations")!
      .addEventListener("click", (event) => event.preventDefault());
  });
  await welcome.locator("#intro-skip").click();
  const usage = welcome.getByRole("checkbox", {
    name: "Share anonymous usage statistics (optional)",
  });
  await expect(usage).toBeEnabled();
  await expect(usage).not.toBeChecked();
  await expect(usage).toHaveAccessibleDescription(
    "We use these statistics only to improve datafog. Counts are grouped by day, never by user. Turn this off anytime in Settings.",
  );
  await welcome.locator("#entities-customize").click();
  await welcome.locator("#entities-all").click();
  await expect(usage).not.toBeChecked();
  await usage.focus();
  await welcome.keyboard.press("Space");
  await welcome.locator("#entities-none").click();
  await welcome.locator("#entities-back").click();
  await welcome.locator("#intro-skip").click();
  await expect(usage).toBeChecked();
  expect(await usageState()).toEqual({
    enabled: undefined,
    completed: undefined,
  });
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  expect(await usageState()).toEqual({ enabled: true, completed: undefined });
  await welcome.getByRole("link", { name: "ChatGPT" }).click();
  await welcome.getByRole("link", { name: "Claude" }).click();
  await expect.poll(usageState).toEqual({ enabled: true, completed: 1 });
});

test("welcome honors existing usage consent without restoring a revoked preference", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  await welcome.evaluate(
    (key) => chrome.storage.local.set({ [key]: true }),
    CONSENT_KEY,
  );
  await welcome.reload();
  await welcome.locator("#intro-skip").click();
  await expect(welcome.locator("#usage-consent")).toBeChecked();
  // Settings turned off sharing while this tab was open.
  await welcome.evaluate(
    (key) => chrome.storage.local.set({ [key]: false }),
    CONSENT_KEY,
  );
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  await expect(welcome.locator("#done-usage-status")).toBeEmpty();
  expect(
    await welcome.evaluate(
      async (key) => (await chrome.storage.local.get(key))[key],
      CONSENT_KEY,
    ),
  ).toBe(false);
});

test("welcome reports a failed consent save without blocking detection choices", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  await welcome.evaluate(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      value: async (message: { type: string }) => {
        if (message.type === "usage-consent") return false;
        return send(message);
      },
    });
  });
  await welcome.locator("#intro-skip").click();
  await welcome.locator("#entities-customize").click();
  await welcome.locator("#entities-none").click();
  await welcome.locator("#usage-consent").check();
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator("#done-usage-status")).toContainText("Settings");
  await expect(welcome.locator("#done-selection")).toContainText(
    "No built-in types",
  );
  expect(
    await welcome.evaluate(
      async (key) => (await chrome.storage.local.get(key))[key],
      CONSENT_KEY,
    ),
  ).not.toBe(true);
});

test("welcome entity choices support presets, keep drafts, and persist without changing other preferences", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  await welcome.locator("#intro-skip").click();
  await welcome.locator("#entities-customize").click();
  const checks = welcome.locator('#entity-types input[type="checkbox"]');
  const selected = () =>
    checks.evaluateAll((inputs) =>
      inputs
        .filter(
          (input): input is HTMLInputElement =>
            input instanceof HTMLInputElement,
        )
        .filter((input) => input.checked)
        .map((input) => input.value)
        .toSorted(),
    );
  const recommended = [
    "ACCOUNT_NUMBER",
    "ADDRESS",
    "API_KEY",
    "BEARER_TOKEN",
    "CREDENTIAL_URI",
    "CREDIT_CARD",
    "EMAIL",
    "JWT",
    "NPI",
    "PERSON",
    "PHONE",
    "PRIVATE_KEY",
    "SSN",
    "STREET_ADDRESS",
    "US_ROUTING_NUMBER",
  ].toSorted();
  await expect.poll(selected).toEqual(recommended);
  await welcome.locator("#entities-all").click();
  await expect
    .poll(selected)
    .toEqual(
      [...recommended, "DATE", "IP_ADDRESS", "UUID", "ZIP_CODE"].toSorted(
        (a, b) => a.localeCompare(b),
      ),
    );
  await welcome.locator("#entities-none").click();
  await expect.poll(selected).toEqual([]);
  await welcome.locator("#entities-recommended").click();
  await expect.poll(selected).toEqual(recommended);

  const phone = welcome.getByRole("checkbox", {
    name: "Phone number",
    exact: true,
  });
  await phone.focus();
  await welcome.keyboard.press("Space");
  await expect(phone).not.toBeChecked();
  await welcome.locator("#entities-back").click();
  await expect(welcome.locator('[data-step="intro"]')).toBeVisible();
  await welcome.locator("#intro-skip").click();
  await expect(phone).not.toBeChecked();

  // A change in another surface while onboarding is open must survive its save.
  const options = await extension.options();
  await options.locator("#site-claude").uncheck();
  await expect(options.locator("#status")).toHaveText("Saved");
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  await options.reload();
  await expect(options.locator("#site-claude")).not.toBeChecked();
  await expect(options.locator('input[value="PHONE"]')).not.toBeChecked();
  await expect(options.locator('input[value="EMAIL"]')).toBeChecked();
  await welcome.reload();
  await welcome.locator("#intro-skip").click();
  await expect
    .poll(selected)
    .toEqual(recommended.filter((type) => type !== "PHONE"));
});

test("welcome preserves an explicit None selection after reopening", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  await welcome.locator("#intro-skip").click();
  await welcome.locator("#entities-customize").click();
  await welcome.locator("#entities-none").click();
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  const options = await extension.options();
  await expect(options.locator("#types input:checked")).toHaveCount(0);
  await welcome.reload();
  await welcome.locator("#intro-skip").click();
  await expect(welcome.locator("#entity-types input:checked")).toHaveCount(0);
  await expect(welcome.locator("#entities-summary")).toContainText("None");
});

test("welcome retries unavailable settings and failed saves without completing or losing choices", async ({
  extension,
}) => {
  const welcome = await extension.welcome();
  await welcome.addInitScript(() => {
    const send = chrome.runtime.sendMessage.bind(chrome.runtime);
    let failRead = true;
    let failSave = true;
    Object.defineProperty(chrome.runtime, "sendMessage", {
      value: async (message: { type: string }) => {
        if (message.type === "settings-get" && failRead) {
          failRead = false;
          return { error: "preferences_unavailable" };
        }
        if (message.type === "settings-save" && failSave) {
          failSave = false;
          return { error: "preferences_unavailable" };
        }
        return send(message);
      },
    });
  });
  await welcome.reload();
  await welcome.locator("#intro-skip").click();
  await expect(welcome.locator("#entities-retry")).toBeVisible();
  await expect(welcome.locator("#entities-save")).toBeDisabled();
  await welcome.locator("#entities-retry").click();
  await expect(welcome.locator("#entities-save")).toBeEnabled();
  await welcome.locator("#entities-customize").click();
  await welcome.locator("#entities-none").click();
  await welcome
    .getByRole("checkbox", { name: "Phone number", exact: true })
    .check();
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator("#entities-status")).toContainText("save");
  await expect(welcome.locator('[data-step="entities"]')).toBeVisible();
  await expect(welcome.locator("#done-destinations")).toBeHidden();
  await expect(welcome.locator("#entity-types input:checked")).toHaveCount(1);
  expect(
    await extension.worker.evaluate(
      async () => (await chrome.storage.local.get("onboarded")).onboarded,
    ),
  ).toBeUndefined();
  await welcome.locator("#entities-save").click();
  await expect(welcome.locator('[data-step="done"]')).toBeVisible();
  const options = await extension.options();
  await expect(options.locator("#types input:checked")).toHaveCount(1);
  await expect(options.locator('input[value="PHONE"]')).toBeChecked();
});

test("welcome clips respect reduced motion and still support explicit keyboard playback", async ({
  extension,
}) => {
  await extension.newChat({
    site: "claude",
    path: "/chat/private-conversation",
  });
  const welcome = await extension.welcome();
  await welcome.emulateMedia({ reducedMotion: "reduce" });
  await welcome.reload();
  for (const step of ["intro", "pdf"]) {
    const screen = welcome.locator(`[data-step="${step}"]`);
    const video = screen.locator("video");
    await expect(video).toBeVisible();
    await expect(video).toHaveJSProperty("paused", true);
    await expect(video).toHaveJSProperty("currentTime", 0);
    const playback = screen.locator(`#${step}-playback`);
    await playback.focus();
    await welcome.keyboard.press("Enter");
    await expect
      .poll(() =>
        video.evaluate((element: HTMLVideoElement) => element.currentTime),
      )
      .toBeGreaterThan(0);
    await expect(playback).toHaveAccessibleName(/pause/i);
    await welcome.keyboard.press("Enter");
    await expect(video).toHaveJSProperty("paused", true);
    await expect(playback).toHaveAccessibleName(/play/i);
    if (step === "intro") {
      await welcome.locator("#intro-next").click();
      await welcome.locator("#practice-next").click();
    }
  }
  await welcome.locator("#pdf-next").click();
  await expect(welcome.locator("#done-destinations")).toBeHidden();
  await welcome.locator("#entities-save").click();
  const claude = welcome
    .locator("#done-destinations")
    .getByRole("link", { name: "Claude", exact: true });
  await expect(claude).toHaveAttribute("href", "https://claude.ai/");
  const destinationOpened = welcome.waitForEvent("popup");
  await claude.click();
  const destination = await destinationOpened;
  await expect(destination).toHaveURL("https://claude.ai/");
  await expect
    .poll(() =>
      extension.worker.evaluate(
        async () => (await chrome.storage.local.get("onboarded")).onboarded,
      ),
    )
    .toBe(true);
  await destination.close();
});

test("circle hover explains status, click opens actions, Escape and outside click dismiss", async ({
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await expect(chat.locator("datafog-tab")).toHaveCount(0);
  const { rect } = await badge.state(".dot");
  await chat.mouse.move(rect.x + rect.width / 2, rect.y + rect.height / 2);
  expect((await badge.state(".panel")).visible).toBe(false);
  expect((await badge.state(".tooltip")).visible).toBe(true);
  expect((await badge.state(".tooltip")).text).toContain("found");
  await badge.click(".dot");
  expect((await badge.state(".panel")).visible).toBe(true);
  expect(
    (await badge.state('.preview button[data-mode="redact"]')).visible,
  ).toBe(true);
  expect((await badge.state(".preview .seg button")).matches).toBe(3);
  expect((await badge.state(".bulk")).visible).toBe(false);
  await expect(badge.state(".sidebar")).rejects.toThrow();
  await chat.keyboard.press("Escape");
  expect((await badge.state(".panel")).visible).toBe(false);
  await badge.click(".dot");
  expect((await badge.state(".panel")).visible).toBe(true);
  await chat.locator("#prompt-textarea").click();
  expect((await badge.state(".panel")).visible).toBe(false);
});

test("popup and quick Undo motion respect the reduced motion setting", async ({
  extension,
}) => {
  for (const reducedMotion of ["no-preference", "reduce"] as const)
    await test.step(reducedMotion, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      await chat.emulateMedia({ reducedMotion });
      const editor = chat.locator("#prompt-textarea");
      await editor.fill(EMAIL);
      await expect
        .poll(async () => (await badge.state(".dot")).title)
        .toContain("1 found");
      await badge.click(".dot");
      const popup = await badge.state(".panel");
      expect(popup.animationName).toBe(
        reducedMotion === "reduce" ? "none" : "popup-in",
      );
      expect(popup.animationDuration).toBe(
        reducedMotion === "reduce" ? "0s" : "0.14s",
      );
      const dot = await badge.state(".dot");
      expect(
        dot.transitionDuration
          .split(",")
          .map((value) => value.trim())
          .every(
            (value) => value === (reducedMotion === "reduce" ? "0s" : "0.14s"),
          ),
      ).toBe(true);
      await badge.click(".pseudonymize");
      await expect(editor).toContainText("[[EMAIL_");
      await expect
        .poll(async () => (await badge.state(".paste-toast")).visible)
        .toBe(true);
      const toast = await badge.state(".paste-toast");
      expect(toast.animationName).toBe(
        reducedMotion === "reduce" ? "none" : "toast-in",
      );
      expect(toast.animationDuration).toBe(
        reducedMotion === "reduce" ? "0s" : "0.14s",
      );
      await badge.click(".toast-undo");
      await expect(editor).toHaveText(EMAIL);
      await expect(chat.locator("#sent-count")).toHaveText("0");
    });
});

/** Composite computed RGB/RGBA paint onto the actual opaque popup surface. */
function composite(color: string, surface: number[]): number[] {
  const channels = color.match(/[\d.]+/g)!.map(Number);
  const alpha = channels[3] ?? 1;
  return channels
    .slice(0, 3)
    .map((value, index) => value * alpha + surface[index] * (1 - alpha));
}
function luminance(channels: number[]): number {
  const linear = channels.map((value) => {
    const channel = value / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return linear[0] * 0.2126 + linear[1] * 0.7152 + linear[2] * 0.0722;
}
function contrast(
  foreground: string,
  background: string,
  surface: string,
): number {
  const base = surface
    .match(/[\d.]+/g)!
    .slice(0, 3)
    .map(Number);
  const paintedBackground = composite(background, base);
  const paintedForeground = composite(foreground, paintedBackground);
  const values = [
    luminance(paintedForeground),
    luminance(paintedBackground),
  ].toSorted((a, b) => b - a);
  return (values[0] + 0.05) / (values[1] + 0.05);
}
function middle(rect: { y: number; height: number }): number {
  return rect.y + rect.height / 2;
}
test("popup row alignment, truncation and Apply hover/focus contrast in each theme", async ({
  extension,
}, testInfo) => {
  for (const colorScheme of ["light", "dark"] as const)
    await test.step(colorScheme, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      await chat.emulateMedia({ colorScheme });
      const email =
        "unusually.long.onboarding.value.for.review@northpine.studio";
      await chat.locator("#prompt-textarea").fill(email);
      await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
      await badge.click(".dot");
      // Each read is a separate snapshot, and the popup slides in for 140 ms,
      // so compare rows once it has settled
      const gap = async (selector: string) =>
        Math.abs(
          middle((await badge.state(".original")).rect) -
            middle((await badge.state(selector)).rect),
        );
      await expect.poll(() => gap(".to")).toBeLessThanOrEqual(2);
      await expect.poll(() => gap(".preview .seg")).toBeLessThanOrEqual(12);
      const original = await badge.state(".original");
      expect(original.title).toBe(email);
      expect(original.textOverflow).toBe("ellipsis");
      expect(original.scrollWidth).toBeGreaterThan(original.clientWidth);
      const surface = (await badge.state(".panel")).backgroundColor;
      const replaceMode = await badge.state(
        '.preview button[data-mode="replace"]',
      );
      expect(replaceMode.pressed).toBe("true");
      expect(
        contrast((await badge.state(".seg button")).color, surface, surface),
      ).toBeGreaterThanOrEqual(4.5);
      await badge.click('.preview button[data-mode="redact"]');
      await expect
        .poll(async () => (await badge.state(".pseudonymize")).disabled)
        .toBe(false);
      const redactMode = await badge.state(
        '.preview button[data-mode="redact"]',
      );
      expect(redactMode.pressed).toBe("true");
      expect(
        (await badge.state('.preview button[data-mode="replace"]')).pressed,
      ).toBe("false");
      expect(
        contrast((await badge.state(".seg button")).color, surface, surface),
      ).toBeGreaterThanOrEqual(4.5);
      expect((await badge.state(".preview .type")).text).toBe("Email address");
      const normal = await badge.state(".pseudonymize");
      expect(
        contrast(normal.color, normal.backgroundColor, surface),
      ).toBeGreaterThanOrEqual(4.5);
      await chat.mouse.move(
        normal.rect.x + normal.rect.width / 2,
        normal.rect.y + normal.rect.height / 2,
      );
      await chat.waitForTimeout(180);
      const hover = await badge.state(".pseudonymize");
      expect(
        contrast(hover.color, hover.backgroundColor, surface),
      ).toBeGreaterThanOrEqual(4.5);
      await chat.screenshot({
        path: testInfo.outputPath(`popup-${colorScheme}-hover.png`),
      });
      await chat.mouse.move(0, 0);
      for (
        let index = 0;
        index < 20 && !(await badge.state(".pseudonymize")).focused;
        index++
      )
        await chat.keyboard.press("Tab");
      const focus = await badge.state(".pseudonymize");
      expect(focus.focused).toBe(true);
      expect(
        contrast(focus.color, focus.backgroundColor, surface),
      ).toBeGreaterThanOrEqual(4.5);
      await chat.setViewportSize({ width: 390, height: 760 });
      await chat.waitForTimeout(180);
      const panel = (await badge.state(".panel")).rect;
      for (const selector of [".original", ".to", ".preview .seg"]) {
        const item = (await badge.state(selector)).rect;
        expect(item.x).toBeGreaterThanOrEqual(panel.x);
        expect(item.x + item.width).toBeLessThanOrEqual(panel.x + panel.width);
      }
      expect(panel.x + panel.width).toBeLessThanOrEqual(390);
      await chat.screenshot({
        path: testInfo.outputPath(`popup-${colorScheme}-narrow.png`),
      });
      await expect(chat.locator("#sent-count")).toHaveText("0");
    });
});

test("the side panel opens only on supported sites that checking is on for", async ({
  extension,
}) => {
  await extension.context.route("https://example.com/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<title>Example</title>" }),
  );
  const chat = await extension.newChat();
  const welcome = await extension.welcome();
  const other = await extension.context.newPage();
  await other.goto("https://example.com/");

  // Elsewhere the toolbar icon says the panel doesn't open there
  for (const page of [welcome, other]) {
    await extension.clickToolbar(page);
    await expect
      .poll(() => extension.openViews("POPUP"))
      .toEqual(["unavailable.html"]);
    expect(await extension.openViews("SIDE_PANEL")).toEqual([]);
    await page.keyboard.press("Escape");
  }

  // A chat tab gets its own panel
  await extension.panel(undefined, chat);
  const tabId = await extension.worker.evaluate(
    async () => (await chrome.tabs.query({ active: true }))[0]?.id,
  );
  expect(await extension.openViews("SIDE_PANEL")).toEqual([
    `panel.html?tab=${tabId}`,
  ]);

  // Turning the site off closes its panel, and the icon shows the popup. Edge
  // closes a hidden panel only once its tab is shown again, so check from the
  // chat tab, as a user would see it.
  const options = await extension.options();
  await options.locator('input[value="chatgpt.com"]').uncheck();
  await chat.bringToFront();
  await expect.poll(() => extension.openViews("SIDE_PANEL")).toEqual([]);
  await extension.clickToolbar(chat);
  await expect
    .poll(() => extension.openViews("POPUP"))
    .toEqual(["unavailable.html"]);
});
