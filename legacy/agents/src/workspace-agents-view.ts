import { elementFactory } from "./dom";
import { applyInputLimits } from "./limits";
import type { AgentApi, AgentDefinition, AgentDefinitionApi, AgentInput, AgentResult } from "./agents";

export function mountAgents(workspace: HTMLElement, api: AgentApi, definitions?: AgentDefinitionApi) {
  const page = workspace.ownerDocument;
  const view = page.defaultView!;
  const element = elementFactory(page);
  const form = workspace.querySelector<HTMLFormElement>("#agent-form")!;
  const issue = workspace.querySelector<HTMLTextAreaElement>("#agent-issue")!;
  const choice = workspace.querySelector<HTMLSelectElement>("#agent-choice")!;
  const emiratesId = workspace.querySelector<HTMLInputElement>("#agent-emirates-id")!;
  const applicationId = workspace.querySelector<HTMLInputElement>("#agent-application-id")!;
  const feedback = workspace.querySelector<HTMLElement>("#agent-feedback")!;
  const results = workspace.querySelector<HTMLElement>("#agent-results")!;
  const fabGroup = workspace.querySelector<HTMLElement>("#agent-fabs")!;
  const sheet = workspace.querySelector<HTMLDialogElement>("#agent-sheet")!;
  const sheetBody = workspace.querySelector<HTMLElement>("#agent-sheet-body")!;
  applyInputLimits(workspace, { "agent-issue": "issue" });

  function openSheet(body: HTMLElement) {
    sheetBody.replaceChildren(body.cloneNode(true));
    if (typeof sheet.showModal === "function") sheet.showModal();
    else sheet.setAttribute("open", "");
  }

  function resultCard(result: AgentResult) {
    const card = element("article", undefined, "demo-record");
    card.append(element("h3", `${result.agent} · ${result.status.replaceAll("_", " ")}`), element("p", result.answer));
    for (const permit of result.permits) {
      const group = element("section", undefined, "agent-permit-result");
      group.append(element("h4", `Application ${permit.applicationId}`));
      for (const check of permit.checks) {
        group.append(element("p", `${check.check === "permitExpired" ? "Expiry" : "Editability"}: ${check.answer}`));
        if (check.evidence.length) {
          const evidence = element("dl");
          for (const item of check.evidence) evidence.append(element("dt", `${item.source} · ${item.field}`), element("dd", item.value));
          group.append(evidence);
        }
      }
      card.append(group);
    }
    card.append(element("p", `Checked ${new Date(result.checkedAt).toLocaleString("en-GB")}`, "attribution"));
    return card;
  }

  function enterFromBottom(button: HTMLButtonElement) {
    if (view.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const target = button.getBoundingClientRect();
    if (target.top < 0 || target.top >= view.innerHeight) return;
    button.style.setProperty("--agent-enter-distance", `${Math.max(0, view.innerHeight - target.top + target.height)}px`);
    button.classList.add("agent-fab-enter");
    view.setTimeout(() => button.classList.remove("agent-fab-enter"), 550);
  }

  function runningFab(name: string) {
    fabGroup.hidden = false;
    const button = element("button", undefined, "permit-fab agent-fab") as HTMLButtonElement;
    button.type = "button";
    const label = element("span", "Checking permit…", "permit-fab-label");
    const text = element("span", undefined, "permit-fab-text");
    text.append(element("span", name, "permit-fab-caption"), label);
    const spinner = element("span", undefined, "permit-fab-spinner");
    button.append(spinner, text);
    button.setAttribute("aria-label", `${name} · Checking permit`);
    let ownResult: HTMLElement | null = null;
    button.addEventListener("click", () => openSheet(ownResult ?? element("p", `${name} is still running.`)));
    fabGroup.append(button);
    enterFromBottom(button);
    return { finish(status: string, card: HTMLElement) {
      ownResult = card;
      spinner.hidden = true;
      label.textContent = status;
      button.setAttribute("aria-label", `${name} · ${status}`);
    } };
  }

  async function execute(name: string, request: () => Promise<AgentResult>, target: HTMLElement, message: HTMLElement) {
    const fab = runningFab(name);
    message.textContent = `${name} is running…`;
    try {
      const result = await request();
      const card = resultCard(result);
      if (result.status === "needs_input") {
        const edit = element("button", "Edit request") as HTMLButtonElement;
        edit.type = "button";
        edit.addEventListener("click", () => { workspace.querySelector<HTMLButtonElement>("#tab-agents")!.click(); issue.focus(); });
        card.append(edit);
      }
      if (target.firstElementChild?.classList.contains("hint")) target.replaceChildren();
      target.prepend(card);
      fab.finish(result.status === "completed" ? "Result ready" : result.status === "needs_input" ? "Needs information" : "Unavailable", card);
      message.textContent = result.answer;
      return result;
    } catch (error) {
      const card = element("p", error instanceof Error ? error.message : "The agent check failed.", "hint");
      target.prepend(card);
      fab.finish("Unavailable", card);
      message.textContent = card.textContent;
      return null;
    }
  }

  async function run(input: AgentInput) {
    const plan = await api.plan(input);
    if (plan.status !== "ready" || !plan.agentId || !plan.agent) {
      feedback.textContent = plan.answer ?? "Choose an agent.";
      return null;
    }
    return execute(plan.agent, () => api.run({ ...input, agentId: plan.agentId }), results, feedback);
  }

  async function refreshCatalog() {
    const { agents } = await api.catalog();
    const current = choice.value;
    choice.replaceChildren(element("option", "Choose from the issue"));
    for (const agent of agents) {
      const option = element("option", agent.name) as HTMLOptionElement;
      option.value = agent.id;
      choice.append(option);
    }
    choice.value = current;
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = { issue: issue.value.trim(), ...(choice.value ? { agentId: choice.value } : {}),
      ...(emiratesId.value.trim() ? { emiratesId: emiratesId.value.trim() } : {}),
      ...(applicationId.value.trim() ? { applicationId: applicationId.value.trim() } : {}) };
    if (!input.issue && !emiratesId.value.trim() && !applicationId.value.trim()) {
      feedback.textContent = "Enter an issue or identifier.";
      issue.focus();
      return;
    }
    void run(input).catch((error) => { feedback.textContent = error instanceof Error ? error.message : "Agent routing failed."; });
  });
  workspace.querySelector<HTMLButtonElement>("#agent-use-finder")!.addEventListener("click", () => {
    issue.value = workspace.querySelector<HTMLTextAreaElement>("#finder-issue")!.value;
    issue.focus();
  });
  workspace.querySelector<HTMLButtonElement>("#agent-sheet-close")!.addEventListener("click", () => {
    if (typeof sheet.close === "function") sheet.close();
    else sheet.removeAttribute("open");
  });
  sheet.addEventListener("click", (event) => { if (event.target === sheet && typeof sheet.close === "function") sheet.close(); });
  void refreshCatalog().catch(() => { feedback.textContent = "Agent list could not load."; });

  if (definitions) mountDefinitionEditor(workspace, definitions, api, execute, refreshCatalog);
  return { run };
}

