import { defineConfig } from "@playwright/test"

const themeSpecs = ["**/themes.pw.ts", "**/themes-map.pw.ts"]

export default defineConfig({
  testDir: "./tests/browser",
  testMatch: "**/*.pw.ts",
  projects: [
    { name: "smoke", testIgnore: themeSpecs },
    { name: "themes", testMatch: themeSpecs },
  ],
  // Without it --shard splits by file, and banned-map.pw.ts alone fills a shard.
  fullyParallel: true,
  workers: 1,
  retries: 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [
    ["line"],
    ["html", { outputFolder: "smoke-artifacts/playwright-report", open: "never" }],
    // Feeds `node .github/scripts/smoke-shards.cjs durations`.
    ["json", { outputFile: "smoke-artifacts/results.json" }],
  ],
  outputDir: "smoke-artifacts/test-results",
  use: {
    serviceWorkers: "block",
    baseURL: process.env.SMOKE_BASE_URL ?? "http://127.0.0.1:8000",
    trace: "retain-on-failure",
  },
})
