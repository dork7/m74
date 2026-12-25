// The Staging / Production switch in the header (mock data, throwaway settings files; no TAMM access).
import { writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";

const envDir = process.env.RULES_PORTAL_E2E_ENV_DIR;
// Loopback placeholders: nothing listens on port 9, and the checks below run in mock mode anyway.
const settings = (user) => `TAMM_BASE_URL=http://127.0.0.1:9/zho\nTAMM_USERNAME=${user}\nTAMM_PASSWORD=not-a-real-password\n`;
const missing = "Production settings missing: fill .env.production";
const ticket = "Please check PPSED-123456789";

test.describe.configure({ mode: "serial" });

test.beforeAll(() => {
  writeFileSync(join(envDir, ".env.staging"), settings("staging-e2e"));
  rmSync(join(envDir, ".env.production"), { force: true });
});

// Leave the shared server as the other specs expect it: staging, mock data on.
test.afterAll(async ({ request }) => {
  await request.post("/api/environment", { data: { environment: "staging" } });
  await request.post("/api/mode", { data: { mode: "mock" } });
});

async function setMock(page, on) {
  const toggle = page.locator("#mock-toggle");
  if ((await toggle.isChecked()) !== on) await toggle.click();
  await expect(toggle).toBeChecked({ checked: on });
  await expect(page.locator("#mock-banner")).toBeVisible({ visible: on });
}

test("starts on staging with no production badge", async ({ page }, testInfo) => {
  await page.goto("/#check");
  await setMock(page, false);
  await expect(page.getByRole("button", { name: "Staging" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("button", { name: "Production" })).toHaveAttribute("aria-pressed", "false");
  await expect(page.locator("#env-badge")).toBeHidden();
  await expect(page.locator("#production-banner")).toBeHidden();
  await expect(page.locator("#env-missing")).toBeHidden();
  await page.screenshot({ path: testInfo.outputPath("environment-staging.png") });
});

test("switching to production asks first; staying on staging changes nothing", async ({ page }, testInfo) => {
  await page.goto("/#check");
  await page.getByRole("button", { name: "Production" }).click();
  const dialog = page.getByRole("dialog", { name: "Switch to PRODUCTION?" });
  await expect(dialog).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("environment-confirm.png") });
  await dialog.getByRole("button", { name: "Stay on staging" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByRole("button", { name: "Staging" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#env-badge")).toBeHidden();
  expect((await (await page.request.get("/api/environment")).json()).environment).toBe("staging");
});

test("confirmed production shows the red badge and the missing-settings message", async ({ page }, testInfo) => {
  await page.goto("/#check");
  await setMock(page, false);
  await page.getByRole("button", { name: "Production" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Switch to production" }).click();
  await expect(page.getByRole("button", { name: "Production" })).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#env-badge")).toBeVisible();
  await expect(page.locator("#env-badge")).toHaveText("PRODUCTION");
  await expect(page.locator("#env-badge")).toHaveCSS("background-color", "rgb(179, 38, 30)");
  await expect(page.locator("#production-banner")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText(missing);
  await page.screenshot({ path: testInfo.outputPath("environment-production-missing.png") });

  // The choice is server-side: a reload keeps it.
  await page.reload();
  await expect(page.locator("#env-badge")).toBeVisible();
  await expect(page.getByRole("alert")).toContainText(missing);
});

test("filled production settings clear the message; checks record which environment answered", async ({ page }, testInfo) => {
  writeFileSync(join(envDir, ".env.production"), settings("production-e2e"));
  await page.goto("/#check");
  await expect(page.locator("#env-badge")).toBeVisible();
  await expect(page.locator("#env-missing")).toBeHidden();
  await expect(page.locator("#production-banner")).toBeVisible();
  // A real-mode check goes to production (nothing listens on the placeholder port) and says so.
  await page.locator("#ticket").fill(ticket);
  await page.getByRole("button", { name: "Check ticket" }).click();
  await expect(page.locator("#check-status")).toContainText("Done in");
  await expect(page.locator(".env-tag.production")).toHaveText("Answered by: PRODUCTION TAMM");
  await page.screenshot({ path: testInfo.outputPath("environment-production.png") });

  // Mock data overrides production: the result says mock, and the production banner steps aside.
  await setMock(page, true);
  await expect(page.locator("#production-banner")).toBeHidden();
  await expect(page.locator("#env-badge")).toBeVisible();
  await page.locator("#ticket").fill(ticket);
  await page.getByRole("button", { name: "Check ticket" }).click();
  await expect(page.locator("#check-status")).toContainText("Done in");
  await expect(page.locator(".mock-badge")).toBeVisible();
  const api = await (await page.request.post("/api/check", { data: { ticket } })).json();
  expect(api.environment).toBe("mock");

  // Back to staging needs no confirmation.
  await page.getByRole("button", { name: "Staging" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(page.locator("#env-badge")).toBeHidden();
  expect((await (await page.request.post("/api/check", { data: { ticket } })).json()).environment).toBe("mock");
});
