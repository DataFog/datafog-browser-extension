import { redactAll } from "./fixtures";
import type { Page } from "@playwright/test";
import type { Extension } from "./fixtures";

import { expect, expectBadgeFitsBox, SAMPLE, test } from "./fixtures";

interface BadgeControls {
  state(selector: string): Promise<{
    text: string;
    title: string;
    visible: boolean;
    disabled: boolean;
  }>;
  click(selector: string): Promise<void>;
}

async function found(badge: BadgeControls, count: number): Promise<void> {
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe(
      `${count} ${count === 1 ? "detail" : "details"} found · click to review`,
    );
}

async function openBadge(badge: BadgeControls): Promise<void> {
  if (!(await badge.state(".panel")).visible) await badge.click(".dot");
  await expect
    .poll(() => badge.state(".panel").then((state) => state.visible))
    .toBe(true);
}

/** Choose Mask selection. Playwright can't open Chrome's own menu. */
async function maskSelection(extension: Extension, chat: Page): Promise<void> {
  await extension.worker.evaluate(async (url) => {
    const [tab] = await chrome.tabs.query({ url });
    // Fails if the item was never added
    await chrome.contextMenus.update("mask-selection", {});
    const { onClicked } = chrome.contextMenus;
    const dispatch: unknown = Reflect.get(onClicked, "dispatch");
    if (typeof dispatch !== "function") throw new Error("Can't click the menu");
    dispatch.call(onClicked, { menuItemId: "mask-selection" }, tab);
  }, chat.url());
}

async function saveOptions(options: Page): Promise<void> {
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();
}

test("the extension scans the editor and shows finding types", async ({
  extension,
}) => {
  const page = await extension.newChat();
  const badge = extension.badge(page);
  await page.locator("#prompt-textarea").fill(SAMPLE);
  await found(badge, 2);
  await openBadge(badge);
  await expect
    .poll(() => badge.state("ul").then((state) => state.text))
    .toContain("Email address");
  await expect
    .poll(() => badge.state("ul").then((state) => state.text))
    .toContain("Card number");
  // The draft popup previews the finding before replacement.
  expect((await badge.state(".panel")).text).toContain("jane@example.com");
});

test("phone numbers are detected by default and can be turned off", async ({
  extension,
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill("call 415-555-0123");
  await found(badge, 1);
  await openBadge(badge);
  await expect
    .poll(() => badge.state("ul").then((state) => state.text))
    .toContain("Phone number");

  const options = await extension.options();
  const phone = options.getByRole("checkbox", {
    name: "Phone number",
    exact: true,
  });
  await expect(phone).toBeChecked();
  await phone.uncheck();
  await saveOptions(options);
  await chat.reload();
  await composer.fill("call 415-555-0123");
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("Checked · nothing found");
});

test("checking and Redact still work after Chrome stops the idle service worker", async ({
  extension,
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);

  await extension.stopWorker();
  await composer.fill(`${SAMPLE} typed later`);
  await found(badge, 2);
  // Checked by a fresh worker, started by the chat
  expect(
    await extension.worker.evaluate(() => "stoppedByTest" in globalThis),
  ).toBe(false);
  await openBadge(badge);
  await redactAll(badge);
  await expect(composer).toHaveText(
    "my email is [EMAIL] and card [CREDIT_CARD] typed later",
  );
});

test("the badge keeps one round size in every state, as the box grows and as the window resizes", async ({
  chat,
  badge,
}) => {
  const box = chat.locator("form");
  const empty = (await box.boundingBox())!.height;
  const composer = chat.locator("#prompt-textarea");
  await expect(() => expectBadgeFitsBox(badge, box, 56, "50%")).toPass();
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await expectBadgeFitsBox(badge, box, 56, "50%");
  await openBadge(badge);
  await redactAll(badge);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("Checked · nothing found");
  await expectBadgeFitsBox(badge, box, 56, "50%");

  // A long prompt makes the box taller; the badge keeps its size, level with
  // the box's bottom edge
  await composer.fill(Array(8).fill("a longer prompt").join("\n"));
  await expect
    .poll(async () => (await box.boundingBox())!.height)
    .toBeGreaterThan(empty + 20);
  await expectBadgeFitsBox(badge, box, 56, "50%");

  // Clearing the box, starting a new line and resizing the window keep it too
  await composer.fill("");
  await composer.press("Shift+Enter");
  await expectBadgeFitsBox(badge, box, 56, "50%");
  const { width, height } = chat.viewportSize()!;
  await chat.setViewportSize({ width: 700, height: height - 200 });
  // Too narrow to sit beside the box, so it moves above it at the same size
  await expect
    .poll(async () => (await badge.state(".dot")).rect.width)
    .toBe(56);
  expect((await badge.state(".dot")).rect.height).toBe(56);
  await chat.setViewportSize({ width, height });
  await expect(() => expectBadgeFitsBox(badge, box, 56, "50%")).toPass();
});

// The real model Worker is a separate browser integration path from rule WASM.
// Rule samples live in src/detect.test.ts; the README case checks their wiring.
const modelDetectors = [
  { entity: "PERSON", label: "Name", text: "My name is John Smith." },
  {
    entity: "ADDRESS",
    label: "Mailing address",
    text: "Please mail the package to 123 Main Street, Springfield, IL 62704.",
  },
];

test("model Worker integration: names and addresses", async ({ extension }) => {
  for (const { entity, label, text } of modelDetectors)
    await test.step(entity, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      await chat.locator("#prompt-textarea").fill(text);
      await expect
        .poll(() => badge.state(".dot").then((state) => state.title))
        .toContain("found · click to review");
      await openBadge(badge);
      await expect
        .poll(() => badge.state("ul").then((state) => state.text))
        .toContain(label);
    });
});

