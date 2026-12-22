import type { Page } from "@playwright/test";

import {
  expect,
  expectBadgeFitsBox,
  SAMPLE,
  SCROLLBAR,
  test,
} from "./fixtures";

/** Each site's chat box and badge shape, as in its own spec. */
const sites = [
  {
    site: "chatgpt",
    box: "form",
    input: "#prompt-textarea",
    size: 56,
    radius: "50%",
  },
  {
    site: "claude",
    box: '[data-cds-part="composer-card"]',
    input: '[data-testid="chat-input"]',
    size: 44,
    radius: "14px",
  },
  {
    site: "gemini",
    box: "input-area-v2",
    input: "rich-textarea .ql-editor",
    size: 64,
    radius: "50%",
  },
  {
    site: "grok",
    box: "form[data-composer]",
    input: "form[data-composer] .ProseMirror",
    size: 58,
    radius: "50%",
  },
  {
    site: "deepseek",
    box: "#card",
    input: 'textarea[name="search"]',
    size: 60,
    radius: "24px",
  },
] as const;

/**
 * The width of the page's own scrollbar.
 *
 * @param page The page.
 * @returns How much wider the window is than the page inside it.
 */
function scrollbar(page: Page): Promise<number> {
  return page.evaluate(
    () => window.innerWidth - document.documentElement.clientWidth,
  );
}

test("logged-out ChatGPT: the badge sits beside the chat box, clear of the page's scrollbar", async ({
  extension,
}) => {
  const chat = await extension.newChat({ composer: "logged-out" });
  const badge = extension.badge(chat);
  expect(await scrollbar(chat)).toBeGreaterThan(0);
  const box = chat.locator("form");
  await expect(() => expectBadgeFitsBox(badge, box, 56, "50%")).toPass();
  await chat.locator("#mobile-composer-prompt").fill(SAMPLE);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("2 details found · click to review");
  await expectBadgeFitsBox(badge, box, 56, "50%");
});

test("the badge follows the chat box when the page gains or loses a scrollbar", async ({
  extension,
}) => {
  for (const { site, box, input, size, radius } of sites)
    await test.step(site, async () => {
      const chat = await extension.newChat({ site });
      const badge = extension.badge(chat);
      const chatBox = chat.locator(box);
      await expect(chat.locator(input)).toBeVisible();
      await expect(() =>
        expectBadgeFitsBox(badge, chatBox, size, radius),
      ).toPass();

      // The page starts scrolling as a whole, as logged-out pages do
      const style = await chat.addStyleTag({
        content: `html { overflow-y: scroll } ${SCROLLBAR}`,
      });
      expect(await scrollbar(chat)).toBeGreaterThan(0);
      await expect(() =>
        expectBadgeFitsBox(badge, chatBox, size, radius),
      ).toPass();

      await style.evaluate((element) =>
        element.parentNode?.removeChild(element),
      );
      expect(await scrollbar(chat)).toBe(0);
      await expect(() =>
        expectBadgeFitsBox(badge, chatBox, size, radius),
      ).toPass();
    });
});

test("the badge sits beside the chat box when the page's root moves where it's measured from", async ({
  extension,
}) => {
  for (const { site, box, input, size, radius } of sites)
    await test.step(site, async () => {
      const chat = await extension.newChat({ site });
      const badge = extension.badge(chat);
      const chatBox = chat.locator(box);
      await expect(chat.locator(input)).toBeVisible();

      // ChatGPT's new chat page: the root saves room for a scrollbar it
      // doesn't have, so fixed positions end short of its reported width
      await chat.addStyleTag({
        content: `html { scrollbar-gutter: stable; overflow-y: auto; container-type: scroll-state } ${SCROLLBAR}`,
      });
      expect(
        await chat.evaluate(() => {
          const probe = document.createElement("div");
          probe.style.cssText = "position: fixed; right: 0; width: 1px";
          document.body.append(probe);
          const { right } = probe.getBoundingClientRect();
          probe.remove();
          return document.documentElement.clientWidth - right;
        }),
      ).toBeGreaterThan(0);
      await expect(() =>
        expectBadgeFitsBox(badge, chatBox, size, radius),
      ).toPass();
    });
});
