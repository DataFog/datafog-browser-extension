import { loseDeviceKeys, redactAll } from "./fixtures";
import { test, expect } from "./fixtures";

const EMAIL = "jane@example.com";

test("Replace saves automatically in the popup and supports Undo/Redo", async ({
  chat,
  badge,
  extension,
}) => {
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(`Contact ${EMAIL}`);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  expect((await badge.state(".panel")).text).toContain(EMAIL);
  const preview = (await badge.state(".preview")).text.match(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  )![0];
  await badge.click(".pseudonymize");
  await expect(composer).toHaveText(/Contact \[\[EMAIL_[A-Z0-9]+\]\]/);
  const replaced = await composer.innerText();
  expect(replaced).toBe(`Contact ${preview}`);
  await expect
    .poll(async () => (await badge.state(".undo")).disabled)
    .toBe(false);
  await badge.click(".undo");
  await expect(composer).toHaveText(`Contact ${EMAIL}`);
  // The rescan after Undo redraws the popup, which moves Redo
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".redo");
  await expect(composer).toHaveText(replaced);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  expect(
    await extension.worker.evaluate(
      async () =>
        (
          await chrome.runtime.getContexts({
            contextTypes: [chrome.runtime.ContextType.SIDE_PANEL],
          })
        ).length,
    ),
  ).toBe(0);
});

test("automatic FogVault access survives browser restart and idle worker stop", async ({
  extension,
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  );
  const marker = await chat.locator("#prompt-textarea").innerText();
  await extension.restart();
  const restarted = await extension.newChat();
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  await expect(panel.locator("#unlocked")).toBeVisible();
  await expect(
    panel.locator("#create-password, #lock, #forget-device"),
  ).toHaveCount(0);
  await extension.stopWorker();
  const nextBadge = extension.badge(restarted);
  await restarted.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await nextBadge.state(".dot")).text).toBe("1");
  await nextBadge.click(".dot");
  await nextBadge.click(".pseudonymize");
  await expect(restarted.locator("#prompt-textarea")).toHaveText(marker);
});

test("Always allow is committed and rechecks the unchanged draft across restart", async ({
  extension,
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(chat.locator("#prompt-textarea")).toContainText("[[EMAIL_");
  await badge.click(".undo");
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  const row = panel.locator("#originals li").filter({ hasText: EMAIL });
  await row.locator(".original-menu-toggle").click();
  await row.locator('[data-action="allow"]').click();
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await expect(chat.locator("#prompt-textarea")).toHaveText(EMAIL);
  await extension.restart();
  const restarted = await extension.newChat();
  await restarted.locator("#prompt-textarea").fill(EMAIL);
  await expect
    .poll(async () => (await extension.badge(restarted).state(".dot")).title)
    .toContain("nothing found");
  const storage = await extension.worker.evaluate(() =>
    chrome.storage.local.get(null),
  );
  expect(JSON.stringify(storage)).not.toContain(EMAIL);
  expect(storage).not.toHaveProperty("settings");
});

test("encrypted preferences persist and a committed hold-sends change affects an unchanged draft", async ({
  extension,
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.close();
  await chat.locator('[data-testid="send-button"]').click();
  await expect
    .poll(async () => (await badge.state(".paused")).visible)
    .toBe(true);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  const reopened = await extension.options();
  await expect(reopened.locator("#block-sends")).toBeChecked();
  expect(
    await extension.worker.evaluate(
      async () => (await chrome.storage.local.get("settings")).settings,
    ),
  ).toBeUndefined();
});

test("deletion cancellation preserves originals and confirmation removes them", async ({
  extension,
  chat,
  badge,
}) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  );
  const marker = await chat.locator("#prompt-textarea").innerText();
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  await expect(panel.locator("#originals")).toContainText(EMAIL);
  const options = await extension.options();
  await options.locator("#delete-open").click();
  await expect(options.locator("#delete")).toContainText("DELETE");
  await options.locator("#delete-confirm").fill("RESET");
  await expect(options.locator("#delete-submit")).toBeDisabled();
  await options.locator("#delete-cancel").click();
  await expect(options.locator("#delete")).toBeHidden();
  await expect(panel.locator("#unlocked")).toBeVisible();
  await expect(panel.locator("#originals")).toContainText(EMAIL);
  await options.locator("#delete-open").click();
  await options.locator("#delete-confirm").fill("DELETE");
  await options.locator("#delete-submit").click();
  await expect(options.locator("#delete-status")).toContainText("deleted");
  // The open sidebar follows the deletion without a reload
  await expect(panel.locator("#originals li")).toHaveCount(0);
  // The panel shows only while its own tab is in front
  await chat.bringToFront();
  await expect(panel.locator("#lookup")).toBeHidden();
  await expect(panel.locator("#originals-note")).toBeVisible();
  expect(
    await panel.evaluate(
      async (text) =>
        (await chrome.runtime.sendMessage({ type: "restore", text })).restored,
      marker,
    ),
  ).toBeFalsy();
});