// Core #274: model addresses must stop before the following date/contact field.
const addressBoundaryCases = [
  {
    field: "DATE",
    text: "Takahashi flagged a duplicate meal receipt submitted by logistics planner Robert A. Vance, who resided at 675 Cedar Ridge Road, Bellevue, WA 98004, born 1988-12-03, with personal contact email rob.vance.wa@inbox-sample.example.net and mobile number +1-206-555-0134.",
    address: "675 Cedar Ridge Road, Bellevue, WA 98004",
    email: "rob.vance.wa@inbox-sample.example.net",
    phone: "+1-206-555-0134",
    date: "1988-12-03",
  },
  {
    field: "PHONE",
    text: "Audit sign-off was countersigned by external compliance partner Dr. Amelia Earhart-Grant, residing at 880 Beacon Street, Boston, MA 02215, phone 617-555-0195, email a.grant@new-england-compliance.example.org, and verified against system gateway 203.0.113.199 under session identifier UUID 9b1deb4d-3b7d-4bad-9bdd-2b0d7b3dcb6d.",
    address: "880 Beacon Street, Boston, MA 02215",
    email: "a.grant@new-england-compliance.example.org",
    phone: "617-555-0195",
    date: undefined,
  },
];

test("CNN address boundary: stops before a date or phone field", async ({
  extension,
}) => {
  const options = await extension.options();
  const entities = ["ADDRESS", "EMAIL", "PERSON", "DATE", "PHONE", "ZIP_CODE"];
  await options.locator("#detector").selectOption("cnn");
  const types = options.locator('#types input[type="checkbox"]');
  for (let index = 0; index < (await types.count()); index++) {
    const type = types.nth(index);
    await type.setChecked(entities.includes(await type.inputValue()));
  }
  await expect
    .poll(() =>
      options.evaluate(async () => {
        const settings = await chrome.runtime.sendMessage({
          type: "settings-get",
        });
        return {
          detector: settings.detector,
          entities: settings.entities.toSorted(),
        };
      }),
    )
    .toEqual({ detector: "cnn", entities: entities.toSorted() });
  await options.close();

  for (const sample of addressBoundaryCases)
    for (const prefix of ["", "\n\n"])
      await test.step(`${sample.field} with ${prefix.length} leading newlines`, async () => {
        const chat = await extension.newChat();
        const badge = extension.badge(chat);
        const composer = chat.locator("#prompt-textarea");
        await composer.fill(prefix + sample.text);
        await expect
          .poll(() => badge.state(".dot").then((state) => state.title))
          .toContain("found");
        await openBadge(badge);
        await expect
          .poll(() => badge.state(".unresolved").then((state) => state.visible))
          .toBe(false);
        await expect
          .poll(() => badge.state(".preview").then((state) => state.text))
          .toContain("Mailing address");
        await redactAll(badge);
        await expect(composer).toContainText("[ADDRESS]");
        await expect(composer).toContainText("[EMAIL]");
        await expect(composer).toContainText("[PHONE]");
        await expect(composer).not.toContainText(sample.address);
        await expect(composer).not.toContainText(sample.email);
        await expect(composer).not.toContainText(sample.phone);
        if (sample.date) {
          await expect(composer).toContainText(", born [DATE]");
          await expect(composer).not.toContainText(sample.date);
        } else {
          await expect(composer).toContainText(", phone [PHONE]");
        }
        await expect(chat.locator("#sent-count")).toHaveText("0");
      });
});