function mountDefinitionEditor(workspace: HTMLElement, definitions: AgentDefinitionApi, api: AgentApi,
  execute: (name: string, request: () => Promise<AgentResult>, target: HTMLElement, message: HTMLElement) => Promise<AgentResult | null>,
  refreshCatalog: () => Promise<void>) {
  const element = elementFactory(workspace.ownerDocument);
  const section = workspace.querySelector<HTMLElement>("#agent-definition-section")!;
  const form = workspace.querySelector<HTMLFormElement>("#agent-definition-form")!;
  const name = workspace.querySelector<HTMLInputElement>("#agent-definition-name")!;
  const description = workspace.querySelector<HTMLTextAreaElement>("#agent-definition-description")!;
  const appId = workspace.querySelector<HTMLInputElement>("#agent-definition-application-id")!;
  const eid = workspace.querySelector<HTMLInputElement>("#agent-definition-emirates-id")!;
  const testButton = workspace.querySelector<HTMLButtonElement>("#agent-definition-test")!;
  const save = workspace.querySelector<HTMLButtonElement>("#agent-definition-save")!;
  const cancel = workspace.querySelector<HTMLButtonElement>("#agent-definition-cancel")!;
  const feedback = workspace.querySelector<HTMLElement>("#agent-definition-feedback")!;
  const testResult = workspace.querySelector<HTMLElement>("#agent-definition-test-result")!;
  const list = workspace.querySelector<HTMLElement>("#agent-definition-list")!;
  applyInputLimits(workspace, { "agent-definition-name": "agentName", "agent-definition-description": "agentDescription" });
  section.hidden = false;
  let editing: string | null = null;

  function reset() {
    editing = null;
    form.reset();
    save.textContent = "Save agent";
    cancel.hidden = true;
  }

  function card(agent: AgentDefinition) {
    const row = element("article", undefined, "demo-record");
    row.append(element("h3", `${agent.name} · ${agent.active ? "Active" : "Inactive"}`),
      element("p", agent.description), element("p", `Checks: ${agent.checks.join(", ")}`, "hint"));
    if (!agent.active) return row;
    const edit = element("button", "Edit") as HTMLButtonElement;
    edit.type = "button";
    edit.addEventListener("click", () => {
      editing = agent.id;
      name.value = agent.name;
      description.value = agent.description;
      save.textContent = "Save changes";
      cancel.hidden = false;
      name.focus();
    });
    const deactivate = element("button", "Deactivate") as HTMLButtonElement;
    deactivate.type = "button";
    deactivate.addEventListener("click", async () => {
      if (deactivate.dataset.confirm !== "true") {
        deactivate.dataset.confirm = "true";
        deactivate.textContent = "Confirm deactivate";
        return;
      }
      try {
        await definitions.deactivate(agent.id);
        feedback.textContent = `${agent.name} deactivated.`;
        await refresh();
      } catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not deactivate agent."; }
    });
    row.append(edit, " ", deactivate);
    return row;
  }

  async function refresh() {
    const { agents } = await definitions.list();
    list.replaceChildren(...(agents.length ? agents.map(card) : [element("p", "No agents configured yet.", "hint")]));
    await refreshCatalog();
  }

  testButton.addEventListener("click", () => {
    if (!name.value.trim() || !description.value.trim()) {
      feedback.textContent = "Enter an agent name and description before testing.";
      return;
    }
    if (!appId.value.trim() && !eid.value.trim()) {
      feedback.textContent = "Enter an application ID or Emirates ID for the API test.";
      return;
    }
    const input = { issue: "", name: name.value.trim(), description: description.value.trim(),
      ...(appId.value.trim() ? { applicationId: appId.value.trim() } : {}),
      ...(eid.value.trim() ? { emiratesId: eid.value.trim() } : {}) };
    testButton.disabled = true;
    void execute(input.name, () => api.test(input), testResult, feedback)
      .finally(() => { testButton.disabled = false; });
  });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const input = { name: name.value.trim(), description: description.value.trim() };
    save.disabled = true;
    void (editing ? definitions.edit(editing, input) : definitions.add(input)).then(async (agent) => {
      reset();
      feedback.textContent = `${agent.name} saved. Its description enables ${agent.checks.length} check(s).`;
      await refresh();
    }).catch((error) => { feedback.textContent = error instanceof Error ? error.message : "Could not save agent."; })
      .finally(() => { save.disabled = false; });
  });
  cancel.addEventListener("click", reset);
  void refresh().catch(() => { feedback.textContent = "Agent definitions could not load."; });
}
