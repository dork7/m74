// "Rule checks" issue result: confirmed rules for the issue's request type, checked by code
// against the permit and PoD data already fetched (ADR 0005). No model is involved.
import { elementFactory } from "./dom";
import type { DataRecord, Rule } from "./rules";
import { checkSubjects, evaluateRule, problemMessage, ruleTopics, uaeToday, type RuleTopic, type StepResult } from "./rule-steps";

export interface RuleCheckActions {
  /** Puts the text into the response being written. */
  use(text: string, source: string): void;
  /** The agent chose another request type. */
  changeTopic(topic: RuleTopic | null): void;
}

export interface RuleCheckInput {
  rules: readonly Rule[];
  /** Permit and PoD records; null while the lookup is still running. */
  records: DataRecord[] | null;
  topic: RuleTopic | null;
}

interface Outcome {
  rule: Rule;
  label: string;
  result: StepResult;
}

export function ruleCheckRenderers(page: Document, actions: RuleCheckActions) {
  const element = elementFactory(page);

  function button(label: string, onClick: () => void) {
    const created = element("button", label);
    created.type = "button";
    created.addEventListener("click", onClick);
    return created;
  }

  function copyButton(text: string, status: HTMLElement, label: string) {
    return button(label, () => {
      const clipboard = page.defaultView?.navigator.clipboard;
      if (!clipboard) return void (status.textContent = "Copying isn't available here; select the text and copy it.");
      void clipboard.writeText(text).then(() => (status.textContent = "Copied."), () => (status.textContent = "Couldn't copy; select the text and copy it."));
    });
  }

  function statusLine() {
    const status = element("p", undefined, "hint");
    status.setAttribute("role", "status");
    return status;
  }

  function topicPicker(topic: RuleTopic | null) {
    const wrapper = element("div", undefined, "rule-topic-picker");
    const select = element("select");
    select.id = "rule-check-request-type";
    const label = element("label", "Request type");
    label.htmlFor = select.id;
    const none = element("option", "Not detected");
    none.value = "";
    select.append(none, ...Object.entries(ruleTopics).filter(([value]) => value !== "any").map(([value, text]) => {
      const option = element("option", text);
      option.value = value;
      return option;
    }));
    select.value = topic ?? "";
    select.addEventListener("change", () => actions.changeTopic((select.value || null) as RuleTopic | null));
    wrapper.append(label, select);
    return wrapper;
  }

  function replyCard({ rule, label, result }: Outcome & { result: { status: "reply"; step: number; text: string } }) {
    const article = element("article", undefined, "demo-record rule-match");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", rule.id, "classification"), element("span", rule.title), element("span", `${label} · step ${result.step}`, "status"));
    const status = statusLine();
    const buttons = element("div", undefined, "rule-actions");
    buttons.append(button("Add message", () => actions.use(result.text, rule.id)), copyButton(result.text, status, "Copy message"));
    article.append(info, element("blockquote", result.text, "finder-resolution"), buttons, status);
    return article;
  }

  function outcomeNode(outcome: Outcome) {
    const { rule, label, result } = outcome;
    if (result.status === "reply") return replyCard({ ...outcome, result });
    if (result.status === "cannot-check") {
      const card = element("article", undefined, "demo-record");
      card.append(element("p", problemMessage(result.problem, rule.title, label), "rule-problem"));
      return card;
    }
    const row = element("details", undefined, "near-miss");
    row.append(element("summary", `${rule.title} · ${label} — doesn't apply`), element("p", "None of its checks matched this customer's data.", "hint"));
    return row;
  }

  function outcomes(rules: readonly Rule[], records: DataRecord[]): Outcome[] {
    const today = uaeToday();
    const subjects = checkSubjects(records);
    return rules.flatMap((rule) => subjects.map((subject) => ({ rule, label: subject.label, result: evaluateRule(rule.steps!, subject, today) })));
  }

  const order = { reply: 0, "cannot-check": 1, none: 2 } as const;

  function body(records: DataRecord[] | null, checked: Outcome[]): HTMLElement[] {
    if (records === null) return [element("p", "Rule checks run once the permit lookup finishes…", "hint")];
    const noData = !records.length && checked.every(({ result }) => result.status === "cannot-check" && result.problem.reason === "no-lookup");
    if (noData) return [element("p", "Rule checks need permit or PoD data. Add the customer's Emirates ID or application ID to the issue.", "hint")];
    return [...checked].sort((a, b) => order[a.result.status] - order[b.result.status]).map(outcomeNode);
  }

  /** The section, or null when there are no confirmed rules at all. */
  function ruleCheckSection(input: RuleCheckInput) {
    if (!input.rules.length) return null;
    const rules = input.rules.filter((rule) => rule.steps && (rule.topic === "any" || (input.topic !== null && rule.topic === input.topic)));
    const checked = input.records ? outcomes(rules, input.records) : [];
    const section = element("section", undefined, "finder-rules");
    section.id = "rule-checks-results";
    section.setAttribute("aria-label", "Rule checks");
    const heading = element("div", undefined, "rule-section-heading");
    heading.append(element("h4", "Rule checks", "finder-section-title"));
    const replies = checked.flatMap(({ result }) => (result.status === "reply" ? [result.text] : []));
    if (replies.length) {
      const status = statusLine();
      heading.append(copyButton(replies.join("\n\n"), status, "Copy responses"), status);
    }
    section.append(heading, topicPicker(input.topic));
    if (input.topic === null && (input.records === null || input.records.length > 0)) section.append(element("p", "Choose the request type to check its rules.", "hint"));
    if (input.records?.length === 0) section.append(...body(input.records, []));
    else if (rules.length) section.append(...body(input.records, checked));
    else if (input.topic !== null) section.append(element("p", "No confirmed rules handle this request type.", "hint"));
    return section;
  }

  return { ruleCheckSection };
}
