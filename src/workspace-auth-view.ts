import type { AuthApi, PortalRole, PortalUser, UsersApi } from "./auth";
import { applyInputLimits, inputLimits } from "./limits";

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

/**
 * Shows the sign-in form, or the change-password form for a temporary password, in place of
 * the workspace. Calls `onReady` once the user is signed in with a permanent password.
 */
export function mountWorkspaceGate(page: Document, auth: AuthApi, user: PortalUser | null, onReady: (user: PortalUser) => void) {
  const gate = page.querySelector<HTMLElement>("#workspace-gate")!;
  const content = page.querySelector<HTMLElement>("#workspace-content")!;
  const signIn = page.querySelector<HTMLFormElement>("#sign-in")!;
  const signInUser = page.querySelector<HTMLInputElement>("#sign-in-username")!;
  const signInPassword = page.querySelector<HTMLInputElement>("#sign-in-password")!;
  const signInSubmit = page.querySelector<HTMLButtonElement>("#sign-in-submit")!;
  const signInFeedback = page.querySelector<HTMLElement>("#sign-in-feedback")!;
  const change = page.querySelector<HTMLFormElement>("#change-password")!;
  const changeHint = page.querySelector<HTMLElement>("#change-password-hint")!;
  const changeUser = change.querySelector<HTMLInputElement>("input[name=username]")!;
  const current = page.querySelector<HTMLInputElement>("#current-password")!;
  const next = page.querySelector<HTMLInputElement>("#new-password")!;
  const confirm = page.querySelector<HTMLInputElement>("#confirm-password")!;
  const changeSubmit = page.querySelector<HTMLButtonElement>("#change-password-submit")!;
  const changeCancel = page.querySelector<HTMLButtonElement>("#change-password-cancel")!;
  const changeFeedback = page.querySelector<HTMLElement>("#change-password-feedback")!;
  applyInputLimits(page, {
    "sign-in-username": "username",
    "sign-in-password": "passwordMax",
    "current-password": "passwordMax",
    "new-password": "passwordMax",
    "confirm-password": "passwordMax",
  });
  for (const field of [next, confirm]) field.minLength = inputLimits.passwordMin;

  function show(form: "sign-in" | "change" | "none", voluntary = false) {
    gate.hidden = form === "none";
    content.hidden = form !== "none";
    signIn.hidden = form !== "sign-in";
    change.hidden = form !== "change";
    changeCancel.hidden = !voluntary;
    changeHint.textContent = voluntary
      ? "Enter your current password and choose a new one of at least 10 characters. Your other sessions are signed out."
      : "Your password is temporary. Choose a new one of at least 10 characters to continue.";
  }

  function requireChange(person: PortalUser, voluntary = false) {
    changeUser.value = person.username;
    change.reset();
    changeUser.value = person.username;
    changeFeedback.textContent = "";
    show("change", voluntary);
  }

  signIn.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!signInUser.value.trim() || !signInPassword.value) {
      signInFeedback.textContent = "Enter your username and password.";
      return;
    }
    signInSubmit.disabled = true;
    signInFeedback.textContent = "Signing in…";
    try {
      const person = await auth.signIn(signInUser.value.trim(), signInPassword.value);
      signInPassword.value = "";
      signInFeedback.textContent = "";
      if (person.mustChangePassword) requireChange(person);
      else onReady(person);
    } catch (error) {
      signInPassword.value = "";
      signInFeedback.textContent = message(error, "Sign-in is unavailable. Try again.");
      signInPassword.focus();
    } finally {
      signInSubmit.disabled = false;
    }
  });

  change.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (next.value !== confirm.value) {
      changeFeedback.textContent = "The new passwords don't match.";
      confirm.focus();
      return;
    }
    changeSubmit.disabled = true;
    changeFeedback.textContent = "Saving…";
    try {
      const person = await auth.changePassword(current.value, next.value);
      change.reset();
      const wasVoluntary = !changeCancel.hidden;
      show("none");
      if (wasVoluntary) page.querySelector<HTMLElement>("#account-notice")!.textContent = "Password changed.";
      else onReady(person);
    } catch (error) {
      changeFeedback.textContent = message(error, "The password could not be changed.");
    } finally {
      changeSubmit.disabled = false;
    }
  });

  changeCancel.addEventListener("click", () => {
    change.reset();
    show("none");
  });

  if (!user) show("sign-in");
  else if (user.mustChangePassword) requireChange(user);
  else show("none");

  return { changePassword: (person: PortalUser) => requireChange(person, true) };
}

/** Header area: who is signed in, change password, and sign out. */
export function mountAccount(page: Document, auth: AuthApi, user: PortalUser, onChangePassword: () => void, onSignedOut: () => void) {
  const account = page.querySelector<HTMLElement>("#account")!;
  const name = page.querySelector<HTMLElement>("#account-name")!;
  const signOut = page.querySelector<HTMLButtonElement>("#sign-out")!;
  const change = page.createElement("button");
  change.type = "button";
  change.textContent = "Change password";
  change.addEventListener("click", onChangePassword);
  signOut.before(change);
  name.textContent = `${user.displayName} (${user.username}) · ${user.role === "admin" ? "Admin" : "Agent"}`;
  account.hidden = false;
  signOut.addEventListener("click", async () => {
    signOut.disabled = true;
    try {
      await auth.signOut();
    } finally {
      onSignedOut();
    }
  });
}

