/**
 * The side panel opens only on supported chat sites that checking is on for,
 * and each tab's panel is named for its tab.
 */

import { expect, test } from "vitest";

import { panelAllowed, panelPath, panelTab } from "./panel-access";

test("allows the panel on every supported chat site", () => {
  for (const url of [
    "https://chatgpt.com/c/1",
    "https://claude.ai/new",
    "https://gemini.google.com/app",
    "https://grok.com/",
    "https://chat.deepseek.com/",
  ])
    expect(panelAllowed(url, [])).toBe(true);
});

test("refuses the panel on other pages", () => {
  for (const url of [
    "https://example.com/",
    "https://chatgpt.com.example.com/",
    "http://chatgpt.com/",
    "chrome-extension://datafog/welcome.html",
    "chrome://newtab/",
    "",
    undefined,
  ])
    expect(panelAllowed(url, [])).toBe(false);
});

test("refuses the panel on a site checking is turned off for", () => {
  expect(panelAllowed("https://claude.ai/new", ["claude.ai"])).toBe(false);
  expect(panelAllowed("https://chatgpt.com/", ["claude.ai"])).toBe(true);
});

test("names each tab's panel for its tab", () => {
  expect(panelPath(42)).toBe("panel.html?tab=42");
  expect(panelTab("?tab=42")).toBe(42);
  for (const search of ["", "?tab=", "?tab=x", "?tab=1.5"])
    expect(panelTab(search)).toBeUndefined();
});
