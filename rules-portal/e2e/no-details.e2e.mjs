// The built-in "No details to look up" rule on the Check and Rules tabs (mock data mode).
import { test, expect } from "@playwright/test";

const message = "Please provide permit information or Emirates ID to perform the complete analysis.";

async function checkTicket(page, ticket) {
  await page.goto("/#check");
  await page.locator("#ticket").fill(ticket);
  await page.getByRole("button", { name: "Check ticket" }).click();
  await expect(page.locator("#check-status")).toContainText("Done in");
}

test("a ticket with nothing to look up asks for permit information or Emirates ID", async ({ page }, testInfo) => {
  await checkTicket(page, "hello, my thing is not working");
  const verdict = page.locator(".verdict");
  await expect(verdict.getByRole("heading", { level: 2 })).toHaveText(message);
  await expect(verdict).toContainText("Built-in rule: No details to look up");
  await expect(page.getByText("No rule matched")).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("no-details-message.png"), fullPage: true });
});

test("the message is not shown when the ticket has an identifier or a recognised problem", async ({ page }) => {
  for (const ticket of ["hello, my thing is not working 784000000000001", "I cannot renew my permit"]) {
    await checkTicket(page, ticket);
    await expect(page.locator(".verdict")).toBeVisible();
    await expect(page.getByText(message)).toHaveCount(0);
  }
});

test("the Rules list shows the built-in rule last and read-only", async ({ page }, testInfo) => {
  await page.goto("/#rules");
  const items = page.locator("#rule-list > li");
  await expect(items.last()).toContainText("No details to look up");
  await expect(items.last().locator("input[type=checkbox]")).toHaveCount(0);
  await expect(items.last().getByRole("button", { name: "Move up" })).toHaveCount(0);
  await items.last().locator(".rule-pick").click();
  const editor = page.locator("#editor-pane");
  await expect(editor).toContainText(message);
  await expect(editor).toContainText("cannot be edited, turned off or deleted");
  await expect(editor.getByRole("button", { name: "Delete rule" })).toHaveCount(0);
  await page.screenshot({ path: testInfo.outputPath("no-details-rule.png") });
});
