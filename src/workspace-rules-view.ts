// Rules tab: add, edit and deactivate rules. Any signed-in agent can manage them.
import { elementFactory } from "./dom";
import { applyInputLimits } from "./limits";
import type { NewRule, Rule, RuleApi } from "./rules";
import { ruleSources } from "./rules";
import { animateFabFromCorner } from "./fab-animation";

export function mountRules(workspace: HTMLElement, api: RuleApi) {
  const page = workspace.ownerDocument;
  const element = elementFactory(page);
  const form = workspace.querySelector<HTMLFormElement>("#rule-form")!;
  const formTitle = form.querySelector<HTMLElement>("#rule-form-title")!;
  const title = form.querySelector<HTMLInputElement>("#rule-title")!;
  const appliesWhen = form.querySelector<HTMLTextAreaElement>("#rule-applies-when")!;
  const rephrase = form.querySelector<HTMLButtonElement>("#rule-rephrase")!;
  const rephraseFeedback = form.querySelector<HTMLElement>("#rule-rephrase-feedback")!;
  const rephraseFabs = workspace.querySelector<HTMLElement>("#rule-rephrase-fabs")!;
  const service = form.querySelector<HTMLInputElement>("#rule-service")!;
  const testIssue = form.querySelector<HTMLTextAreaElement>("#rule-test-issue")!;
  const testButton = form.querySelector<HTMLButtonElement>("#rule-test")!;
  const testFeedback = form.querySelector<HTMLElement>("#rule-test-feedback")!;
  const testResult = form.querySelector<HTMLElement>("#rule-test-result")!;
  const testFabs = workspace.querySelector<HTMLElement>("#rule-test-fabs")!;
  const save = form.querySelector<HTMLButtonElement>("#rule-save")!;
  const cancel = form.querySelector<HTMLButtonElement>("#rule-cancel")!;
  const formFeedback = form.querySelector<HTMLElement>("#rule-form-feedback")!;
  const library = workspace.querySelector<HTMLElement>("#rules-library")!;
  const count = workspace.querySelector<HTMLElement>("#rules-count")!;
  const feedback = workspace.querySelector<HTMLElement>("#rules-feedback")!;
  applyInputLimits(form, {
    "rule-title": "ruleTitle", "rule-service": "service",
    "rule-test-issue": "issue",
  });
  let editing: string | null = null;
  let busy = false;
  let rewriting = false;

  function readRule(): NewRule {
    return {
      title: title.value.trim(),
      appliesWhen: appliesWhen.value.trim() || undefined,
      service: service.value.trim() || undefined,
    };
  }

  function showWorkingFab(container: HTMLElement, caption: string, ruleTitle: string) {
    const fab = element("div", undefined, "permit-fab permit-fab-loading rule-ai-fab");
    fab.setAttribute("role", "status");
    fab.setAttribute("aria-label", `Agent working: ${caption.toLowerCase()} ${ruleTitle}`);
    const text = element("span", undefined, "permit-fab-text");
    text.append(element("span", caption, "permit-fab-caption"),
      element("span", "Agent working…", "permit-fab-label"),
      element("span", ruleTitle, "permit-fab-subtitle"));
    fab.append(element("span", undefined, "permit-fab-spinner"), text);
    container.replaceChildren(fab);
    container.hidden = false;
    animateFabFromCorner(fab);
  }

  function clearWorkingFab(container: HTMLElement) {
    container.replaceChildren();
    container.hidden = true;
  }

  function resetForm() {
    editing = null;
    form.reset();
    formTitle.textContent = "Add a rule";
    save.textContent = "Save rule";
    cancel.hidden = true;
    testResult.replaceChildren();
    testFeedback.textContent = "";
    rephraseFeedback.textContent = "";
  }

  function startEdit(rule: Rule) {
    editing = rule.id;
    formTitle.textContent = `Edit ${rule.id}`;
    save.textContent = "Save changes";
    cancel.hidden = false;
    title.value = rule.title;
    appliesWhen.value = rule.appliesWhen ?? rule.message;
    service.value = rule.service ?? "";
    formFeedback.textContent = "";
    rephraseFeedback.textContent = "";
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
    if (rule.appliesWhen) detail(details, "Description", rule.appliesWhen);
    if (rule.aiData.length) detail(details, "AI check", `Reads ${rule.aiData.map((source) => ruleSources[source]).join(" and ")} data`);
    if (rule.message) detail(details, "Legacy message", rule.message);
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
    const legacy = rules.filter((rule) => !rule.steps);
    count.textContent = `${legacy.filter((rule) => rule.active).length} active`;
    library.replaceChildren(...(legacy.length ? legacy.map(ruleCard) : [element("p", "No rules yet. Add one with the form.", "hint")]));
  }

  cancel.addEventListener("click", () => {
    resetForm();
    formFeedback.textContent = "";
  });
  rephrase.addEventListener("click", async () => {
    if (busy || rewriting || testButton.disabled) return;
    const draft = appliesWhen.value.trim();
    if (!draft) {
      rephraseFeedback.textContent = "Enter a rule description first.";
      appliesWhen.focus();
      return;
    }
    rewriting = true;
    rephrase.disabled = true;
    save.disabled = true;
    testButton.disabled = true;
    rephraseFeedback.textContent = "Rephrasing with the local AI…";
    showWorkingFab(rephraseFabs, "Rule prompt", title.value.trim() || "Draft rule");
    try {
      const result = await api.rephraseDescription(draft);
      if (appliesWhen.value.trim() !== draft) {
        rephraseFeedback.textContent = "The description changed while AI was working. Run the rewrite again to use the latest text.";
        return;
      }
      appliesWhen.value = result.description;
      appliesWhen.focus();
      rephraseFeedback.textContent = `Rephrased with ${result.model}. Review and save when ready.`;
    } catch (error) {
      rephraseFeedback.textContent = error instanceof Error ? error.message : "The local AI couldn't rephrase the rule.";
    } finally {
      clearWorkingFab(rephraseFabs);
      rewriting = false;
      rephrase.disabled = false;
      save.disabled = false;
      testButton.disabled = false;
    }
  });
  testButton.addEventListener("click", async () => {
    if (rewriting) return;
    const draft = readRule();
    const issue = testIssue.value.trim();
    testResult.replaceChildren();
    if (!draft.title || !draft.appliesWhen || !issue) {
      testFeedback.textContent = "Enter a title, rule description, and sample issue with an Emirates ID or permit application ID.";
      return;
    }
    testButton.disabled = true;
    rephrase.disabled = true;
    testFeedback.textContent = "Calling the permit API and checking the rule…";
    showWorkingFab(testFabs, "Rule test", draft.title);
    try {
      const result = await api.test({ ...draft, issue });
      testFeedback.textContent = `Checked ${result.records} record${result.records === 1 ? "" : "s"}. Rule ${result.applies === "yes" ? "applies" : result.applies === "no" ? "does not apply" : "is unclear"}.`;
      testResult.append(element("p", result.reason), ...(result.response ? [element("blockquote", result.response, "finder-resolution")] : []));
    } catch (error) {
      testFeedback.textContent = error instanceof Error ? error.message : "The rule test failed.";
    } finally {
      clearWorkingFab(testFabs);
      testButton.disabled = false;
      rephrase.disabled = false;
    }
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const rule = readRule();
    if (!rule.appliesWhen) {
      formFeedback.textContent = "Describe when the rule applies and what to say.";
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

  void refresh().catch(() => {
    library.replaceChildren(element("p", "Rules could not load. Reload the page to try again.", "hint"));
  });
  return { refresh };
}
