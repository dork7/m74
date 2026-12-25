// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { AgentApi, AgentDefinitionApi, AgentResult } from "../src/agents";
import { mountAgents } from "../src/workspace-agents-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const sample: AgentResult = { agentId: "AGENT-0001", agent: "PoD parking permit agent", status: "completed",
  answer: "PPOD-202600001: The permit expired. It is editable.", permits: [{ applicationId: "PPOD-202600001", checks: [
    { check: "permitExpired", outcome: "expired", answer: "The permit expired.", evidence: [{ source: "parking permit", field: "expiryDate", value: "2025-01-01" }] },
    { check: "permitEditable", outcome: "editable", answer: "It is editable.", evidence: [{ source: "parking permit", field: "isEditable", value: "true" }] },
  ] }], checkedAt: "2026-12-08T08:00:00Z" };

function api(): AgentApi {
  return { catalog: vi.fn().mockResolvedValue({ agents: [] }), plan: vi.fn().mockResolvedValue({ status: "ready", agentId: sample.agentId, agent: sample.agent }),
    run: vi.fn().mockResolvedValue(sample), test: vi.fn().mockResolvedValue({ ...sample, agentId: "TEST" }) };
}

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace").hidden = false;
});

it("animates the named agent FAB and shows both returned checks", async () => {
  let resolve!: (value: AgentResult) => void;
  const service = api();
  service.run = vi.fn(() => new Promise<AgentResult>((done) => { resolve = done; }));
  const pending = mountAgents($("#workspace"), service).run({ issue: "Is my parking permit expired?", applicationId: "PPOD-202600001" });
  await vi.waitFor(() => expect($("#agent-fabs .agent-fab").textContent).toContain(sample.agent));
  const fab = $<HTMLButtonElement>("#agent-fabs .agent-fab");
  expect(fab.classList.contains("agent-fab-enter")).toBe(true);
  expect(fab.style.getPropertyValue("--agent-enter-distance")).toMatch(/px$/);
  resolve(sample);
  await pending;
  expect(fab.textContent).toContain("Result ready");
  expect(fab.querySelector<HTMLElement>(".permit-fab-spinner")?.hidden).toBe(true);
  expect($("#agent-results").textContent).toContain("Editability");
  fab.click();
  expect($("#agent-sheet-body").textContent).toContain("The permit expired.");
});

it("tests an unsaved description by calling the API with the supplied application ID", async () => {
  const service = api();
  const definitions: AgentDefinitionApi = { list: vi.fn().mockResolvedValue({ agents: [] }), add: vi.fn(), edit: vi.fn(), deactivate: vi.fn() };
  mountAgents($("#workspace"), service, definitions);
  $<HTMLInputElement>("#agent-definition-name").value = sample.agent;
  $<HTMLTextAreaElement>("#agent-definition-description").value = "Check whether the parking permit expired and is editable.";
  $<HTMLInputElement>("#agent-definition-application-id").value = "PPOD-202600001";
  $<HTMLButtonElement>("#agent-definition-test").click();
  await vi.waitFor(() => expect(service.test).toHaveBeenCalled());
  expect(service.test).toHaveBeenCalledWith({ issue: "", name: sample.agent,
    description: "Check whether the parking permit expired and is editable.", applicationId: "PPOD-202600001" });
  await vi.waitFor(() => expect($("#agent-definition-test-result").textContent).toContain("Editability"));
});

it("skips entrance animation for reduced motion", async () => {
  const previous = window.matchMedia;
  window.matchMedia = vi.fn().mockReturnValue({ matches: true }) as typeof window.matchMedia;
  try {
    await mountAgents($("#workspace"), api()).run({ issue: "parking permit expired", applicationId: "PPOD-202600001" });
    expect($("#agent-fabs .agent-fab").classList.contains("agent-fab-enter")).toBe(false);
  } finally { window.matchMedia = previous; }
});
