// Rule checks tab: agents write a rule in plain English, the local AI translates it into steps once, and the agent
// confirms them by saving (ADR 0005). Any signed-in agent can add, edit and deactivate rules.
import { elementFactory } from "./dom";
import { applyInputLimits } from "./limits";
import type { PermitApi } from "./permits";
import type { NewRule, Rule, RuleApi, RuleTranslation } from "./rules";
import { lookupRecords, ruleSources } from "./rules";
import { checkSubjects, evaluateRule, isRuleTopic, problemMessage, ruleTopics, uaeToday, type RuleStep } from "./rule-steps";
import { stepList } from "./rule-steps-view";
import { animateFabFromCorner } from "./fab-animation";
import { ruleCheckRenderers } from "./rule-check-render";
import { detectTopic } from "./rule-topic";
import { failedLookupRecords, type DataRecord } from "./rules";
import type { RuleTopic } from "./rule-steps";

/** A translation and the exact text it was made from; it can be saved only while the text is unchanged. */
interface Draft {
  title: string;
  appliesWhen: string;
  translation: RuleTranslation;
}

export function mountRuleChecks(workspace: HTMLElement, api: RuleApi, permits?: PermitApi) {
  const page = workspace.ownerDocument;
  const element = elementFactory(page);
  const panel = workspace.querySelector<HTMLElement>("#panel-rule-checks")!;
  const form = panel.querySelector<HTMLFormElement>("#rule-check-form")!;
  const formTitle = form.querySelector<HTMLElement>("#rule-check-form-title")!;
  const title = form.querySelector<HTMLInputElement>("#rule-check-title")!;
  const appliesWhen = form.querySelector<HTMLTextAreaElement>("#rule-check-applies-when")!;
  const topic = form.querySelector<HTMLSelectElement>("#rule-check-topic")!;
  const translateButton = form.querySelector<HTMLButtonElement>("#rule-check-translate")!;
  const translateFeedback = form.querySelector<HTMLElement>("#rule-check-translate-feedback")!;
  const preview = form.querySelector<HTMLElement>("#rule-check-steps-preview")!;
  const translateFabs = workspace.querySelector<HTMLElement>("#rule-check-translate-fabs")!;
  const testIssue = form.querySelector<HTMLTextAreaElement>("#rule-check-test-issue")!;
  const testButton = form.querySelector<HTMLButtonElement>("#rule-check-test")!;
  const testFeedback = form.querySelector<HTMLElement>("#rule-check-test-feedback")!;
  const testResult = form.querySelector<HTMLElement>("#rule-check-test-result")!;
  const testFabs = workspace.querySelector<HTMLElement>("#rule-check-test-fabs")!;
  const save = form.querySelector<HTMLButtonElement>("#rule-check-save")!;
  const cancel = form.querySelector<HTMLButtonElement>("#rule-check-cancel")!;
  const formFeedback = form.querySelector<HTMLElement>("#rule-check-form-feedback")!;
  const library = panel.querySelector<HTMLElement>("#rule-checks-library")!;
  const count = panel.querySelector<HTMLElement>("#rule-checks-count")!;
  const feedback = panel.querySelector<HTMLElement>("#rule-checks-feedback")!;
  const issue = panel.querySelector<HTMLTextAreaElement>("#rule-check-issue")!;
  const run = panel.querySelector<HTMLButtonElement>("#rule-check-run")!;
  const issueFeedback = panel.querySelector<HTMLElement>("#rule-check-feedback")!;
  const issueResult = panel.querySelector<HTMLElement>("#rule-check-result")!;
  const response = panel.querySelector<HTMLTextAreaElement>("#rule-check-response")!;
  applyInputLimits(form, { "rule-check-title": "ruleTitle", "rule-check-applies-when": "ruleDescription", "rule-check-test-issue": "issue" });
  applyInputLimits(panel, { "rule-check-issue": "issue", "rule-check-response": "resolution" });
  topic.append(...Object.entries(ruleTopics).map(([value, text]) => {
    const option = element("option", text);
    option.value = value;
    return option;
  }));
  let editing: string | null = null;
  let draft: Draft | null = null;
  let busy = false;
  let checkedRules: Rule[] = [];
  let records: DataRecord[] | null = null;
  let requestType: RuleTopic | null = null;
  let lookup = 0;
  const { ruleCheckSection } = ruleCheckRenderers(page, {
    use(text) { response.value = [response.value.trim(), text].filter(Boolean).join("\n\n"); },
    changeTopic(next) { requestType = next; renderIssue(); },
  });

  function renderIssue() {
    const section = ruleCheckSection({ rules: checkedRules.filter((rule) => rule.active), records, topic: requestType });
    issueResult.replaceChildren(...(section ? [section] : [element("p", "No active rule checks yet.", "hint")]));
  }

  const currentText = () => ({ title: title.value.trim(), appliesWhen: appliesWhen.value.trim() });
  /** The translation, while it still matches the text in the form. */
  const current = () => {
    const text = currentText();
    return draft && draft.title === text.title && draft.appliesWhen === text.appliesWhen ? draft : null;
  };
  /** The current translation, unless it has sentences that can't be checked. */
  const savable = () => {
    const translated = current();
    return translated && !translated.translation.unsupported.length ? translated : null;
  };
  const updateSave = () => { save.disabled = busy || !savable(); };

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

  function clearTranslation() {
    draft = null;
    preview.replaceChildren();
    testResult.replaceChildren();
    updateSave();
  }

  function showTranslation(next: Draft) {
    draft = next;
    const { translation } = next;
    if (!topic.value) topic.value = translation.topic;
    const nodes: HTMLElement[] = [];
    if (translation.unsupported.length) {
      const alert = element("div", undefined, "rule-unsupported");
      alert.setAttribute("role", "alert");
      const list = element("ul");
      list.append(...translation.unsupported.map((sentence) => element("li", sentence)));
      alert.append(element("p", "These sentences can't be checked from permit or PoD data. Reword or remove them, then translate again:"), list);
      nodes.push(alert);
    }
    nodes.push(element("p", `Checks from ${translation.model}, in order. The first that matches gives the reply. Save to confirm them.`, "hint"),
      stepList(page, translation.steps, true));
    preview.replaceChildren(...nodes);
    updateSave();
  }

  function resetForm() {
    editing = null;
    form.reset();
    formTitle.textContent = "Add a rule check";
    save.textContent = "Save rule";
    cancel.hidden = true;
    testFeedback.textContent = "";
    translateFeedback.textContent = "";
    clearTranslation();
  }

  function startEdit(rule: Rule) {
    resetForm();
    editing = rule.id;
    formTitle.textContent = `Edit ${rule.id}`;
    save.textContent = "Save changes";
    cancel.hidden = false;
    title.value = rule.title;
    appliesWhen.value = rule.appliesWhen ?? rule.message;
    topic.value = rule.topic ?? "";
    formFeedback.textContent = rule.steps ? "" : "Translate this rule and save it to confirm its checks.";
    title.focus();
  }

  function detail(list: HTMLElement, term: string, text: string) {
    list.append(element("dt", term), element("dd", text));
  }

  const attribution = (at: string, by: string | null) => `${new Date(at).toLocaleString("en-GB")}${by ? ` · by ${by}` : ""}`;

  function ruleDetails(rule: Rule) {
    const details = element("dl");
    if (rule.topic) detail(details, "Handles", ruleTopics[rule.topic]);
    if (rule.appliesWhen) detail(details, "Description", rule.appliesWhen);
    if (!rule.steps && rule.aiData.length) detail(details, "AI check", `Reads ${rule.aiData.map((source) => ruleSources[source]).join(" and ")} data`);
    if (rule.message) detail(details, "Legacy message", rule.message);
    detail(details, "Saved", attribution(rule.createdAt, rule.createdBy));
    if (rule.updatedAt) detail(details, "Edited", attribution(rule.updatedAt, rule.updatedBy));
    if (rule.deactivatedAt) detail(details, "Deactivated", attribution(rule.deactivatedAt, rule.deactivatedBy));
    return details;
  }

  function ruleCard(rule: Rule) {
    const card = element("article", undefined, "demo-record");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", rule.id, "classification"), element("span", rule.title));
    info.append(element("span", rule.active ? "Active" : "Inactive", rule.active ? "status" : "status inactive"));
    if (rule.active && !rule.steps) info.append(element("span", "Needs confirming", "status needs-confirming"));
    card.append(info, ruleDetails(rule));
    if (rule.steps) card.append(stepList(page, rule.steps));
    else if (rule.active) card.append(element("p", "Still checked by AI. Edit, translate and save to confirm its checks.", "hint"));
    if (rule.active) card.append(ruleActions(rule));
    return card;
  }

  function deactivateButton(rule: Rule) {
    const button = element("button", "Deactivate");
    button.type = "button";
    button.setAttribute("aria-label", `Deactivate ${rule.id}`);
    button.addEventListener("click", () => {
      if (button.dataset.confirm !== "true") {
        button.dataset.confirm = "true";
        button.textContent = "Confirm deactivate";
        return;
      }
      button.disabled = true;
      void api.deactivate(rule.id).then(async () => {
        if (editing === rule.id) resetForm();
        feedback.textContent = `${rule.id} deactivated. It no longer applies to issues.`;
        await refresh();
      }).catch((error) => {
        button.disabled = false;
        feedback.textContent = error instanceof Error ? error.message : "Could not deactivate.";
      });
    });
    return button;
  }

  function ruleActions(rule: Rule) {
    const actions = element("div", undefined, "rule-actions");
    const edit = element("button", rule.steps ? "Edit" : "Edit and confirm");
    edit.type = "button";
    edit.setAttribute("aria-label", `Edit ${rule.id}`);
    edit.addEventListener("click", () => startEdit(rule));
    actions.append(edit, deactivateButton(rule));
    return actions;
  }

  async function refresh() {
    const { rules } = await api.list();
    const confirmed = rules.filter((rule) => rule.steps);
    checkedRules = confirmed;
    count.textContent = `${confirmed.filter((rule) => rule.active).length} active`;
    library.replaceChildren(...(confirmed.length ? confirmed.map(ruleCard) : [element("p", "No rule checks yet. Add one with the form.", "hint")]));
    if (records !== null) renderIssue();
  }

  async function translate() {
    const text = currentText();
    if (!text.title || !text.appliesWhen) {
      translateFeedback.textContent = "Enter a title and a rule description first.";
      (text.title ? appliesWhen : title).focus();
      return;
    }
    clearTranslation();
    translateButton.disabled = true;
    translateFeedback.textContent = "Translating with the local AI…";
    showWorkingFab(translateFabs, "Rule checks", text.title);
    try {
      const translation = await api.translate(text);
      const now = currentText();
      if (now.title !== text.title || now.appliesWhen !== text.appliesWhen) {
        translateFeedback.textContent = "The rule changed while AI was working. Translate again to use the latest text.";
        return;
      }
      showTranslation({ ...text, translation });
      translateFeedback.textContent = translation.unsupported.length ? "Some sentences can't be checked." : "Check the steps below, then save to confirm them.";
    } catch (error) {
      translateFeedback.textContent = error instanceof Error ? error.message : "The local AI couldn't translate the rule.";
    } finally {
      clearWorkingFab(translateFabs);
      translateButton.disabled = false;
    }
  }

  /** One line per permit or card: the reply, "doesn't apply", or why a step couldn't be checked. */
  function testLines(ruleTitle: string, steps: readonly RuleStep[], records: ReturnType<typeof lookupRecords>) {
    const today = uaeToday();
    return checkSubjects(records).map((subject) => {
      const result = evaluateRule(steps, subject, today);
      const line = element("div", undefined, "rule-test-line");
      if (result.status === "reply") line.append(element("p", `${subject.label} · step ${result.step}`, "record-info"), element("blockquote", result.text, "finder-resolution"));
      else if (result.status === "none") line.append(element("p", `${subject.label} · doesn't apply`, "hint"));
      else line.append(element("p", problemMessage(result.problem, ruleTitle, subject.label), "rule-problem"));
      return line;
    });
  }

  async function runTest() {
    const translated = current();
    const issue = testIssue.value.trim();
    testResult.replaceChildren();
    if (!translated) return void (testFeedback.textContent = "Translate the rule first.");
    if (!issue) return void (testFeedback.textContent = "Enter a sample issue with an Emirates ID or permit application ID.");
    if (!permits) return void (testFeedback.textContent = "The permit service isn't available here.");
    testButton.disabled = true;
    testFeedback.textContent = "Looking up the customer and running the checks…";
    showWorkingFab(testFabs, "Rule test", translated.title);
    try {
      const records = lookupRecords(await permits.lookupIssue(issue));
      testResult.replaceChildren(...testLines(translated.title, translated.translation.steps, records));
      testFeedback.textContent = records.length ? "Checked without AI." : "No permit or PoD data was found for the IDs in the sample issue.";
    } catch (error) {
      testFeedback.textContent = error instanceof Error ? error.message : "The permit lookup failed.";
    } finally {
      clearWorkingFab(testFabs);
      testButton.disabled = false;
    }
  }

  async function submit() {
    const confirmed = savable();
    if (busy || !confirmed) return;
    if (!isRuleTopic(topic.value)) {
      formFeedback.textContent = "Choose what this rule handles.";
      topic.focus();
      return;
    }
    const rule: NewRule = { title: confirmed.title, appliesWhen: confirmed.appliesWhen, topic: topic.value, steps: confirmed.translation.steps };
    busy = true;
    updateSave();
    formFeedback.textContent = "Saving…";
    try {
      const id = editing ? (await api.edit(editing, rule)).id : (await api.add(rule)).id;
      const wasEditing = Boolean(editing);
      resetForm();
      formFeedback.textContent = wasEditing ? `${id} updated.` : `Saved as ${id}. Its checks run on the next issue it handles.`;
      await refresh().catch(() => undefined);
    } catch (error) {
      formFeedback.textContent = error instanceof Error ? error.message : "The rule could not be saved.";
    } finally {
      busy = false;
      updateSave();
    }
  }

  async function checkIssue() {
    const text = issue.value.trim();
    if (!text) {
      issueFeedback.textContent = "Paste a customer issue first.";
      issue.focus();
      return;
    }
    const thisLookup = ++lookup;
    requestType = detectTopic(text);
    records = null;
    renderIssue();
    run.disabled = true;
    issueFeedback.textContent = "Looking up permit and PoD data…";
    try {
      records = permits ? lookupRecords(await permits.lookupIssue(text)) : [];
      issueFeedback.textContent = permits ? "Checked saved rules without AI." : "The permit service isn't available here.";
    } catch {
      records = failedLookupRecords();
      issueFeedback.textContent = "The permit lookup failed. Check the results below.";
    } finally {
      if (thisLookup === lookup) {
        renderIssue();
        run.disabled = false;
      }
    }
  }

  for (const field of [title, appliesWhen]) {
    field.addEventListener("input", () => {
      if (draft && !current()) clearTranslation();
      updateSave();
    });
  }
  cancel.addEventListener("click", () => {
    resetForm();
    formFeedback.textContent = "";
  });
  translateButton.addEventListener("click", () => void translate());
  testButton.addEventListener("click", () => void runTest());
  run.addEventListener("click", () => void checkIssue());
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    void submit();
  });

  updateSave();
  void refresh().catch(() => {
    library.replaceChildren(element("p", "Rules could not load. Reload the page to try again.", "hint"));
  });
  return { refresh };
}
