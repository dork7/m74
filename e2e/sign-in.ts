import { expect, type Page } from "@playwright/test";

export const adminUsername = "Admin";
export const adminPassword = "admin123";

/** The sign-in form: the Users tab has its own Username field, so fields are found inside this form. */
export const signInForm = (page: Page) => page.getByRole("form", { name: "Sign in" });

/** Opens Agent workspace and submits the sign-in form. */
export async function submitSignIn(page: Page, username: string, password: string) {
  await page.goto("/#workspace");
  const form = signInForm(page);
  await form.getByLabel("Username").fill(username);
  await form.getByLabel("Password").fill(password);
  await form.getByRole("button", { name: "Sign in" }).click();
}

/** Signs in as the default Admin of the fresh e2e data directory. */
export async function signInAsAdmin(page: Page) {
  await submitSignIn(page, adminUsername, adminPassword);
  await expect(page.getByRole("tab", { name: "Resolution finder" })).toBeVisible();
}
