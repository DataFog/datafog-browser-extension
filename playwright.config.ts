import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  testIgnore: "**/live/**",
  projects: [{ name: "extension-integration" }],
  // Each profile starts the bundled models cold on shared CI runners.
  timeout: process.env.CI ? 60_000 : 30_000,
  expect: { timeout: process.env.CI ? 20_000 : 5_000 },
  // Tests spend part of their time waiting on the browser, so a hosted runner
  // has room for two at once, but not more. CI also splits tests across
  // runners, by test rather than by file to keep those shards even.
  workers: process.env.CI ? 2 : undefined,
  fullyParallel: true,
  // A one-off failure on a shared runner shouldn't cost a full merge queue
  // run. Tests that pass on retry are still reported as flaky.
  retries: process.env.CI ? 1 : 0,
  // In CI, also list flaky and failed tests on the run's summary page
  reporter: [
    ["list"],
    ...(process.env.CI ? [["github"] as const] : []),
    ["html", { open: "never" }],
  ],
  outputDir: "test-results",
  use: { headless: true },
});
