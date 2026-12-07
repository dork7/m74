import "./style.css";
import type { ChatReply } from "./chat-providers";
import type { AuthApi, PortalUser, UsersApi } from "./auth";
import { mountPortal } from "./portal";
import { mountAccount, mountUsers, mountWorkspaceGate } from "./workspace-auth-view";
import type { FindResult, ResolutionApi, ResolvedIssue } from "./resolution-finder";
import type { CorrectionExample, HumanReview, VerificationApi, VerificationHistory } from "./verification";
import type { DemoKnowledgeRule, DemoRuleFields, DemoRuleStore } from "./workspace-demo";

const sessionId = crypto.randomUUID();

async function requestJson<Result>(path: string, payload?: object): Promise<Result> {
  const response = await fetch(path, {
    redirect: "error",
    ...(payload ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    } : {}),
  });
  if (!response.ok) {
    const body = await response.json().catch(() => undefined);
    throw new Error(body?.error ?? "Local demo request unavailable");
  }
  return response.json();
}

const rules: DemoRuleStore = {
  async list() {
    const result = await requestJson<{ rules: DemoKnowledgeRule[] }>("/api/demo-rules");
    return result.rules;
  },
  async create(fields: DemoRuleFields) {
    const result = await requestJson<{ id: string }>("/api/demo-rules", { action: "create", fields });
    return result.id;
  },
  async edit(id, fields) {
    await requestJson("/api/demo-rules", { action: "edit", id, fields });
  },
  async deactivate(id) {
    await requestJson("/api/demo-rules", { action: "deactivate", id });
  },
};

const verification: VerificationApi = {
  list: () => requestJson<VerificationHistory>("/api/demo-verification"),
  record: (receipt, proof, action) => requestJson<HumanReview | CorrectionExample>("/api/demo-verification", {
    ...action, receipt, proof, sessionId,
  }),
};

const resolutions: ResolutionApi = {
  list: () => requestJson<{ issues: ResolvedIssue[]; services: string[] }>("/api/resolutions"),
  find: (issue, service) => requestJson<FindResult>("/api/resolutions", { action: "find", issue, service }),
  add: (entry) => requestJson<{ id: string }>("/api/resolutions", { action: "add", ...entry }),
  async deactivate(id) {
    await requestJson("/api/resolutions", { action: "deactivate", id });
  },
  editResolution: (id, resolution) =>
    requestJson<{ id: string; resolution: string; updatedAt: string | null; updatedBy: string | null }>("/api/resolutions", { action: "edit", id, resolution }),
  explain: (issue, referenceIds) =>
    requestJson<{ summary: string; model: string }>("/api/resolutions", { action: "explain", issue, referenceIds }),
};

const auth: AuthApi = {
  current: () => requestJson<{ user: PortalUser | null }>("/api/auth").then(({ user }) => user),
  signIn: (username, password) =>
    requestJson<{ user: PortalUser }>("/api/auth", { action: "signIn", username, password }).then(({ user }) => user),
  async signOut() {
    await requestJson("/api/auth", { action: "signOut" });
  },
  changePassword: (currentPassword, newPassword) =>
    requestJson<{ user: PortalUser }>("/api/auth", { action: "changePassword", currentPassword, newPassword }).then(({ user }) => user),
};

const users: UsersApi = {
  list: () => requestJson<{ users: PortalUser[] }>("/api/users").then((result) => result.users),
  create: (user) => requestJson("/api/users", { action: "create", ...user }),
  resetPassword: (username) => requestJson("/api/users", { action: "resetPassword", username }),
  setDisabled: (username, disabled) => requestJson("/api/users", { action: "setDisabled", username, disabled }),
  setRole: (username, role) => requestJson("/api/users", { action: "setRole", username, role }),
};

const support = {
  reply(message: string, profileId: string | undefined, provider: string) {
    return requestJson<ChatReply>("/api/chat", { message, sessionId, profileId, provider });
  },
};

// Reloading after sign-in or sign-out mounts the workspace from a clean state.
const reload = () => window.location.reload();
const user = await auth.current().catch(() => null);
const signedIn = Boolean(user && !user.mustChangePassword);
mountPortal(document, support, rules, verification, resolutions, { signedOut: !signedIn });
const gate = mountWorkspaceGate(document, auth, user, reload);
if (user && signedIn) {
  mountAccount(document, auth, user, () => gate.changePassword(user), reload);
  mountUsers(document.querySelector<HTMLElement>("#workspace")!, users, user);
}
