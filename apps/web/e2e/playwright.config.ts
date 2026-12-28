import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: ".",
  testMatch: "**/*.ui.ts",
  outputDir: "../../../output/ui-tests",
  timeout: 45_000,
  workers: 1,
  use: {
    viewport: { width: 1290, height: 790 },
    actionTimeout: 8_000,
    screenshot: "only-on-failure",
    trace: "off",
  },
  projects: [
    { name: "webkit", use: { browserName: "webkit" } },
    { name: "chromium", use: { browserName: "chromium" } },
  ],
});