test("deleting vault data keeps the settings", async ({ extension }) => {
  const options = await extension.options();
  await options.locator("#block-sends").check();
  await expect(options.locator("#status")).toHaveText("Saved");
  await options.locator("#delete-open").click();
  await options.locator("#delete-confirm").fill("DELETE");
  await options.locator("#delete-submit").click();
  await expect(options.locator("#delete-status")).toContainText("deleted");
  const reopened = await extension.options();
  await expect(reopened.locator("#block-sends")).toBeChecked();
  // The new vault takes them in, and nothing is left in plain storage
  await expect
    .poll(() =>
      extension.worker.evaluate(
        async () => (await chrome.storage.local.get("settings")).settings,
      ),
    )
    .toBeUndefined();
});

test("missing automatic key preserves existing storage and still allows Redact", async ({
  extension,
  chat,
  badge,
}, testInfo) => {
  await chat.locator("#prompt-textarea").fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(chat.locator("#prompt-textarea")).toHaveText(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  );
  const route = await extension.worker.evaluate(
    async () => (await chrome.storage.local.get("vault")).vault,
  );
  await loseDeviceKeys(extension.worker);
  await extension.restart();
  const restarted = await extension.newChat();
  const restartedBadge = extension.badge(restarted);
  await restarted.locator("#prompt-textarea").fill(EMAIL);
  await expect
    .poll(async () => (await restartedBadge.state(".dot")).text)
    .toBe("1");
  // The popup opens on its own to say the vault can't be opened
  await expect
    .poll(async () => (await restartedBadge.state(".notices")).text)
    .toContain("The vault can't be opened right now");
  expect((await restartedBadge.state(".panel")).visible).toBe(true);
  expect((await restartedBadge.state(".dot .warn")).visible).toBe(true);
  expect((await restartedBadge.state(".dot")).title).toBe(
    "1 detail found · The vault can't be opened right now",
  );
  // Let the popup finish sliding in
  await restarted.waitForTimeout(180);
  await restarted.screenshot({
    path: testInfo.outputPath("vault-down.png"),
  });
  const reversible = await restartedBadge.state(
    '.preview button[data-mode="replace"]',
  );
  expect(reversible.disabled).toBe(true);
  expect(reversible.title).toBe(
    "Unavailable because the vault can't be opened right now",
  );
  await expect(restarted.locator("#prompt-textarea")).toHaveText(EMAIL);
  expect((await restartedBadge.state(".pseudonymize")).text).toBe("Redact 1");
  await restartedBadge.click(".pseudonymize");
  await expect(restarted.locator("#prompt-textarea")).toContainText("[EMAIL]");
  await expect(restarted.locator("#prompt-textarea")).not.toContainText("@");
  expect(
    await extension.worker.evaluate(
      async () => (await chrome.storage.local.get("vault")).vault,
    ),
  ).toEqual(route);
  const panel = await extension.panel(undefined, restarted);
  await panel.locator('[data-view="vault"]').click();
  await expect(panel.locator("#vault-error")).toContainText(
    "Your saved originals are unchanged. Redact and Keep still work.",
  );
  await expect(panel.locator("#retry-access")).toBeVisible();
  await panel.screenshot({ path: testInfo.outputPath("vault-down-panel.png") });
});

