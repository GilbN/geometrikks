import { defineConfig } from "@playwright/test"
import { GPU_ARGS } from "./tests/screenshots/clips/gpu"

const output = process.env.SHOTS_OUTPUT
if (!output || !process.env.SHOTS_PLAN)
  throw new Error("run through uv run python -m tests.screenshots")

const SOFTWARE_ARGS = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"]

export default defineConfig({
  testDir: "./tests/screenshots",
  testMatch: ["**/*.shots.ts", "**/*.clips.ts"],
  workers: 1,
  retries: 1,
  timeout: 120_000,
  reporter: [["line"]],
  outputDir: output,
  use: {
    serviceWorkers: "block",
    // The clips spec always takes the GPU; the stills take it when the run sets SHOTS_GPU.
    launchOptions: { args: process.env.SHOTS_GPU === "1" ? GPU_ARGS : SOFTWARE_ARGS },
  },
})
