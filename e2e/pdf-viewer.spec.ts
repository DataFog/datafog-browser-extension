import { expect, test } from "./fixtures";
test("larger document view keeps originals local and synchronizes approved decisions", async ({
  extension,
  chat,
}, testInfo) => {
  const panel = await extension.panel();
  await panel.locator("#pdf-file").setInputFiles("e2e/pdf-fixtures/mixed.pdf");
  await expect(panel.locator("#pdf-insert")).toBeEnabled({ timeout: 30000 });
  await panel.screenshot({ path: testInfo.outputPath("sidebar-preview.png") });
  const popupReady = panel.context().waitForEvent("page");
  await panel.locator("#pdf-larger").click();
  const popup = await popupReady;
  await expect(popup.locator("#as-sent")).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await expect(popup.locator("#document-text")).toContainText("[[EMAIL_");
  await popup.locator("#original").click();
  await expect(popup.locator("#document-text")).toContainText(
    "jane@example.com",
  );
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
  await popup.screenshot({
    path: testInfo.outputPath("larger-view-original.png"),
  });
  for (const [surface, prefix] of [
    [panel, "pdf-"],
    [popup, ""],
  ] as const) {
    const modes = surface.locator(`#${prefix}as-sent, #${prefix}original`);
    await expect(modes).toHaveText(["Preview", "Original"]);
    const [preview, original] = await modes.evaluateAll((buttons) =>
      buttons.map((button) => button.getBoundingClientRect().left),
    );
    expect(preview).toBeLessThan(original);
    for (const [id, label] of [
      ["as-sent", "Preview"],
      ["copy", "Copy preview"],
      ["insert", "Insert into chat"],
    ]) {
      const button = surface.locator("#" + prefix + id);
      await expect(button).toHaveAccessibleName(label);
      expect(
        await button.evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      ).toBe(true);
    }
  }
  await popup.locator("#as-sent").press("Enter");
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
  await expect(popup.locator("#document-text")).not.toContainText(
    "jane@example.com",
  );
  await expect(popup.locator("#document-text")).toContainText("[[EMAIL_");
  const email = popup
    .locator("#document-text .pdf-inline-value")
    .filter({ hasText: "[[EMAIL_" });
  await email.click();
  await popup
    .locator("#document-text")
    .getByRole("radio", { name: "Mask", exact: true })
    .check();
  await expect(popup.locator("#document-text")).toContainText("[EMAIL]");
  await expect(panel.locator("#pdf-preview")).toContainText("[EMAIL]");
  await expect(popup.getByRole("columnheader")).toHaveText([
    "Entity",
    "Actions",
  ]);
  const row = popup.getByRole("row").filter({ hasText: "jane@example.com" });
  await expect(
    row.getByRole("radio", { name: "Mask", exact: true }),
  ).toBeChecked();
  await expect(popup.locator("#copy")).toBeEnabled();
  await popup.screenshot({
    path: testInfo.outputPath("larger-view-as-sent.png"),
  });
  await popup.locator("#copy").click();
  await expect(popup.locator("#status")).toContainText("Copied to clipboard");
  await expect(chat.locator("#prompt-textarea")).toBeEmpty();
  await popup.locator("#insert").click();
  await expect(chat.locator("#prompt-textarea")).toContainText("[EMAIL]");
  await expect(chat.locator("#prompt-textarea")).not.toContainText(
    "jane@example.com",
  );
  await expect(chat.locator("#sent-count")).toHaveText("0");
});