test("another tab expiring a preview preserves the first draft until its refreshed preview is accepted", async ({
  extension,
  chat,
  badge,
}) => {
  const firstEditor = chat.locator("#prompt-textarea");
  await firstEditor.fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  const firstPreview = (await badge.state(".preview")).text;

  const other = await extension.newChat({ path: "/c/other-draft" });
  const otherEditor = other.locator("#prompt-textarea");
  const otherBadge = extension.badge(other);
  await otherEditor.fill("another@example.org");
  await expect
    .poll(async () => (await otherBadge.state(".dot")).text)
    .toBe("1");
  await otherBadge.click(".dot");
  await otherBadge.click(".pseudonymize");
  await expect(otherEditor).toHaveText(/\[\[EMAIL_[A-Z0-9]+\]\]/);

  await chat.bringToFront();
  await badge.click(".pseudonymize");
  await expect
    .poll(async () => {
      const preview = (await badge.state(".preview")).text;
      return (
        preview !== firstPreview && /\[\[EMAIL_[A-Z0-9]+\]\]/.test(preview)
      );
    })
    .toBe(true);
  await expect(firstEditor).toHaveText(EMAIL);
  const refreshedMarker = (await badge.state(".preview")).text.match(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  )![0];
  await badge.click(".pseudonymize");
  await expect(firstEditor).toHaveText(refreshedMarker);
  await expect(chat.locator("#sent-count")).toHaveText("0");
  await expect(other.locator("#sent-count")).toHaveText("0");
});

test("one choice controls repeated values for Mask and Redact", async ({
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  const source = `${EMAIL} / ${EMAIL}`;
  await editor.fill(source);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("2");
  await badge.click(".dot");
  expect((await badge.state(".preview li")).matches).toBe(1);
  expect((await badge.state(".repeat")).text).toBe("×2");
  await badge.click('.preview [data-mode="keep"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Close (no changes)");
  await badge.click('.preview [data-mode="replace"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Mask 2");
  const marker = (await badge.state(".preview")).text.match(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  )![0];
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText(`${marker} / ${marker}`);
  await badge.click(".undo");
  await expect(editor).toHaveText(source);
  await editor.fill(`Edited ${source}`);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("2");
  if (!(await badge.state(".panel")).visible) await badge.click(".dot");
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).text)
    .toBe("Mask 2");
  // Rechecks intentionally retain the old count; wait for actionable fresh results.
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).disabled)
    .toBe(false);
  await redactAll(badge);
  await expect(editor).toHaveText(`Edited [EMAIL] / [EMAIL]`);
  await expect(chat.locator("#sent-count")).toHaveText("0");
});

