// Rules tab: add, edit and deactivate rules. Any signed-in agent can manage them.
import { elementFactory } from "./dom";
import { applyInputLimits } from "./limits";
import type { NewRule, Rule, RuleApi, RuleCondition, RuleOperator, RuleSource } from "./rules";
import { describeCondition, fieldSuggestions, ruleOperators, ruleSources, valueOperators } from "./rules";

export function mountRules(workspace: HTMLElement, api: RuleApi) {
  const page = workspace.ownerDocument;
  const element = elementFactory(page);
  const form = workspace.querySelector<HTMLFormElement>("#rule-form")!;
  const formTitle = form.querySelector<HTMLElement>("#rule-form-title")!;
  const title = form.querySelector<HTMLInputElement>("#rule-title")!;
  const appliesWhen = form.querySelector<HTMLTextAreaElement>("#rule-applies-when")!;
  const source = form.querySelector<HTMLSelectElement>("#rule-condition-source")!;
  const field = form.querySelector<HTMLInputElement>("#rule-condition-field")!;
  const fieldList = form.querySelector<HTMLDataListElement>("#rule-condition-fields")!;
  const operator = form.querySelector<HTMLSelectElement>("#rule-condition-operator")!;
  const value = form.querySelector<HTMLInputElement>("#rule-condition-value")!;
  const message = form.querySelector<HTMLTextAreaElement>("#rule-message")!;
  const service = form.querySelector<HTMLInputElement>("#rule-service")!;
  const aiBoxes = [...form.querySelectorAll<HTMLInputElement>("#rule-ai-permit, #rule-ai-pod")];
  const save = form.querySelector<HTMLButtonElement>("#rule-save")!;
  const cancel = form.querySelector<HTMLButtonElement>("#rule-cancel")!;
  const formFeedback = form.querySelector<HTMLElement>("#rule-form-feedback")!;
  const library = workspace.querySelector<HTMLElement>("#rules-library")!;
  const count = workspace.querySelector<HTMLElement>("#rules-count")!;
  const feedback = workspace.querySelector<HTMLElement>("#rules-feedback")!;
  applyInputLimits(form, {
    "rule-title": "ruleTitle", "rule-applies-when": "ruleAppliesWhen", "rule-message": "ruleMessage",
    "rule-service": "service", "rule-condition-field": "ruleField", "rule-condition-value": "ruleValue",
  });
  operator.replaceChildren(...Object.entries(ruleOperators).map(([key, label]) => {
    const option = element("option", label);
    option.value = key;
    return option;
  }));
  let editing: string | null = null;
  let busy = false;

  /** Enables the condition fields for the chosen data source, and the value only for operators that compare. */
  function syncCondition() {
    const chosen = source.value as RuleSource | "";
    field.disabled = operator.disabled = !chosen;
    value.disabled = !chosen || !valueOperators.includes(operator.value as RuleOperator);
    fieldList.replaceChildren(...(chosen ? fieldSuggestions[chosen] : []).map((name) => {
      const option = element("option");
      option.value = name;
      return option;
    }));
  }

  function readCondition(): RuleCondition | null {
    if (!source.value) return null;
    const condition: RuleCondition = { source: source.value as RuleSource, field: field.value.trim(), operator: operator.value as RuleOperator };
    return valueOperators.includes(condition.operator) ? { ...condition, value: value.value.trim() } : condition;
  }

  function readRule(): NewRule {
    return {
      title: title.value.trim(),
      appliesWhen: appliesWhen.value.trim() || undefined,
      message: message.value.trim(),
      service: service.value.trim() || undefined,
      condition: readCondition(),
      aiData: aiBoxes.filter((box) => box.checked).map((box) => box.value as RuleSource),
    };
  }

  function resetForm() {
    editing = null;
    form.reset();
    formTitle.textContent = "Add a rule";
    save.textContent = "Save rule";
    cancel.hidden = true;
    syncCondition();
  }

  function startEdit(rule: Rule) {
    editing = rule.id;
    formTitle.textContent = `Edit ${rule.id}`;
    save.textContent = "Save changes";
    cancel.hidden = false;
    title.value = rule.title;
    appliesWhen.value = rule.appliesWhen ?? "";
    message.value = rule.message;
    service.value = rule.service ?? "";
    source.value = rule.condition?.source ?? "";
    field.value = rule.condition?.field ?? "";
    operator.value = rule.condition?.operator ?? "equals";
    value.value = rule.condition?.value ?? "";
    for (const box of aiBoxes) box.checked = rule.aiData.includes(box.value as RuleSource);
    syncCondition();
    formFeedback.textContent = "";
    title.focus();
  }

  function detail(list: HTMLElement, term: string, text: string) {
    list.append(element("dt", term), element("dd", text));
  }

  function ruleCard(rule: Rule) {
    const card = element("article", undefined, "demo-record");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", rule.id, "classification"), element("span", rule.title));
    info.append(element("span", rule.active ? "Active" : "Inactive", rule.active ? "status" : "status inactive"));
    const details = element("dl");
    if (rule.appliesWhen) detail(details, "Applies when", rule.appliesWhen);
    if (rule.condition) detail(details, "Condition", describeCondition(rule.condition));
    if (rule.aiData.length) detail(details, "AI check", `Reads ${rule.aiData.map((source) => ruleSources[source]).join(" and ")} data`);
    detail(details, "Message", rule.message);
    if (rule.service) detail(details, "Service", rule.service);
    detail(details, "Saved", `${new Date(rule.createdAt).toLocaleString("en-GB")}${rule.createdBy ? ` · by ${rule.createdBy}` : ""}`);
    if (rule.updatedAt) detail(details, "Edited", `${new Date(rule.updatedAt).toLocaleString("en-GB")}${rule.updatedBy ? ` · by ${rule.updatedBy}` : ""}`);
    if (rule.deactivatedAt) detail(details, "Deactivated", `${new Date(rule.deactivatedAt).toLocaleString("en-GB")}${rule.deactivatedBy ? ` · by ${rule.deactivatedBy}` : ""}`);
    card.append(info, details);
    if (rule.active) card.append(ruleActions(rule));
    return card;
  }

  function ruleActions(rule: Rule) {
    const actions = element("div", undefined, "rule-actions");
    const edit = element("button", "Edit");
    edit.type = "button";
    edit.setAttribute("aria-label", `Edit ${rule.id}`);
    edit.addEventListener("click", () => startEdit(rule));
    const deactivate = element("button", "Deactivate");
    deactivate.type = "button";
    deactivate.setAttribute("aria-label", `Deactivate ${rule.id}`);
    deactivate.addEventListener("click", () => {
      if (deactivate.dataset.confirm !== "true") {
        deactivate.dataset.confirm = "true";
        deactivate.textContent = "Confirm deactivate";
        return;
      }
      deactivate.disabled = true;
      void api.deactivate(rule.id).then(async () => {
        if (editing === rule.id) resetForm();
        feedback.textContent = `${rule.id} deactivated. It no longer applies to issues.`;
        await refresh();
      }).catch((error) => {
        deactivate.disabled = false;
        feedback.textContent = error instanceof Error ? error.message : "Could not deactivate.";
      });
    });
    actions.append(edit, deactivate);
    return actions;
  }

  async function refresh() {
    const { rules } = await api.list();
    count.textContent = `${rules.filter((rule) => rule.active).length} active`;
    library.replaceChildren(...(rules.length ? rules.map(ruleCard) : [element("p", "No rules yet. Add one with the form.", "hint")]));
  }

  source.addEventListener("change", syncCondition);
  operator.addEventListener("change", syncCondition);
  cancel.addEventListener("click", () => {
    resetForm();
    formFeedback.textContent = "";
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const rule = readRule();
    if (!rule.appliesWhen && !rule.condition && !rule.aiData?.length) {
      formFeedback.textContent = "Describe when the rule applies, add a permit data condition, turn on the AI check, or a combination.";
      appliesWhen.focus();
      return;
    }
    busy = true;
    save.disabled = true;
    formFeedback.textContent = "Saving…";
    try {
      const id = editing ? (await api.edit(editing, rule)).id : (await api.add(rule)).id;
      const wasEditing = Boolean(editing);
      resetForm();
      formFeedback.textContent = wasEditing ? `${id} updated.` : `Saved as ${id}. It applies to the next matching issue.`;
      await refresh().catch(() => undefined);
    } catch (error) {
      formFeedback.textContent = error instanceof Error ? error.message : "The rule could not be saved.";
    } finally {
      busy = false;
      save.disabled = false;
    }
  });

  syncCondition();
  void refresh().catch(() => {
    library.replaceChildren(element("p", "Rules could not load. Reload the page to try again.", "hint"));
  });
  return { refresh };
}
