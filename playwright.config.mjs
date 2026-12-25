// End-to-end tests against the real dev server and the local Ollama models on 127.0.0.1.
// Run with `npm run test:e2e`. Needs `ollama serve` with the embedding and summary models pulled.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const e2ePort = 5199;
const baseURL = `http://127.0.0.1:${e2ePort}`;
const serverStartTimeoutMs = 60_000;
// A 14B model reading an issue, including its first load into memory.
const testTimeoutMs = 5 * 60_000;
const expectTimeoutMs = 10_000;
// `npm run test:e2e:show` slows each browser action down so a person can follow the run.
const showSlowMoMs = 600;
const showing = Boolean(process.env.PORTAL_E2E_SHOW);

// Workers re-evaluate this file, so the data directory is created once and passed on through the environment.
process.env.PORTAL_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "portal-e2e-"));

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.ts",
  globalSetup: "./e2e/global-setup.mjs",
  globalTeardown: "./e2e/global-teardown.mjs",
  // The specs share one portal and its data, and the local model handles one request at a time.
  fullyParallel: false,
  workers: 1,
  timeout: testTimeoutMs,
  expect: { timeout: expectTimeoutMs },
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"], ["html", { open: "never", outputFolder: "playwright-report" }]],
  outputDir: "test-results",
  use: {
    baseURL,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
    video: showing ? "on" : "retain-on-failure",
    launchOptions: { slowMo: showing ? showSlowMoMs : 0 },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: `npx vite --host 127.0.0.1 --port ${e2ePort} --strictPort`,
    url: baseURL,
    // Always a fresh server: reusing a running dev server would use its real .local-data.
    reuseExistingServer: false,
    timeout: serverStartTimeoutMs,
    env: {
      PORTAL_DATA_DIR: process.env.PORTAL_E2E_DATA_DIR,
      PORTAL_ADMIN_PASSWORD: "admin123",
    },
  },
});
