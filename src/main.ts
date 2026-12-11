import "./style.css";
import type { ChatReply } from "./chat-providers";
import type { AuthApi, PortalUser, UsersApi } from "./auth";
import type { PermitApi } from "./permits";
import { mountPortal } from "./portal";
import { mountAccount, mountUsers, mountWorkspaceGate } from "./workspace-auth-view";
import type { FindResult, FitCheck, ResolutionApi, ResolvedIssue } from "./resolution-finder";
import type { Rule, RuleApi, RuleCheck } from "./rules";
import { mountRules } from "./workspace-rules-view";
import { mountRuleChecks } from "./workspace-rule-checks-view";
import { mountResolutionImport, type ResolutionImportApi, type SourceResolution } from "./workspace-resolution-import-view";
import type { ImportPreview } from "./server/resolution-import";
import type { SuggestedWording } from "./wording-assist";

// Identifies this page session to the chat API for Emirates ID masking tokens.
const sessionId = crypto.randomUUID();

/** Every portal API answers { success: true, data } or { success: false, error }. */
type ApiEnvelope<Result> = { success: true; data: Result } | { success: false; error: string; code?: string };

async function requestJson<Result>(path: string, payload?: object): Promise<Result> {
  const response = await fetch(path, {
    redirect: "error",
    ...(payload ? {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    } : {}),
  });
  const envelope = await response.json().catch(() => undefined) as ApiEnvelope<Result> | undefined;
  if (!response.ok || !envelope?.success) {
    throw new Error(envelope && !envelope.success ? envelope.error : "Local demo request unavailable");
  }
  return envelope.data;
}

const resolutions: ResolutionApi = {
  list: () => requestJson<{ issues: ResolvedIssue[]; services: string[] }>("/api/resolutions"),
  find: (issue, service) => requestJson<FindResult>("/api/resolutions", { action: "find", issue, service }),
  add: (entry) => requestJson<{ id: string }>("/api/resolutions", { action: "add", ...entry }),
  async deactivate(id) {
    await requestJson("/api/resolutions", { action: "deactivate", id });
  },
  editResolution: (id, resolution) =>
    requestJson<{ id: string; resolution: string; updatedAt: string | null; updatedBy: string | null }>("/api/resolutions", { action: "edit", id, resolution }),
  checkFit: (issue, id) => requestJson<FitCheck>("/api/resolutions", { action: "checkFit", issue, id }),
  explain: (issue, referenceIds) =>
    requestJson<{ summary: string; model: string }>("/api/resolutions", { action: "explain", issue, referenceIds }),
  suggestWording: (text) => requestJson<SuggestedWording>("/api/resolutions", { action: "suggestWording", text }),
};

const permits: PermitApi = {
  lookupIssue: (issue) => requestJson("/api/permits", { action: "lookupIssue", issue }),
};

const rules: RuleApi = {
  list: () => requestJson<{ rules: Rule[] }>("/api/rules"),
  add: (rule) => requestJson<{ id: string }>("/api/rules", { action: "add", ...rule }),
  edit: (id, rule) => requestJson<Rule>("/api/rules", { action: "edit", id, ...rule }),
  async deactivate(id) {
    await requestJson("/api/rules", { action: "deactivate", id });
  },
  check: (issue, ruleId, records) => requestJson<RuleCheck>("/api/rules", { action: "check", issue, ruleId, records }),
  test: (input) => requestJson<RuleCheck & { records: number }>("/api/rules", { action: "test", ...input }),
  translate: (input) => requestJson("/api/rules", { action: "translate", ...input }),
  rephraseDescription: (description) => requestJson<{ description: string; model: string }>("/api/rules", { action: "rephraseDescription", description }),
};

const resolutionImport: ResolutionImportApi = {
  list: () => requestJson<{ resolutions: SourceResolution[] }>("/api/source-resolutions"),
  preview: (text) => requestJson<ImportPreview>("/api/source-resolutions", { action: "preview", text }),
  save: (text, excluded) => requestJson<{ ids: string[] }>("/api/source-resolutions", { action: "save", text, excluded }),
  async deactivate(id) { await requestJson("/api/source-resolutions", { action: "deactivate", id }); },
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
mountPortal(document, support, resolutions, { signedOut: !signedIn, permits, rules });
const gate = mountWorkspaceGate(document, auth, user, reload);
if (user && signedIn) {
  mountAccount(document, auth, user, () => gate.changePassword(user), reload);
  mountUsers(document.querySelector<HTMLElement>("#workspace")!, users, user);
  mountRules(document.querySelector<HTMLElement>("#workspace")!, rules);
  mountRuleChecks(document.querySelector<HTMLElement>("#workspace")!, rules, permits);
  mountResolutionImport(document.querySelector<HTMLElement>("#workspace")!, resolutionImport);
}
