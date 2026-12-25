// Rules portal end-to-end tests: a fresh rules portal in mock data mode with a throwaway rules store.
// Run with `npm run test:e2e:rules-portal`. No TAMM access or local model needed.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

const e2ePort = 5191;
const baseURL = `http://127.0.0.1:${e2ePort}`;
const serverStartTimeoutMs = 30_000;

// Workers re-evaluate this file, so the data directory is created once and passed on through the environment.
process.env.RULES_PORTAL_E2E_DATA_DIR ??= mkdtempSync(join(tmpdir(), "rules-portal-e2e-"));

export default defineConfig({
  testDir: "e2e",
  testMatch: "**/*.e2e.mjs",
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: [["list"]],
  outputDir: "../test-results/rules-portal",
  use: { baseURL, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "node rules-portal/server.mjs",
    cwd: "..",
    url: `${baseURL}/api/mode`,
    // Always a fresh server: reusing a running rules portal would use its real rules store and mode.
    reuseExistingServer: false,
    timeout: serverStartTimeoutMs,
    env: { RULES_PORTAL_MOCK: "1", RULES_PORTAL_PORT: String(e2ePort), RULES_PORTAL_DATA_DIR: process.env.RULES_PORTAL_E2E_DATA_DIR },
  },
});
