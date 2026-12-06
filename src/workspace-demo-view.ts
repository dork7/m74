import {
  createDemoRuleStore,
  demoProfileFacts,
  syntheticProfiles,
  type DemoKnowledgeRule,
  type DemoProfileFact,
  type DemoRuleStore,
} from "./workspace-demo";

export function mountWorkspaceDemo(workspace: HTMLElement, store: DemoRuleStore = createDemoRuleStore()) {
  const page = workspace.ownerDocument;
  const profiles = workspace.querySelector<HTMLElement>("#synthetic-profiles")!;
  const ruleList = workspace.querySelector<HTMLElement>("#demo-rules")!;
  const form = workspace.querySelector<HTMLFormElement>("#rule-editor")!;
  const heading = form.querySelector<HTMLElement>("#rule-editor-title")!;
  const title = form.querySelector<HTMLInputElement>("#rule-title")!;
  const scenario = form.querySelector<HTMLTextAreaElement>("#rule-scenario")!;
  const guidance = form.querySelector<HTMLTextAreaElement>("#rule-guidance")!;
  const requiredFact = form.querySelector<HTMLSelectElement>("#rule-required-fact")!;
  const save = form.querySelector<HTMLButtonElement>("#rule-save")!;
  const cancel = form.querySelector<HTMLButtonElement>("#rule-cancel")!;
  const feedback = form.querySelector<HTMLElement>("#rule-feedback")!;
  let editingId: string | undefined;
  let saving = false;

  function textElement(tag: string, text: string) {
    const element = page.createElement(tag);
    element.textContent = text;
    return element;
  }

  function recordInfo(id: string, classification: string) {
    const info = page.createElement("p");
    const badge = textElement("strong", classification);
    badge.className = "classification";
    info.className = "record-info";
    info.append(badge, textElement("span", id));
    return info;
  }

  for (const [fact, label] of Object.entries(demoProfileFacts)) {
    const option = page.createElement("option");
    option.value = fact;
    option.textContent = label;
    requiredFact.append(option);
  }

  for (const profile of syntheticProfiles) {
    const card = page.createElement("article");
    card.className = "demo-record";
    const details = page.createElement("dl");
    details.append(
      textElement("dt", "Accessibility needs"),
      textElement("dd", profile.supportNeeds.join(", ")),
      textElement("dt", "Assistive equipment"),
      textElement("dd", profile.equipment.join(", ")),
    );
    card.append(recordInfo(profile.id, profile.classification), details);
    profiles.append(card);
  }

  function editRule(rule: DemoKnowledgeRule) {
    if (saving) return;
    editingId = rule.id;
    heading.textContent = `Edit ${rule.id}`;
    title.value = rule.title;
    scenario.value = rule.scenario;
    guidance.value = rule.guidance;
    requiredFact.value = rule.requiredFact ?? "";
    save.textContent = "Save changes";
    cancel.hidden = false;
    feedback.textContent = "";
    title.focus();
  }

  function resetEditor() {
    editingId = undefined;
    form.reset();
    heading.textContent = "Create a demo rule";
    save.textContent = "Create rule";
    cancel.hidden = true;
  }

  function focusRule(id: string) {
    ruleList.querySelector<HTMLButtonElement>(`[data-rule-edit="${id}"]`)?.focus();
  }

  async function updateRules(change: () => Promise<{ id: string; description: string }>) {
    if (saving) return;
    saving = true;
    for (const field of [save, cancel, title, scenario, guidance, requiredFact]) field.disabled = true;
    feedback.textContent = "Saving demo rule…";
    try {
      const { id, description } = await change();
      try {
        await renderRules();
        focusRule(id);
        feedback.textContent = `${id} ${description}.`;
      } catch {
        feedback.textContent = `${id} ${description}. Reload the page to refresh the rule list.`;
      }
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : "The demo rule could not be saved.";
    } finally {
      saving = false;
      for (const field of [save, cancel, title, scenario, guidance, requiredFact]) field.disabled = false;
    }
  }

  async function renderRules() {
    const rules = await store.list();
    ruleList.replaceChildren(...rules.map((rule) => {
      const card = page.createElement("article");
      card.className = "demo-record";
      const state = textElement("span", rule.active ? "Active" : "Inactive");
      state.className = rule.active ? "status" : "status inactive";
      const info = recordInfo(rule.id, rule.classification);
      info.append(state);

      const details = page.createElement("dl");
      details.append(
        textElement("dt", "Fictional scenario"),
        textElement("dd", rule.scenario),
        textElement("dt", "Practice guidance"),
        textElement("dd", rule.guidance),
        textElement("dt", "Required profile fact for chat"),
        textElement("dd", rule.requiredFact ? demoProfileFacts[rule.requiredFact] : "Workspace only"),
      );

      const actions = page.createElement("div");
      actions.className = "rule-actions";
      const edit = page.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit";
      edit.setAttribute("aria-label", `Edit ${rule.title} (${rule.id})`);
      edit.dataset.ruleEdit = rule.id;
      edit.addEventListener("click", () => editRule(rule));
      actions.append(edit);

      if (rule.active) {
        const deactivate = page.createElement("button");
        deactivate.type = "button";
        deactivate.textContent = "Deactivate";
        deactivate.setAttribute("aria-label", `Deactivate ${rule.title} (${rule.id})`);
        deactivate.addEventListener("click", () => {
          void updateRules(async () => {
            await store.deactivate(rule.id);
            return { id: rule.id, description: "deactivated" };
          });
        });
        actions.append(deactivate);
      }

      card.append(info, textElement("h3", rule.title), details, actions);
      return card;
    }));
  }

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (saving) return;

    const emptyField = [title, scenario, guidance].find((field) => !field.value.trim());
    if (emptyField) {
      feedback.textContent = "Enter a title, fictional scenario, and practice guidance.";
      emptyField.focus();
      return;
    }

    const fields = {
      title: title.value.trim(),
      scenario: scenario.value.trim(),
      guidance: guidance.value.trim(),
      requiredFact: (requiredFact.value || null) as DemoProfileFact | null,
    };
    const previousId = editingId;
    void updateRules(async () => {
      const id = previousId ?? await store.create(fields);
      if (previousId) await store.edit(previousId, fields);
      resetEditor();
      return { id, description: previousId ? "saved" : "created" };
    });
  });

  cancel.addEventListener("click", () => {
    const id = editingId;
    resetEditor();
    feedback.textContent = "Edit canceled.";
    if (id) focusRule(id);
  });

  save.disabled = true;
  void renderRules().catch(() => {
    ruleList.textContent = "The demo rules could not load. Reload the page to try again.";
  }).finally(() => {
    save.disabled = false;
  });
}
