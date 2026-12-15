import { expect, test } from "./fixtures";

for (const work of ["a chat draft", "a rule in Settings"]) {
  test("Update now waits for " + work, async ({ chat, extension }) => {
    await extension.worker.evaluate(() =>
      chrome.storage.local.set({ pendingUpdate: "500.0.0" }),
    );
    const field =
      work === "a chat draft"
        ? chat.locator("#prompt-textarea")
        : (await extension.options()).locator("#allowlist-value");
    await field.fill("Unfinished work");
    const panel = await extension.panel(undefined, chat);
    const update = panel.locator("#update-now");
    await expect(update).toBeVisible();
    // Get as far as Chrome's reload API, without tearing down the test worker.
    await panel.evaluate(() => {
      chrome.runtime.reload = () => {
        document.body.dataset.restarted = "yes";
      };
    });
    await update.click();
    await expect(panel.getByText(/^Finish any drafts/)).toBeVisible();
    await expect(panel.locator("body")).not.toHaveAttribute(
      "data-restarted",
      "yes",
    );
    await field.fill("");
    await expect
      .poll(() =>
        panel.evaluate(async () =>
          chrome.runtime.sendMessage({ type: "update-idle" }),
        ),
      )
      .toBe(true);
    await update.click();
    await expect(panel.locator("body")).toHaveAttribute(
      "data-restarted",
      "yes",
    );
  });
}