// One representative browser settings round trip; unit tests cover patterns.
// UUID also verifies the explicit Core detect_uuid switch through messaging.
const optInDetectors = [
  {
    entity: "UUID",
    label: "UUID",
    text: "123e4567-e89b-12d3-a456-426614174000",
  },
];

for (const { entity, label, text } of optInDetectors) {
  test(`opt-in detector: ${entity} starts off and works after saving`, async ({
    chat,
    badge,
    extension,
  }) => {
    await chat.locator("#prompt-textarea").fill(text);
    await expect
      .poll(() => badge.state(".dot").then((state) => state.title))
      .toBe("Checked · nothing found");

    const options = await extension.options();
    await expect(options.locator(`input[value="${entity}"]`)).not.toBeChecked();
    await options.locator(`input[value="${entity}"]`).check();
    await saveOptions(options);
    await chat.reload();
    await chat.locator("#prompt-textarea").fill(text);
    await found(badge, 1);
    await openBadge(badge);
    await expect
      .poll(() => badge.state("ul").then((state) => state.text))
      .toContain(label);

    const reopened = await extension.options();
    await expect(reopened.locator(`input[value="${entity}"]`)).toBeChecked();
  });
}

test("Redact, Undo and Redo preserve the prompt and edits invalidate history", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  const redacted = "my email is [EMAIL] and card [CREDIT_CARD]";
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await openBadge(badge);
  await redactAll(badge);
  await expect(composer).toHaveText(redacted);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("Checked · nothing found");

  await openBadge(badge);
  await expect
    .poll(() => badge.state(".undo").then((state) => state.disabled))
    .toBe(false);
  await badge.click(".undo");
  await expect(composer).toHaveText(SAMPLE);
  await found(badge, 2);
  await expect
    .poll(() => badge.state(".redo").then((state) => state.disabled))
    .toBe(false);
  await badge.click(".redo");
  await expect(composer).toHaveText(redacted);

  await composer.fill(`${redacted} edited`);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("Checked · nothing found");
  await openBadge(badge);
  await expect
    .poll(() => badge.state(".undo").then((state) => state.disabled))
    .toBe(true);
  await expect
    .poll(() => badge.state(".redo").then((state) => state.disabled))
    .toBe(true);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("Redact replaces a link chip, so its target is redacted too", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  const url = "https://example.com/u/jane@example.com/profile";
  // As ChatGPT shows a pasted link: a chip holding the URL in attributes
  await composer.evaluate((element, link) => {
    element.innerHTML = `<p>in url: <span role="button" title="${link}" text-link-href="${link}">${link}</span> ok</p>`;
    element.dispatchEvent(new Event("input", { bubbles: true }));
  }, url);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toContain("found");
  await openBadge(badge);
  await redactAll(badge);

  await expect(composer).toContainText("[EMAIL]");
  expect(await composer.innerHTML()).not.toContain("jane@example.com");
});

test("Close leaves text intact and keeps findings available for review", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await openBadge(badge);
  await badge.click(".close");
  await expect(composer).toHaveText(SAMPLE);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("2 details found · click to review");
  await expect(chat.locator("#sent-count")).toHaveText("0");

  await composer.fill(`${SAMPLE} and jane@example.com`);
  await found(badge, 3);
});

