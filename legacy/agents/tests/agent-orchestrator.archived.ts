import { expect, it, vi } from "vitest";
import { createAgentOrchestrator } from "../src/server/agent-orchestrator";
import type { AgentDefinition } from "../src/server/agent-definitions";

const definition: AgentDefinition = {
  id: "AGENT-0001", name: "PoD parking permit agent",
  description: "Check if the parking permit is expired and if it can be edited or modified.",
  source: "parking-permit", checks: ["permitExpired", "permitEditable"], active: true,
  createdAt: "2026-12-08T00:00:00Z", createdBy: "Admin", updatedAt: null, updatedBy: null,
};

it("routes a matching issue to the configured agent and asks when none matches", async () => {
  const runner = { run: vi.fn().mockResolvedValue({ agentId: definition.id, agent: definition.name, status: "completed", answer: "Done", permits: [], checkedAt: "2026-12-08T00:00:00Z" }) };
  const service = createAgentOrchestrator({ active: () => [definition] }, runner);
  expect(service.catalog()[0]).toMatchObject({ name: definition.name, checks: ["permitExpired", "permitEditable"] });
  expect(service.plan("Is my parking permit expired?")).toMatchObject({ status: "ready", agent: { id: definition.id } });
  expect(service.plan("Unrelated issue").status).toBe("needs_input");
  expect((await service.run({ issue: "Unrelated issue" })).status).toBe("needs_input");
  await service.run({ issue: "Is my permit expired?", agentId: definition.id });
  expect(runner.run).toHaveBeenCalledWith(definition, { issue: "Is my permit expired?", agentId: definition.id });
});
