import { expect, test } from "@playwright/test";
import { signInAsAdmin } from "./sign-in";

// Waits for the local model: a 14B model can take a minute or two on its first load.
const localModelTimeoutMs = 4 * 60_000;

const firstIssue = "Incident created from Case: CD0878112. The customer cannot upload the medical report " +
  "when renewing the parking permit for people of determination. The upload button stays grey after choosing the PDF.";
// The same problem written differently: it shares the topic (a document upload) but little of the wording.
const rewordedIssue = "Customer says the attach button is disabled when adding the medical report PDF " +
  "while trying to renew the PoD parking permit.";
const storedResolution = "Ask the customer to reduce the medical report PDF below 5 MB and retry in a desktop browser.";

test.describe.configure({ mode: "serial" });

test.beforeEach(async ({ page }) => {
  await signInAsAdmin(page);
});

test("an unmatched issue can be saved with its resolution", async ({ page }) => {
  await page.getByLabel("Customer issue").fill(firstIssue);
  await page.getByRole("button", { name: "Find resolution" }).click();
  await expect(page.getByRole("heading", { name: "No confident resolution found" })).toBeVisible();

  await page.getByLabel("Resolution", { exact: true }).fill(storedResolution);
  await page.getByRole("button", { name: "Save resolution" }).click();
  await expect(page.locator("#finder-feedback")).toContainText(/Saved as RES-\d+/);
});

test("a reworded issue finds the saved resolution through local embeddings and the AI fit check", async ({ page }) => {
  await page.getByLabel("Customer issue").fill(rewordedIssue);
  await page.getByRole("button", { name: "Find resolution" }).click();

  await expect(page.locator("#finder-mode")).toHaveText("Meaning + key terms", { timeout: localModelTimeoutMs });
  await expect(page.getByRole("heading", { name: "Suggested resolution" })).toBeVisible();
  const card = page.locator(".suggestion-card").first();
  await expect(card).toContainText(storedResolution);
  await expect(card.locator(".ai-fit")).toContainText(/^AI check \(.+\): (Fits|Doesn't fit|Unclear)\./, { timeout: localModelTimeoutMs });
});

test("the local AI explains why a past issue matches", async ({ page }) => {
  await page.getByLabel("Customer issue").fill(firstIssue);
  await page.getByRole("button", { name: "Find resolution" }).click();
  await page.getByRole("button", { name: "Explain with local AI" }).click();

  const summary = page.locator(".ai-summary");
  await expect(summary).toContainText("AI-written summary", { timeout: localModelTimeoutMs });
  await expect(summary).toContainText(/RES-\d+/);
});
