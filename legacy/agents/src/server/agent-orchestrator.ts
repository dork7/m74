import type { AgentDefinition } from "./agent-definitions.ts";
import type { PermitAgentResult } from "./parking-permit-agent.ts";

export interface AgentRequest {
  issue: string;
  agentId?: string;
  emiratesId?: string;
  applicationId?: string;
}

type Store = { active(): AgentDefinition[] };
type Runner = { run(agent: AgentDefinition, input: AgentRequest): Promise<PermitAgentResult> };
const ignored = new Set(["the", "and", "for", "with", "this", "that", "agent", "user", "check", "will", "call", "data", "from",
  "can", "may", "how", "when", "does", "have", "been", "also", "about", "please", "what", "using", "used", "should", "whether"]);

function terms(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}]{3,}/gu) ?? []).filter((word) => !ignored.has(word)));
}

/** The main router chooses a configured specialist; its description selects the supported checks. */
export function createAgentOrchestrator(store: Store, runner: Runner) {
  function catalog() {
    return store.active().map(({ id, name, description, source, checks }) => ({ id, name, description, source, checks }));
  }

  function plan(issue: string, agentId?: string) {
    const agents = store.active();
    if (agentId) {
      const selected = agents.find((agent) => agent.id === agentId);
      return selected ? { status: "ready" as const, agent: selected } : { status: "needs_input" as const, answer: "Choose an active agent." };
    }
    const query = terms(issue);
    const scored = agents.map((agent) => ({ agent, score: [...terms(`${agent.name} ${agent.description}`)].filter((word) => query.has(word)).length }))
      .sort((a, b) => b.score - a.score);
    if (!scored[0]?.score) return { status: "needs_input" as const, answer: "No agent matched the issue. Choose an agent." };
    if (scored[1]?.score === scored[0].score) return { status: "needs_input" as const, answer: "Several agents match. Choose one." };
    return { status: "ready" as const, agent: scored[0].agent };
  }

  async function run(input: AgentRequest): Promise<PermitAgentResult> {
    const chosen = plan(input.issue, input.agentId);
    if (chosen.status === "needs_input") return { agentId: "", agent: "Main assistant", status: "needs_input",
      answer: chosen.answer, permits: [], checkedAt: new Date().toISOString() };
    return runner.run(chosen.agent, input);
  }

  function test(definition: Pick<AgentDefinition, "name" | "checks">, input: AgentRequest) {
    const sample = { id: "TEST", name: definition.name, checks: definition.checks } as AgentDefinition;
    return runner.run(sample, input);
  }

  return { catalog, plan, run, test };
}
