// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { formatDateTime, missingDate } from "../src/format-date";
import type { AuthApi, PortalUser, UsersApi } from "../src/auth";
import { mountAccount, mountUsers, mountWorkspaceGate } from "../src/workspace-auth-view";

const person = (overrides: Partial<PortalUser> = {}): PortalUser => ({
  username: "Admin",
  displayName: "Administrator",
  role: "admin",
  mustChangePassword: false,
  disabled: false,
  createdAt: "2026-12-07T08:00:00.000Z",
  createdBy: null,
  ...overrides,
});

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let auth: { [K in keyof AuthApi]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace").hidden = false;
  auth = {
    current: vi.fn(),
    signIn: vi.fn(async () => person({ mustChangePassword: true })),
    signOut: vi.fn(async () => undefined),
    changePassword: vi.fn(async () => person()),
  };
});

it("shows only the sign-in form when signed out, then asks for a new password after a temporary one", async () => {
  const ready = vi.fn();
  mountWorkspaceGate(document, auth as unknown as AuthApi, null, ready);
  expect($("#sign-in").hidden).toBe(false);
  expect($("#workspace-content").hidden).toBe(true);

  $<HTMLInputElement>("#sign-in-username").value = "Admin";
  $<HTMLInputElement>("#sign-in-password").value = "temporary-password";
  $<HTMLButtonElement>("#sign-in-submit").click();
  await vi.waitFor(() => expect($("#change-password").hidden).toBe(false));
  expect(auth.signIn).toHaveBeenCalledWith("Admin", "temporary-password");
  expect($<HTMLInputElement>("#sign-in-password").value).toBe("");
  expect($("#change-password-cancel").hidden).toBe(true);

  $<HTMLInputElement>("#current-password").value = "temporary-password";
  $<HTMLInputElement>("#new-password").value = "a-new-password";
  $<HTMLInputElement>("#confirm-password").value = "a-different-one";
  $<HTMLButtonElement>("#change-password-submit").click();
  expect($("#change-password-feedback").textContent).toContain("don't match");
  expect(auth.changePassword).not.toHaveBeenCalled();

  $<HTMLInputElement>("#confirm-password").value = "a-new-password";
  $<HTMLButtonElement>("#change-password-submit").click();
  await vi.waitFor(() => expect(ready).toHaveBeenCalledWith(person()));
  expect(auth.changePassword).toHaveBeenCalledWith("temporary-password", "a-new-password");
});

it("shows the sign-in error and clears the password", async () => {
  auth.signIn.mockRejectedValue(new Error("Incorrect username or password."));
  mountWorkspaceGate(document, auth as unknown as AuthApi, null, vi.fn());
  $<HTMLInputElement>("#sign-in-username").value = "Admin";
  $<HTMLInputElement>("#sign-in-password").value = "wrong";
  $<HTMLButtonElement>("#sign-in-submit").click();
  await vi.waitFor(() => expect($("#sign-in-feedback").textContent).toBe("Incorrect username or password."));
  expect($<HTMLInputElement>("#sign-in-password").value).toBe("");
});

it("shows the workspace and account controls when signed in", async () => {
  const user = person();
  const onSignedOut = vi.fn();
  const gate = mountWorkspaceGate(document, auth as unknown as AuthApi, user, vi.fn());
  mountAccount(document, auth as unknown as AuthApi, user, () => gate.changePassword(user), onSignedOut);
  expect($("#workspace-content").hidden).toBe(false);
  expect($("#account").hidden).toBe(false);
  expect($("#account-name").textContent).toBe("Administrator (Admin) · Admin");

  [...$("#account").querySelectorAll("button")].find((b) => b.textContent === "Change password")!.click();
  expect($("#change-password").hidden).toBe(false);
  expect($("#change-password-cancel").hidden).toBe(false);
  $<HTMLButtonElement>("#change-password-cancel").click();
  expect($("#workspace-content").hidden).toBe(false);

  $<HTMLButtonElement>("#sign-out").click();
  await vi.waitFor(() => expect(onSignedOut).toHaveBeenCalled());
  expect(auth.signOut).toHaveBeenCalled();
});

it("shows the Users tab only to admins and hands over a generated password once", async () => {
  const users = {
    list: vi.fn(async () => [person(), person({ username: "sara.k", displayName: "Sara K", role: "agent", createdBy: "Admin" })]),
    create: vi.fn(async () => ({ user: person({ username: "omar", role: "agent" }), temporaryPassword: "generated-temp-1" })),
    resetPassword: vi.fn(async () => ({ user: person({ username: "sara.k" }), temporaryPassword: "generated-temp-2" })),
    setDisabled: vi.fn(async () => person()),
    setRole: vi.fn(async () => person()),
  };
  mountUsers($("#workspace"), users as unknown as UsersApi, person({ role: "agent", username: "sara.k" }));
  expect($("#tab-users").hidden).toBe(true);
  expect(users.list).not.toHaveBeenCalled();

  mountUsers($("#workspace"), users as unknown as UsersApi, person());
  expect($("#tab-users").hidden).toBe(false);
  await vi.waitFor(() => expect($("#user-list").textContent).toContain("Sara K"));
  expect($("#user-list").textContent).toContain(`Added${formatDateTime(person().createdAt)} (default account)`);
  expect($("[aria-label='Disable Admin']", )).toBeNull();
  expect(document.querySelector("[aria-label='Disable sara.k']")).not.toBeNull();

  $<HTMLInputElement>("#user-username").value = "omar";
  $<HTMLInputElement>("#user-display-name").value = "Omar";
  $<HTMLButtonElement>("#user-create-submit").click();
  await vi.waitFor(() => expect($("#user-create-feedback").textContent).toContain("generated-temp-1"));
  expect(users.create).toHaveBeenCalledWith({ username: "omar", displayName: "Omar", role: "agent", password: undefined });

  $<HTMLButtonElement>("[aria-label='Reset the password for sara.k']").click();
  await vi.waitFor(() => expect($("#user-list").textContent).toContain("generated-temp-2"));
});

it("sets the sign-in and user form limits from the shared input limits", async () => {
  const { inputLimits } = await import("../src/limits");
  mountWorkspaceGate(document, auth as unknown as AuthApi, null, vi.fn());
  expect($<HTMLInputElement>("#sign-in-password").maxLength).toBe(inputLimits.passwordMax);
  expect($<HTMLInputElement>("#new-password").minLength).toBe(inputLimits.passwordMin);
});

it("lists users whose added date is missing or unreadable with a dash", async () => {
  const users = {
    list: vi.fn(async () => [
      person(),
      person({ username: "sara.k", createdAt: "not a date", createdBy: "Admin" }),
      person({ username: "omar", createdAt: "" }),
      person({ username: "lina", createdAt: null as unknown as string }),
    ]),
  };
  mountUsers($("#workspace"), users as unknown as UsersApi, person());
  await vi.waitFor(() => expect($("#user-list").querySelectorAll("article")).toHaveLength(4));
  const added = [...$("#user-list").querySelectorAll("article")].map((card) => card.querySelector("dd:nth-of-type(2)")?.textContent);
  expect(added).toEqual([
    `${formatDateTime(person().createdAt)} (default account)`, `${missingDate} by Admin`, `${missingDate} (default account)`, `${missingDate} (default account)`,
  ]);
});