test("pasting text through the browser clipboard detects the README sample", async ({
  chat,
  badge,
  extension,
}) => {
  await extension.context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    {
      origin: "https://chatgpt.com",
    },
  );
  await chat.bringToFront();
  await chat.evaluate((text) => navigator.clipboard.writeText(text), SAMPLE);
  await chat.locator("#prompt-textarea").focus();
  await chat.keyboard.press("ControlOrMeta+V");
  await expect(chat.locator("#prompt-textarea")).toHaveText(SAMPLE);
  await found(badge, 2);
});

test("sending is unrestricted by default even when findings are present", async ({
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  await found(badge, 2);
  await chat.locator('[data-testid="send-button"]').click();
  await expect(chat.locator("#sent-count")).toHaveText("1");
});

test("send blocking: button and Enter hold native retries until an explicit popup choice", async ({
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await saveOptions(options);

  for (const sendMethod of ["button", "Enter"] as const)
    await test.step(sendMethod, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      const composer = chat.locator("#prompt-textarea");
      await composer.fill(SAMPLE);
      await found(badge, 2);
      const send = async () => {
        if (sendMethod === "button")
          await chat.locator('[data-testid="send-button"]').click();
        else await composer.press("Enter");
      };

      await send();
      await expect(chat.locator("#sent-count")).toHaveText("0");
      await expect
        .poll(() => badge.state(".paused").then((state) => state.text))
        .toContain("Choose how to send this message.");
      expect((await badge.state(".send")).visible).toBe(false);
      await expect
        .poll(async () => (await badge.state(".pseudonymize")).text)
        .toBe("Mask 2 and send");
      await send();
      if (sendMethod === "button") {
        await expect(chat.locator("#sent-count")).toHaveText("0");
        await badge.click(".pseudonymize");
      }
      // A distinct Enter activates the popup primary; the opening Enter did not.
      await expect(chat.locator("#sent-count")).toHaveText("1");
      await expect(chat.locator("#sent-text")).toHaveText(
        /my email is \[\[EMAIL_[A-Z0-9]+\]\] and card \[\[CREDIT_CARD_[A-Z0-9]+\]\]/,
      );
    });
});

test("send blocking: Send as is bypasses the warning exactly once", async ({
  chat,
  badge,
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await saveOptions(options);
  await chat.reload();
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  await found(badge, 2);
  await chat.locator('[data-testid="send-button"]').click();
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await badge.click(".preview li:first-child [data-mode=keep]");
  await expect
    .poll(
      async () =>
        (await badge.state(".preview li:nth-child(2) [data-mode=keep]"))
          .disabled,
    )
    .toBe(false);
  await badge.click(".preview li:nth-child(2) [data-mode=keep]");
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Send as is");
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await badge.click(".pseudonymize");
  await expect(chat.locator("#sent-count")).toHaveText("1");
  await expect(chat.locator("#sent-text")).toHaveText(SAMPLE);
});

test("send blocking waits for an immediate send to be checked", async ({
  chat,
  badge,
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await saveOptions(options);
  await chat.reload();
  // Load the detection model first. Loading it can outlast the 3 seconds a
  // send is held for, which shows a different warning.
  await chat.locator("#prompt-textarea").fill("first@example.com");
  await found(badge, 1);
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  // Send before the 400 ms typing debounce; no scan response is mocked.
  await chat.locator('[data-testid="send-button"]').click();
  await expect
    .poll(() => badge.state(".paused").then((state) => state.text))
    .toContain("Choose how to send this message.");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("Shift+Enter and an IME composition Enter do not send or raise a send warning", async ({
  chat,
  badge,
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await saveOptions(options);
  await chat.reload();
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await composer.press("Shift+Enter");
  await composer.evaluate((element) => {
    // Exercise the browser's composition event contract. This does not drive
    // an operating-system input method or claim coverage of its candidate UI.
    element.dispatchEvent(
      new CompositionEvent("compositionstart", { bubbles: true }),
    );
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        isComposing: true,
        bubbles: true,
        cancelable: true,
      }),
    );
    element.dispatchEvent(
      new CompositionEvent("compositionend", { bubbles: true }),
    );
  });
  await expect(chat.locator("#sent-count")).toHaveText("0");
  expect((await badge.state(".paused")).visible).toBe(false);
});

test("attachments: every way to add a file warns that files are not protected", async ({
  extension,
}) => {
  for (const attachment of ["file picker", "drop", "image paste"] as const)
    await test.step(attachment, async () => {
      const chat = await extension.newChat();
      const badge = extension.badge(chat);
      await chat
        .locator("#prompt-textarea")
        .fill("A message with an attachment");
      await expect
        .poll(() => badge.state(".dot").then((state) => state.title))
        .toBe("Checked · nothing found");

      if (attachment === "file picker") {
        await chat.locator('input[type="file"]').setInputFiles({
          name: "private-details.txt",
          mimeType: "text/plain",
          buffer: Buffer.from("jane@example.com"),
        });
      } else {
        await chat.evaluate((kind) => {
          // DataTransfer supplies real File objects; dispatching does not claim
          // coverage of the OS drag source or clipboard permission UI.
          const transfer = new DataTransfer();
          transfer.items.add(
            new File(["test attachment"], "private-details.png", {
              type: "image/png",
            }),
          );
          if (kind === "drop") {
            document.body.dispatchEvent(
              new DragEvent("drop", { dataTransfer: transfer, bubbles: true }),
            );
          } else {
            document.querySelector("#prompt-textarea")!.dispatchEvent(
              new ClipboardEvent("paste", {
                clipboardData: transfer,
                bubbles: true,
              }),
            );
          }
        }, attachment);
      }
      await expect
        .poll(() => badge.state(".files").then((state) => state.visible))
        .toBe(true);
      expect((await badge.state(".files")).text).toContain(
        "Attached files aren't protected",
      );
      await expect(chat.locator("#sent-count")).toHaveText("0");
      await chat.locator('[data-testid="send-button"]').click();
      await expect(chat.locator("#sent-count")).toHaveText("1");
      expect((await badge.state(".files")).visible).toBe(false);
    });
});

test("settings: disabling a detector persists and leaves that type untouched", async ({
  chat,
  badge,
  extension,
}) => {
  const options = await extension.options();
  await options.locator('input[value="EMAIL"]').uncheck();
  await saveOptions(options);
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  await found(badge, 1);
  await openBadge(badge);
  expect((await badge.state("ul")).text).toContain("Card number");
  expect((await badge.state("ul")).text).not.toContain("Email address");
  await redactAll(badge);
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    "my email is jane@example.com and card [CREDIT_CARD]",
  );
  const reopened = await extension.options();
  await expect(reopened.locator('input[value="EMAIL"]')).not.toBeChecked();
});

test("settings: exact allowlist survives reopening and Redact preserves allowed values", async ({
  chat,
  badge,
  extension,
}) => {
  const panel = await extension.options();
  await panel.locator("#allowlist-value").fill("jane@example.com");
  await panel.locator("#allowlist-add button").click();
  await expect(panel.locator("#allowlist li")).toContainText(
    "jane@example.com",
  );
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  await found(badge, 1);
  await openBadge(badge);
  expect((await badge.state("ul")).text).toContain("Card number");
  await redactAll(badge);
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    "my email is jane@example.com and card [CREDIT_CARD]",
  );
  await panel.reload();
  await expect(panel.locator("#allowlist li")).toContainText(
    "jane@example.com",
  );
  await chat.locator("#prompt-textarea").fill("other@example.com");
  await found(badge, 1);
});

test("settings: off greys out the badge and disabling checks also disables send blocking", async ({
  chat,
  badge,
  extension,
}) => {
  const options = await extension.options();
  await options.locator("#site-chatgpt").uncheck();
  await options.locator("#block-sends").check();
  await saveOptions(options);
  await chat.reload();
  await chat.locator("#prompt-textarea").fill(SAMPLE);
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toContain("is off for this site");
  await chat.locator('[data-testid="send-button"]').click();
  await expect(chat.locator("#sent-count")).toHaveText("1");

  const reopened = await extension.options();
  await expect(reopened.locator("#site-chatgpt")).not.toBeChecked();
  await reopened.locator("#site-chatgpt").check();
  await saveOptions(reopened);
  await chat.locator("#prompt-textarea").fill(`${SAMPLE} again`);
  await found(badge, 2);
});

test("non-English text and emoji survive detection, redaction and Undo", async ({
  chat,
  badge,
}) => {
  const text = "こんにちは 👩🏽‍💻 café — correo jane@example.com 🙂";
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(text);
  await found(badge, 1);
  await openBadge(badge);
  await redactAll(badge);
  await expect(composer).toHaveText("こんにちは 👩🏽‍💻 café — correo [EMAIL] 🙂");
  await expect
    .poll(() => badge.state(".dot").then((state) => state.title))
    .toBe("Checked · nothing found");
  await openBadge(badge);
  await badge.click(".undo");
  await expect(composer).toHaveText(text);
});

test("held mixed Apply & send commits exactly the chosen preview and sends once", async ({
  chat,
  badge,
  extension,
}) => {
  const settings = await extension.options();
  await settings.locator("#block-sends").check();
  await saveOptions(settings);
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await chat.locator('[data-testid="send-button"]').click();
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Mask 2 and send");
  expect((await badge.state(".send")).visible).toBe(false);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await badge.click('.preview li:nth-child(2) button[data-mode="redact"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Apply 2 and send");
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).disabled)
    .toBe(false);
  const marker = (await badge.state(".preview")).text.match(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  )![0];
  await badge.click(".pseudonymize");
  await expect(chat.locator("#sent-count")).toHaveText("1");
  await expect(chat.locator("#sent-text")).toHaveText(
    `my email is ${marker} and card [CREDIT_CARD]`,
  );
  const panel = await extension.panel();
  await expect(panel.locator("#originals")).toContainText("jane@example.com");
  await expect(panel.locator("#originals")).not.toContainText(
    "4111 1111 1111 1111",
  );
});

