// Rules tab: add, edit and deactivate rules. Any signed-in agent can manage them.
import { elementFactory } from "./dom";
import { formatDateTime } from "./format-date";
import { applyInputLimits } from "./limits";
import type { PermitApi } from "./permits";
import { checkSubjects, evaluateRule, hasDateCondition, isRuleTopic, problemMessage, ruleTopics, uaeToday } from "./rule-steps";
import { stepList } from "./rule-steps-view";
import { isDateConfirmed, lookupRecords, ruleSources, type DateAnswer, type DateQuestion, type Rule, type RuleApi, type RuleTranslation } from "./rules";

const dateQuestionText = "Does this rule depend on a date or time?";

export function mountRules(workspace: HTMLElement, api: RuleApi, permits?: PermitApi) {
  const page = workspace.ownerDocument;
  const element = elementFactory(page);
  const form = workspace.querySelector<HTMLFormElement>("#rule-form")!;
  const formTitle = form.querySelector<HTMLElement>("#rule-form-title")!;
  const title = form.querySelector<HTMLInputElement>("#rule-title")!;
  const appliesWhen = form.querySelector<HTMLTextAreaElement>("#rule-applies-when")!;
  const translate = form.querySelector<HTMLButtonElement>("#rule-translate")!;
  const topic = form.querySelector<HTMLSelectElement>("#rule-topic")!;
  const preview = form.querySelector<HTMLElement>("#rule-steps-preview")!;
  const sample = form.querySelector<HTMLTextAreaElement>("#rule-test-issue")!;
  const test = form.querySelector<HTMLButtonElement>("#rule-test")!;
  const testResults = form.querySelector<HTMLElement>("#rule-test-results")!;
  const save = form.querySelector<HTMLButtonElement>("#rule-save")!;
  const cancel = form.querySelector<HTMLButtonElement>("#rule-cancel")!;
  const formFeedback = form.querySelector<HTMLElement>("#rule-form-feedback")!;
  const library = workspace.querySelector<HTMLElement>("#rules-library")!;
  const count = workspace.querySelector<HTMLElement>("#rules-count")!;
  const feedback = workspace.querySelector<HTMLElement>("#rules-feedback")!;
  applyInputLimits(form, {
    "rule-title": "ruleTitle", "rule-applies-when": "ruleAppliesWhen", "rule-test-issue": "issue",
  });
  for (const [value, label] of Object.entries(ruleTopics)) {
    const option = element("option", label);
    option.value = value;
    topic.append(option);
  }
  const readDraft = () => ({ title: title.value.trim(), appliesWhen: appliesWhen.value.trim() });
  let editing: Pick<Rule, "id" | "service"> | null = null;
  let saving = false;
  let chosenTopic = false;
  let translation: { draft: ReturnType<typeof readDraft>; result: RuleTranslation } | null = null;
  // The agent's answer to the date question of the current translation; null until answered.
  let dateAnswer: DateAnswer | null = null;
  let draftVersion = 0;
  let testVersion = 0;

  function confirmedDraft() {
    // A date step is never saved for now; the server refuses one too.
    const { result } = translation ?? {};
    if (!translation || !result || result.unsupported.length || !result.steps.length || hasDateCondition(result.steps)) return null;
    // A rule code and the local AI didn't agree on is saved only after the agent answers that it has no date.
    const asked = result.dateQuestion.length > 0;
    if (asked && dateAnswer !== "no") return null;
    const draft = readDraft();
    if (draft.title !== translation.draft.title || draft.appliesWhen !== translation.draft.appliesWhen) return null;
    return { ...draft, steps: result.steps, ...(asked ? { dateAnswer: "no" as const } : {}) };
  }

  function updateSave() {
    save.disabled = saving || !confirmedDraft() || !isRuleTopic(topic.value);
  }

  function clearTest() {
    testVersion++;
    test.disabled = false;
    testResults.replaceChildren();
  }

  function clearTranslation() {
    draftVersion++;
    translation = null;
    dateAnswer = null;
    translate.disabled = false;
    if (!chosenTopic) topic.value = "";
    preview.replaceChildren();
    formFeedback.textContent = "";
    clearTest();
    updateSave();
  }

  function sentenceAlert(intro: string, sentences: readonly string[]) {
    const alert = element("div", undefined, "demo-notice");
    alert.setAttribute("role", "alert");
    const list = element("ul");
    list.append(...sentences.map((sentence) => element("li", sentence)));
    alert.append(element("p", intro), list);
    return alert;
  }

  function answerDate(answer: DateAnswer | null) {
    if (!translation || saving) return;
    dateAnswer = answer;
    showTranslation(translation.result);
    preview.querySelector<HTMLButtonElement>("button")?.focus();
  }

  function dateButton(label: string, answer: DateAnswer | null) {
    const button = element("button", label);
    button.type = "button";
    button.addEventListener("click", () => answerDate(answer));
    return button;
  }

  /** Asks whether the rule depends on a date or time, naming the sentences and why each is asked about. */
  function dateQuestion(questions: readonly DateQuestion[]) {
    const box = element("div", undefined, "demo-notice date-question");
    box.setAttribute("role", "group");
    const heading = element("p", undefined);
    heading.id = "rule-date-question";
    heading.append(element("strong", dateQuestionText));
    box.setAttribute("aria-labelledby", heading.id);
    const list = element("ul");
    list.append(...questions.map(({ sentence, reason }) => {
      const item = element("li", sentence);
      item.append(element("p", reason, "hint"));
      return item;
    }));
    const buttons = element("div", undefined, "rule-actions");
    buttons.append(dateButton("Yes", "yes"), dateButton("No", "no"));
    box.append(heading, element("p", "Code and the local AI didn't agree on these sentences, or the local AI couldn't check them. Rules with a date or time condition aren't supported for now, so Yes keeps this rule from being saved.", "hint"), list, buttons);
    return box;
  }

  /** The answer given, with a way to change it. */
  function dateAnswerNote(text: string) {
    const note = element("p", `${text} `, "hint");
    note.setAttribute("role", "note");
    note.append(dateButton("Change answer", null));
    return note;
  }

  function showTranslation(result: RuleTranslation) {
    if (!chosenTopic) topic.value = result.topic;
    preview.replaceChildren();
    const asked = result.dateQuestion.map(({ sentence }) => sentence);
    if (result.unsupported.length) {
      preview.append(sentenceAlert("These sentences can't be checked from permit or PoD data, have a date or time condition, which rules don't support for now, or have a quoted reply the translation didn't keep word for word. Reword or remove them:", result.unsupported));
    } else if (asked.length && dateAnswer === null) {
      preview.append(dateQuestion(result.dateQuestion));
    } else if (asked.length && dateAnswer === "yes") {
      preview.append(
        sentenceAlert("You said this rule depends on a date or time, which rules don't support for now. Reword or remove these sentences, then translate again:", asked),
        dateAnswerNote(`${dateQuestionText} Yes.`),
      );
    } else if (result.steps.length) {
      if (asked.length) preview.append(dateAnswerNote(`${dateQuestionText} No.`));
      preview.append(stepList(page, result.steps));
    }
    updateSave();
  }

  async function runTranslation() {
    if (saving) return;
    const draft = readDraft();
    clearTranslation();
    if (!draft.title || !draft.appliesWhen) {
      formFeedback.textContent = "Enter a title and a rule description first.";
      (draft.title ? appliesWhen : title).focus();
      return;
    }
    const version = draftVersion;
    translate.disabled = true;
    formFeedback.textContent = "Translating…";
    try {
      const result = await api.translate(draft);
      if (version !== draftVersion) return;
      translation = { draft, result };
      showTranslation(result);
      formFeedback.textContent = result.steps.length || result.unsupported.length
        ? "" : "Part of this rule can't be checked from permit or PoD data, but the local AI didn't say which sentence. Reword the rule and translate again.";
    } catch (error) {
      if (version === draftVersion) formFeedback.textContent = error instanceof Error ? error.message : "The rule could not be translated.";
    } finally {
      if (version === draftVersion) translate.disabled = false;
    }
  }

  async function runTest() {
    const draft = confirmedDraft();
    const issue = sample.value.trim();
    if (!draft || !permits || !issue) {
      testResults.textContent = !draft ? "Translate the rule first." : !permits
        ? "The permit lookup is unavailable here." : "Enter a sample issue first.";
      return;
    }
    const version = ++testVersion;
    test.disabled = true;
    testResults.textContent = "Looking up permit and PoD data…";
    try {
      const response = await permits.lookupIssue(issue, { useAi: false });
      if (version !== testVersion) return;
      const subjects = checkSubjects(lookupRecords(response));
      const today = uaeToday();
      const results = subjects.map((subject) => {
        const result = evaluateRule(draft.steps, subject, today);
        const row = element("div");
        row.append(element("strong", subject.label));
        if (result.status === "reply") row.append(element("blockquote", result.text, "finder-resolution"));
        else row.append(element("p", result.status === "none" ? "Doesn't apply" : problemMessage(result.problem, draft.title)));
        return row;
      });
      testResults.replaceChildren(...results);
    } catch (error) {
      if (version === testVersion) testResults.textContent = error instanceof Error ? error.message : "The permit lookup failed.";
    } finally {
      if (version === testVersion) test.disabled = false;
    }
  }

  function resetForm() {
    editing = null;
    chosenTopic = false;
    form.reset();
    clearTranslation();
    formTitle.textContent = "Add a rule";
    save.textContent = "Save rule";
    cancel.hidden = true;
  }

  function startEdit(rule: Rule) {
    if (saving) return;
    resetForm();
    editing = rule;
    formTitle.textContent = `Edit ${rule.id}`;
    save.textContent = "Save changes";
    cancel.hidden = false;
    title.value = rule.title;
    appliesWhen.value = rule.steps || !rule.message
      ? rule.appliesWhen ?? ""
      : [rule.appliesWhen, `Reply “${rule.message}”`].filter(Boolean).join("\n\n");
    if (rule.topic) {
      topic.value = rule.topic;
      chosenTopic = true;
    }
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
    if (rule.steps && rule.topic) {
      detail(details, "Topic", ruleTopics[rule.topic]);
      const steps = element("dd");
      steps.append(stepList(page, rule.steps));
      details.append(element("dt", "Steps"), steps);
    } else {
      info.append(element("span", "Needs confirming", "status inactive"));
      if (rule.aiData.length) detail(details, "AI check", `Reads ${rule.aiData.map((source) => ruleSources[source]).join(" and ")} data`);
      detail(details, "Message", rule.message);
    }
    if (rule.service) detail(details, "Service", rule.service);
    detail(details, "Saved", `${formatDateTime(rule.createdAt)}${rule.createdBy ? ` · by ${rule.createdBy}` : ""}`);
    if (rule.updatedAt) detail(details, "Edited", `${formatDateTime(rule.updatedAt)}${rule.updatedBy ? ` · by ${rule.updatedBy}` : ""}`);
    if (rule.deactivatedAt) detail(details, "Deactivated", `${formatDateTime(rule.deactivatedAt)}${rule.deactivatedBy ? ` · by ${rule.deactivatedBy}` : ""}`);
    card.append(info, details);
    if (rule.steps && hasDateCondition(rule.steps)) {
      const warning = element("p", "This rule has a date condition, which isn't checked for now, so it never replies. Edit it to remove the date, then translate and save it again.", "demo-notice");
      warning.setAttribute("role", "note");
      card.append(warning);
    } else if (rule.steps && !isDateConfirmed(rule)) {
      info.append(element("span", "Needs confirming", "status inactive"));
      const note = element("p", rule.dateCheck === "unconfirmed"
        ? "This rule may depend on a date or time, so it isn't used. Edit it, translate it and answer the date question, or remove the date."
        : "Saved before rules were checked for dates, so it isn't used until that check clears it. If this stays, edit it, translate it and answer the date question.", "demo-notice");
      note.setAttribute("role", "note");
      card.append(note);
    }
    if (!rule.steps) card.append(element("p", rule.aiData.length
      ? "Still checked by AI. Edit, translate and save to confirm."
      : "Edit, translate and save to confirm.", "hint"));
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
      if (saving) return;
      if (deactivate.dataset.confirm !== "true") {
        deactivate.dataset.confirm = "true";
        deactivate.textContent = "Confirm deactivate";
        return;
      }
      deactivate.disabled = true;
      void api.deactivate(rule.id).then(async () => {
        if (editing?.id === rule.id) resetForm();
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

  cancel.addEventListener("click", resetForm);
  title.addEventListener("input", clearTranslation);
  appliesWhen.addEventListener("input", clearTranslation);
  sample.addEventListener("input", clearTest);
  translate.addEventListener("click", () => void runTranslation());
  test.addEventListener("click", () => void runTest());
  topic.addEventListener("change", () => {
    chosenTopic = isRuleTopic(topic.value);
    updateSave();
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const draft = confirmedDraft();
    if (saving || !draft || !isRuleTopic(topic.value)) return;
    const editingId = editing?.id;
    // The form has no service field, so an edit sends back the one the rule already has.
    const service = editing?.service;
    const rule = { ...draft, topic: topic.value, ...(service ? { service } : {}) };
    saving = true;
    title.readOnly = appliesWhen.readOnly = true;
    translate.disabled = topic.disabled = cancel.disabled = true;
    updateSave();
    formFeedback.textContent = "Saving…";
    try {
      const id = editingId ? (await api.edit(editingId, rule)).id : (await api.add(rule)).id;
      resetForm();
      formFeedback.textContent = editingId ? `${id} updated.` : `Saved as ${id}. It applies to the next matching issue.`;
      await refresh().catch(() => undefined);
    } catch (error) {
      formFeedback.textContent = error instanceof Error ? error.message : "The rule could not be saved.";
    } finally {
      saving = false;
      title.readOnly = appliesWhen.readOnly = false;
      translate.disabled = topic.disabled = cancel.disabled = false;
      updateSave();
    }
  });

  void refresh().catch(() => {
    library.replaceChildren(element("p", "Rules could not load. Reload the page to try again.", "hint"));
  });
  return { refresh };
}
