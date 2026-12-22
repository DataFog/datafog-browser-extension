import { expect, test } from "./fixtures";

test("sidebar announcements open on demand, remember reads and respect reduced motion", async ({
  extension,
}, testInfo) => {
  const panel = await extension.panel();
  const trigger = panel.locator("#whats-new");
  const dialog = panel.getByRole("dialog");
  await expect(trigger).toHaveAttribute("data-unread", "true");
  await expect(dialog).toBeHidden();
  await panel.emulateMedia({
    colorScheme: "light",
    reducedMotion: "no-preference",
  });
  await trigger.click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("heading")).not.toBeEmpty();
  await expect(dialog.getByRole("listitem").first()).toBeVisible();
  await expect(trigger).toHaveAttribute("data-unread", "false");
  await panel.screenshot({
    path: testInfo.outputPath("light.png"),
    animations: "disabled",
  });
  await panel.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(trigger).toBeFocused();
  await panel.reload();
  await expect(trigger).toHaveAttribute("data-unread", "false");
  await panel.emulateMedia({ colorScheme: "dark", reducedMotion: "reduce" });
  await panel.locator('[data-view="vault"]').click();
  await trigger.focus();
  await panel.keyboard.press("Enter");
  await expect(dialog).toBeVisible();
  expect(
    await dialog.evaluate((el) => el.getAnimations({ subtree: true }).length),
  ).toBe(0);
  await panel.screenshot({ path: testInfo.outputPath("dark.png") });
  await dialog.getByRole("button", { name: "Got it" }).click();
  await expect(dialog).toBeHidden();
  await expect(panel.locator('[data-view="vault"]')).toHaveAttribute(
    "aria-pressed",
    "true",
  );
});

for (const colorScheme of ["light", "dark"] as const) {
  test(`both dismiss controls keep contrasting hover colors in ${colorScheme} mode`, async ({
    extension,
  }, testInfo) => {
    const panel = await extension.panel();
    await panel.emulateMedia({ colorScheme, reducedMotion: "reduce" });
    const dialog = panel.getByRole("dialog");
    for (const name of ["Close", "Got it"]) {
      await panel.locator("#whats-new").click();
      const button = dialog.getByRole("button", { name, exact: true });
      await button.hover();
      const light = colorScheme === "light";
      await expect(button).toHaveCSS(
        "background-color",
        light ? "rgb(168, 50, 38)" : "rgb(255, 122, 26)",
      );
      await expect(button).toHaveCSS(
        "color",
        light ? "rgb(255, 255, 255)" : "rgb(26, 34, 38)",
      );
      await expect(button).toHaveCSS("opacity", "1");
      await dialog.screenshot({
        path: testInfo.outputPath(name.replace(" ", "-") + ".png"),
      });
      await button.click();
      await expect(dialog).toBeHidden();
    }
  });
}