test("Redact in the header redacts every value", async ({
  chat,
  badge,
}, testInfo) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await openBadge(badge);
  await badge.click('.bulk button[data-mode="redact"]');
  await expect
    .poll(
      async () =>
        (await badge.state('.bulk button[data-mode="redact"]')).pressed,
    )
    .toBe("true");
  await chat.screenshot({ path: testInfo.outputPath("mask-all.png") });
  expect((await badge.state(".bulk p")).text).toBe(
    "Originals aren't saved and can't be restored",
  );
  await badge.click(".pseudonymize");
  await expect(composer).toHaveText(
    "my email is [EMAIL] and card [CREDIT_CARD]",
  );
});

test("keeping all details closes review without changing or sending the draft", async ({
  chat,
  badge,
}, testInfo) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await openBadge(badge);
  expect((await badge.state("h2")).text).toBe("2 details found");
  expect((await badge.state(".bulk strong")).text).toBe("All details");
  expect((await badge.state(".action-count")).text).toBe("2");
  await chat.screenshot({ path: testInfo.outputPath("review.png") });
  await badge.click('.bulk button[data-mode="keep"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Close (no changes)");
  expect((await badge.state(".bulk .kept-token")).text).toBe(
    "All kept as typed",
  );
  await chat.screenshot({ path: testInfo.outputPath("keep.png") });
  await badge.click(".pseudonymize");
  await expect
    .poll(async () => (await badge.state(".panel")).visible)
    .toBe(false);
  await expect(composer).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("proactive Enter replaces without sending and quick Undo restores the draft", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await badge.click(".dot");
  expect((await badge.state(".pseudonymize")).text).toBe("Mask 2");
  expect((await badge.state(".close")).visible).toBe(true);
  await chat.keyboard.press("Escape");
  await expect
    .poll(async () => (await badge.state(".panel")).visible)
    .toBe(false);
  await expect(composer).toHaveText(SAMPLE);
  await badge.click(".dot");
  await chat.keyboard.press("Enter");
  await expect(composer).toContainText("[[EMAIL_");
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await expect
    .poll(async () => (await badge.state(".paste-toast")).visible)
    .toBe(true);
  await badge.click(".toast-undo");
  await expect(composer).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("paste auto-replacement is opt-in, saves first, never sends, and offers Undo", async ({
  chat,
  badge,
  extension,
}) => {
  const settings = await extension.options();
  await expect(settings.locator("#auto-replace-on-paste")).not.toBeChecked();
  await settings.locator("#auto-replace-on-paste").check();
  await saveOptions(settings);
  await extension.context.grantPermissions(
    ["clipboard-read", "clipboard-write"],
    { origin: "https://chatgpt.com" },
  );
  await chat.bringToFront();
  await chat.evaluate((text) => navigator.clipboard.writeText(text), SAMPLE);
  const composer = chat.locator("#prompt-textarea");
  await composer.focus();
  await chat.keyboard.press("ControlOrMeta+V");
  await expect(composer).toHaveText(
    /my email is \[\[EMAIL_[A-Z0-9]+\]\] and card \[\[CREDIT_CARD_[A-Z0-9]+\]\]/,
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await expect
    .poll(async () => (await badge.state(".paste-toast")).text)
    .toContain("Masked 2");
  await badge.click(".toast-undo");
  await expect(composer).toHaveText(SAMPLE);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  const panel = await extension.panel();
  await expect(panel.locator("#originals")).toContainText("jane@example.com");
  const reopened = await extension.options();
  await expect(reopened.locator("#auto-replace-on-paste")).toBeChecked();
});

test("the Undo toast closes from its button or by itself and keeps the masked draft", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  const visible = async () => (await badge.state(".paste-toast")).visible;
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(composer).toContainText("[[EMAIL_");
  await expect.poll(visible).toBe(true);
  await badge.click(".toast-close");
  expect(await visible()).toBe(false);
  await expect(composer).toContainText("[[EMAIL_");

  // The popup is still open from the first round
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await badge.click(".pseudonymize");
  await expect.poll(visible).toBe(true);
  // Keep the pointer off the toast, which would hold it open
  await chat.mouse.move(0, 0);
  await expect.poll(visible, { timeout: 8000 }).toBe(false);
  await expect(composer).toContainText("[[EMAIL_");
});

test("manual Undo toast leaves the nearby native Send hit target unobstructed", async ({
  chat,
  badge,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(SAMPLE);
  await found(badge, 2);
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(composer).toContainText("[[EMAIL_");
  await expect
    .poll(async () => (await badge.state(".paste-toast")).visible)
    .toBe(true);
  const dot = (await badge.state(".dot")).rect;
  const send = chat.locator('[data-testid="send-button"]');
  // Real ChatGPT puts Send just left of the circle, within the toast wrapper's
  // rectangular bounds but outside every painted extension control.
  await send.evaluate((element, circle) => {
    if (!(element instanceof HTMLElement))
      throw new Error("Send is not an HTML control");
    Object.assign(element.style, {
      position: "fixed",
      left: `${circle.x - 53}px`,
      top: `${circle.y + 12}px`,
      right: "auto",
      bottom: "auto",
      width: "36px",
      height: "36px",
      boxSizing: "border-box",
      margin: "0",
      padding: "0",
    });
  }, dot);
  await expect
    .poll(() =>
      send.evaluate((element) => {
        const rect = element.getBoundingClientRect();
        return (
          document.elementFromPoint(
            rect.x + rect.width / 2,
            rect.y + rect.height / 2,
          ) === element
        );
      }),
    )
    .toBe(true);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  const replaced = await composer.innerText();
  await send.click();
  await expect(chat.locator("#sent-count")).toHaveText("1");
  await expect(chat.locator("#sent-text")).toHaveText(replaced);
});

test("says up front when the model that finds names and addresses is down", async ({
  extension,
  chat,
  badge,
}, testInfo) => {
  // Report the model down at the service worker's boundary with the
  // offscreen document, as a failed model would
  await extension.worker.evaluate(() => {
    const original = chrome.runtime.sendMessage.bind(chrome.runtime);
    Object.defineProperty(chrome.runtime, "sendMessage", {
      configurable: true,
      value: async (message: {
        target?: string;
        request?: { type: string };
      }) => {
        const response = await original(message);
        return message.target === "offscreen" &&
          message.request?.type === "scan" &&
          response?.result
          ? {
              ...response,
              result: { ...response.result, modelUnavailable: true },
            }
          : response;
      },
    });
  });
  await chat.locator("#prompt-textarea").fill("Hello there");
  await expect
    .poll(async () => (await badge.state(".notices")).text)
    .toContain("Names and addresses aren't being checked");
  expect((await badge.state(".panel")).visible).toBe(true);
  expect((await badge.state(".dot .warn")).visible).toBe(true);
  expect((await badge.state(".dot")).title).toContain(
    "Names and addresses aren't being checked",
  );
  await chat.waitForTimeout(180);
  await chat.screenshot({ path: testInfo.outputPath("model-down.png") });
});

test("typed draft flags group matches, respect Keep and persist only on request", async ({
  chat,
  badge,
  extension,
}, testInfo) => {
  const editor = chat.locator("#prompt-textarea");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toBe("Ready");
  await openBadge(badge);
  expect((await badge.state("h2")).text).toBe("Ready");
  await chat.screenshot({ path: testInfo.outputPath("ready.png") });
  await badge.click(".close");
  await editor.fill("orchid and ORCHID, orchids");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await openBadge(badge);
  await badge.click(".maskadd input");
  await chat.keyboard.type("orchid");
  expect((await badge.state(".maskadd span")).text).toBe("2 matches");
  await chat.keyboard.press("Enter");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toBe("2 details added by you · click to review");
  expect((await badge.state("h2")).text).toBe("2 details added by you");
  expect((await badge.state(".preview li")).matches).toBe(1);
  expect((await badge.state(".repeat")).text).toBe("×2");
  await badge.click('.preview [data-mode="keep"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Close (no changes)");
  await badge.click('.preview [data-mode="redact"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Redact 2");
  await badge.click(".flagopt input");
  await chat.screenshot({ path: testInfo.outputPath("draft-flag.png") });
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText("[DENYLIST] and [DENYLIST], orchids");
  const settings = await extension.options();
  await expect(settings.locator("#denylist")).toContainText("orchid");
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("Mask selection in the right-click menu adds a one-time reversible mask", async ({
  chat,
  badge,
  extension,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("ship orchid soon");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await editor.evaluate((el) =>
    window
      .getSelection()!
      .setBaseAndExtent(el.firstChild!, 5, el.firstChild!, 11),
  );
  await maskSelection(extension, chat);
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toBe("1 detail added by you · click to review");
  await expect
    .poll(async () => (await badge.state(".preview")).text)
    .toContain("Added by you");
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText(/ship \[\[DENYLIST_[A-Z0-9]+\]\] soon/);
  const settings = await extension.options();
  await expect(settings.locator("#denylist-group .total")).toHaveText("0");
});

test("Mask selection says why it can't add text that isn't in the draft", async ({
  chat,
  badge,
  extension,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("ship orchid soon");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await editor.evaluate((el) =>
    window
      .getSelection()!
      .setBaseAndExtent(el.firstChild!, 5, el.firstChild!, 8),
  );
  await maskSelection(extension, chat);
  await expect
    .poll(async () => (await badge.state(".maskadd span")).text)
    .toBe("No match");
  expect((await badge.state(".panel")).visible).toBe(true);
  await expect(editor).toHaveText("ship orchid soon");
});

test("typing in Add text to mask stays in the badge when the site steals keystrokes", async ({
  extension,
}) => {
  const chat = await extension.newChat({ site: "chatgpt" });
  const badge = extension.badge(chat);
  const composer = chat.locator("#prompt-textarea");
  await composer.fill("Project Atlas launches Monday");
  // Like signed-in ChatGPT, send keys typed outside a text field to the
  // composer.
  await chat.evaluate(() => {
    document.addEventListener(
      "keydown",
      (event) => {
        const target = event.target;
        if (
          !(target instanceof HTMLElement) ||
          !target.closest("input, textarea, [contenteditable]")
        )
          document.querySelector<HTMLElement>("#prompt-textarea")!.focus();
      },
      true,
    );
  });
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await badge.click(".dot");
  await badge.click(".maskadd input");
  await chat.keyboard.type("Atlas");
  await expect
    .poll(async () => (await badge.state(".maskadd span")).text)
    .toBe("1 match");
  await expect(composer).toHaveText("Project Atlas launches Monday");
  await chat.keyboard.press("Enter");
  await expect
    .poll(async () => (await badge.state(".preview")).text)
    .toContain("Added by you");
  await expect(composer).toHaveText("Project Atlas launches Monday");
});
