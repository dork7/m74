import "./style.css";
import type { ChatReply } from "./chat-providers";
import { mountPortal } from "./portal";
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
    requestJson<{ id: string; resolution: string; updatedAt: string | null }>("/api/resolutions", { action: "edit", id, resolution }),
  explain: (issue, referenceIds) =>
    requestJson<{ summary: string; model: string }>("/api/resolutions", { action: "explain", issue, referenceIds }),
};

mountPortal(document, {
  reply(message, profileId, provider) {
    return requestJson<ChatReply>("/api/chat", { message, sessionId, profileId, provider });
  },
}, rules, verification, resolutions);