test("saved-original menu allows a value and confirmed Forget retires it across answers and restart", async ({
  extension,
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill(EMAIL);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText(/\[\[EMAIL_[A-Z0-9]+\]\]/);
  const marker = await editor.innerText();
  await chat.evaluate((token) => {
    const article = document.createElement("article");
    article.id = "forget-answer";
    const response = document.createElement("div");
    response.dataset.messageAuthorRole = "assistant";
    response.textContent = token;
    const actions = document.createElement("div");
    actions.dataset.actions = "";
    const copy = document.createElement("button");
    copy.textContent = "Copy";
    actions.append(copy);
    article.append(response, actions);
    document.querySelector("#answers")!.append(article);
  }, marker);
  const answerControl = extension.shadow(
    chat,
    "#forget-answer datafog-answer-control",
  );
  await answerControl.click("button");
  await expect(chat.locator("datafog-original")).toHaveCount(1);
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  const row = panel.locator("#originals li").filter({ hasText: marker });
  await row.locator(".original-menu-toggle").click();
  await row.locator('[data-action="forget"]').click();
  await row.locator('[data-action="cancel-forget"]').click();
  await expect(row).toContainText(EMAIL);
  await expect(chat.locator("datafog-original")).toHaveCount(1);
  await row.locator(".original-menu-toggle").click();
  await row.locator('[data-action="allow"]').click();
  await expect(row.locator(".allowed")).toHaveText("Allowed");
  await row.locator(".original-menu-toggle").click();
  await expect(row.locator('[data-action="allow"]')).toHaveCount(0);
  await row.locator('[data-action="forget"]').click();
  await row.locator('[data-action="confirm-forget"]').click();
  await expect(row).toHaveCount(0);
  await expect(chat.locator("datafog-original")).toHaveCount(0);
  await expect(
    chat.locator("#forget-answer [data-message-author-role=assistant]"),
  ).toHaveText(marker);
  await expect(panel.locator("#lookup")).toBeHidden();
  await expect(panel.locator("#originals-note")).toBeVisible();
  expect(
    await panel.evaluate(
      async (text) =>
        (await chrome.runtime.sendMessage({ type: "restore", text })).restored,
      marker,
    ),
  ).toBeFalsy();
  await extension.restart();
  await extension.newChat();
  const reopened = await extension.panel();
  await reopened.locator('[data-view="vault"]').click();
  await expect(reopened.locator("#lookup")).toBeHidden();
  await expect(reopened.locator("#originals-note")).toBeVisible();
  expect(
    await reopened.evaluate(
      async (text) =>
        (await chrome.runtime.sendMessage({ type: "restore", text })).restored,
      marker,
    ),
  ).toBeFalsy();
});

test("forgetting an always-flagged phrase stops the flag, and its leftover placeholder doesn't stop checks", async ({
  extension,
  chat,
  badge,
}) => {
  const editor = chat.locator("#prompt-textarea");
  await editor.fill("Format this as a table");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await badge.click(".dot");
  await badge.click(".maskadd input");
  await chat.keyboard.type("Format this as a");
  await chat.keyboard.press("Enter");
  await expect
    .poll(async () => (await badge.state(".preview")).text)
    .toContain("Added by you");
  await badge.click(".preview input[type=checkbox]");
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText(/^\[\[DENYLIST_[A-Z0-9]+\]\] table$/);
  const masked = await editor.innerText();
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  const row = panel.locator("#originals li");
  await row.locator(".original-menu-toggle").click();
  await row.locator('[data-action="forget"]').click();
  await row.locator('[data-action="confirm-forget"]').click();
  await expect(row).toHaveCount(0);
  await chat.bringToFront();
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
  await editor.fill(`${masked} for ${EMAIL}`);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("1");
  if (!(await badge.state(".pseudonymize")).visible) await badge.click(".dot");
  await badge.click(".pseudonymize");
  await expect(editor).toHaveText(
    /^\[\[DENYLIST_[A-Z0-9]+\]\] table for \[\[EMAIL_[A-Z0-9]+\]\]$/,
  );
  expect(await editor.innerText()).toContain(masked);
  await editor.fill("Format this as a list");
  await expect
    .poll(async () => (await badge.state(".dot")).title)
    .toContain("nothing found");
});

test("one mixed Apply replaces, redacts and skips independently with one Undo and only replaced originals saved", async ({
  chat,
  badge,
  extension,
}) => {
  const kept = "4111 1111 1111 1111";
  const redacted = "private@example.net";
  const source = `Email ${EMAIL}; redact ${redacted}; keep ${kept}`;
  const composer = chat.locator("#prompt-textarea");
  await composer.fill(source);
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("3");
  await badge.click(".dot");
  await badge.click('.preview li:nth-child(2) button[data-mode="redact"]');
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).disabled)
    .toBe(false);
  await badge.click(
    '[aria-label="Action for 4111 1111 1111 1111"] [data-mode="keep"]',
  );
  await expect
    .poll(async () => (await badge.state(".pseudonymize")).disabled)
    .toBe(false);
  const marker = (await badge.state(".preview li:first-child")).text.match(
    /\[\[EMAIL_[A-Z0-9]+\]\]/,
  )![0];
  await badge.click(".pseudonymize");
  await expect(composer).toHaveText(
    `Email ${marker}; redact [EMAIL]; keep ${kept}`,
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
  const panel = await extension.panel();
  await panel.locator('[data-view="vault"]').click();
  await expect(panel.locator("#originals li")).toHaveCount(1);
  await expect(panel.locator("#originals li")).toContainText(EMAIL);
  await expect(panel.locator("#originals")).not.toContainText(redacted);
  await expect(panel.locator("#originals")).not.toContainText(kept);
  await chat.bringToFront();
  if (!(await badge.state(".panel")).visible) await badge.click(".dot");
  await badge.click(".undo");
  await expect(composer).toHaveText(source);
  // The rescan after Undo redraws the popup, which moves Redo
  await expect.poll(async () => (await badge.state(".dot")).text).toBe("3");
  await badge.click(".redo");
  await expect(composer).toHaveText(
    `Email ${marker}; redact [EMAIL]; keep ${kept}`,
  );
});
