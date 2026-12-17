// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { MODEL_DOWN, renderNotice, VAULT_DOWN } from "./notices";

test("renderNotice fills the banner with a strong title and body text", () => {
  const banner = document.createElement("p");
  banner.textContent = "stale";

  renderNotice(banner, VAULT_DOWN);

  expect(banner.children).toHaveLength(1);
  expect(banner.firstElementChild?.tagName).toBe("STRONG");
  expect(banner.firstElementChild?.textContent).toBe(VAULT_DOWN.title);
  expect(banner.textContent).toBe(VAULT_DOWN.title + VAULT_DOWN.body);
});

test("renderNotice does nothing when the banner is missing", () => {
  expect(() => renderNotice(null, MODEL_DOWN)).not.toThrow();
});
