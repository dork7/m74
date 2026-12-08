export type AgentCheck = "permitExpired" | "permitEditable";

export interface AgentDefinition {
  id: string;
  name: string;
  description: string;
  source: "parking-permit";
  checks: AgentCheck[];
  active: boolean;
  createdAt: string;
  createdBy: string;
  updatedAt: string | null;
  updatedBy: string | null;
}

export interface AgentPlan {
  status: "ready" | "needs_input";
  agentId?: string;
  agent?: string;
  checks?: AgentCheck[];
  answer?: string;
}

export interface AgentResult {
  agentId: string;
  agent: string;
  status: "completed" | "needs_input" | "unavailable";
  answer: string;
  permits: Array<{ applicationId: string; checks: Array<{
    check: AgentCheck;
    outcome: string;
    answer: string;
    evidence: Array<{ source: string; field: string; value: string }>;
  }> }>;
  checkedAt: string;
}

export interface AgentInput {
  issue: string;
  agentId?: string;
  emiratesId?: string;
  applicationId?: string;
}

export interface AgentApi {
  catalog(): Promise<{ agents: AgentDefinition[] }>;
  plan(input: AgentInput): Promise<AgentPlan>;
  run(input: AgentInput): Promise<AgentResult>;
  test(input: AgentInput & { name: string; description: string }): Promise<AgentResult>;
}

export interface AgentDefinitionApi {
  list(): Promise<{ agents: AgentDefinition[] }>;
  add(input: { name: string; description: string }): Promise<AgentDefinition>;
  edit(id: string, input: { name: string; description: string }): Promise<AgentDefinition>;
  deactivate(id: string): Promise<AgentDefinition>;
}