/** Users tab, shown to admins only. */
export function mountUsers(workspace: HTMLElement, users: UsersApi, self: PortalUser) {
  const page = workspace.ownerDocument;
  const tab = workspace.querySelector<HTMLElement>("#tab-users")!;
  if (self.role !== "admin") return;
  tab.hidden = false;
  const list = workspace.querySelector<HTMLElement>("#user-list")!;
  const feedback = workspace.querySelector<HTMLElement>("#users-feedback")!;
  const form = workspace.querySelector<HTMLFormElement>("#user-create")!;
  const username = form.querySelector<HTMLInputElement>("#user-username")!;
  const displayName = form.querySelector<HTMLInputElement>("#user-display-name")!;
  const role = form.querySelector<HTMLSelectElement>("#user-role")!;
  const password = form.querySelector<HTMLInputElement>("#user-password")!;
  const submit = form.querySelector<HTMLButtonElement>("#user-create-submit")!;
  const createFeedback = form.querySelector<HTMLElement>("#user-create-feedback")!;
  applyInputLimits(workspace, { "user-username": "username", "user-display-name": "displayName", "user-password": "passwordMax" });
  password.minLength = inputLimits.passwordMin;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function button(label: string, onClick: () => void, aria?: string) {
    const node = element("button", label);
    node.type = "button";
    if (aria) node.setAttribute("aria-label", aria);
    node.addEventListener("click", onClick);
    return node;
  }

  /** A generated password is shown once, for the admin to hand over. */
  function showTemporary(target: HTMLElement, person: string, temporary: string) {
    target.replaceChildren(
      element("span", `Temporary password for ${person} (shown once; ${person} must change it at first sign-in): `),
      element("code", temporary, "temporary-password"),
    );
  }

  async function run(action: () => Promise<unknown>, done: string) {
    feedback.textContent = "Saving…";
    try {
      await action();
      feedback.textContent = done;
      await render();
    } catch (error) {
      feedback.textContent = message(error, "The change could not be saved.");
    }
  }

  async function render() {
    const people = await users.list();
    list.replaceChildren(...people.map((person) => {
      const card = element("article", undefined, "demo-record");
      const info = element("p", undefined, "record-info");
      info.append(
        element("strong", person.username, "classification"),
        element("span", person.role === "admin" ? "Admin" : "Agent", "status"),
      );
      if (person.disabled) info.append(element("span", "Disabled", "status inactive"));
      if (person.mustChangePassword) info.append(element("span", "Temporary password", "status inactive"));
      const details = element("dl");
      details.append(element("dt", "Display name"), element("dd", person.displayName));
      details.append(element("dt", "Added"), element("dd",
        `${new Date(person.createdAt).toLocaleString()}${person.createdBy ? ` by ${person.createdBy}` : " (default account)"}`));
      card.append(info, details);
      const isSelf = person.username.toLowerCase() === self.username.toLowerCase();
      const actions = element("div", undefined, "rule-actions user-actions");
      const result = element("p", undefined, "hint");
      result.setAttribute("role", "status");
      actions.append(button("Reset password", () => {
        feedback.textContent = "";
        void users.resetPassword(person.username)
          .then(({ temporaryPassword }) => showTemporary(result, person.username, temporaryPassword))
          .catch((error) => { result.textContent = message(error, "Could not reset the password."); });
      }, `Reset the password for ${person.username}`));
      if (!isSelf) {
        actions.append(
          button(person.disabled ? "Enable" : "Disable",
            () => void run(() => users.setDisabled(person.username, !person.disabled), `${person.username} ${person.disabled ? "enabled" : "disabled"}.`),
            `${person.disabled ? "Enable" : "Disable"} ${person.username}`),
          button(person.role === "admin" ? "Make agent" : "Make admin", () => {
            const next: PortalRole = person.role === "admin" ? "agent" : "admin";
            void run(() => users.setRole(person.username, next), `${person.username} is now ${next === "admin" ? "an admin" : "an agent"}.`);
          }, `Change the role of ${person.username}`),
        );
      }
      card.append(actions, result);
      return card;
    }));
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    submit.disabled = true;
    createFeedback.textContent = "Adding…";
    try {
      const { user, temporaryPassword } = await users.create({
        username: username.value.trim(),
        displayName: displayName.value.trim(),
        role: role.value as PortalRole,
        password: password.value || undefined,
      });
      form.reset();
      if (temporaryPassword) showTemporary(createFeedback, user.username, temporaryPassword);
      else createFeedback.textContent = `${user.username} added. They must choose a new password at first sign-in.`;
      await render();
    } catch (error) {
      createFeedback.textContent = message(error, "The user could not be added.");
    } finally {
      submit.disabled = false;
    }
  });

  void render().catch(() => {
    list.replaceChildren(element("p", "Users could not load. Reload the page to try again.", "hint"));
  });
}
