import { expect, test } from "@playwright/test";
import { adminUsername, signInAsAdmin, signInForm, submitSignIn } from "./sign-in";

test("a wrong password is refused", async ({ page }) => {
  await submitSignIn(page, adminUsername, "not-the-password");
  await expect(signInForm(page).getByRole("status")).not.toBeEmpty();
  await expect(page.locator("#workspace-content")).toBeHidden();
});

test("the default Admin reaches the resolution finder", async ({ page }) => {
  await signInAsAdmin(page);
  await expect(page.getByRole("tab", { name: "Resolution finder" })).toHaveAttribute("aria-selected", "true");
  await expect(page.getByRole("tab", { name: "Users" })).toBeVisible();
});
