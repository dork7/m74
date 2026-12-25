import { copyTextButton, elementFactory } from "./dom";
import { checkSubjects, evaluateRule, isRuleTopic, problemMessage, ruleTopics, uaeToday, type RuleStep, type RuleTopic, type StepResult } from "./rule-steps";
import type { RuleSectionActions } from "./rule-render";
import { isDateConfirmed, type DataRecord, type Rule } from "./rules";

const noDataHint = "Rule checks need permit or PoD data. Add the customer's Emirates ID or application ID to the issue.";
type ConfirmedRule = Rule & { topic: RuleTopic; steps: RuleStep[] };

export function checkedRuleRenderers(page: Document, actions: RuleSectionActions) {
  const element = elementFactory(page);

  function topicPicker(topic: RuleTopic | null, onTopic: (topic: RuleTopic | null) => void) {
    const row = element("div", undefined, "rule-actions");
    const label = element("label", "Request type");
    const select = element("select");
    select.id = label.htmlFor = "finder-rule-topic";
    for (const [value, text] of [["", "Not detected"], ...Object.entries(ruleTopics)]) {
      const option = element("option", text);
      option.value = value;
      select.append(option);
    }
    select.value = topic ?? "";
    select.addEventListener("change", () => onTopic(isRuleTopic(select.value) ? select.value : null));
    row.append(label, select);
    return row;
  }

  function copyStatus() {
    const status = element("span");
    status.setAttribute("role", "status");
    return status;
  }

  function replyCard(rule: Rule, subject: string, reply: Extract<StepResult, { status: "reply" }>) {
    const card = element("article", undefined, "demo-record rule-match");
    const header = element("p", undefined, "record-info");
    header.append(element("strong", rule.title), element("span", subject), element("span", `Step ${reply.step}`, "status"));
    const buttons = element("div", undefined, "rule-actions");
    const add = element("button", "Add to resolution");
    add.type = "button";
    add.addEventListener("click", () => actions.use(reply.text, rule.id));
    const status = copyStatus();
    buttons.append(add, copyTextButton(page, reply.text, status), status);
    card.append(header, element("blockquote", reply.text, "finder-resolution"), buttons);
    return card;
  }

  function appendResults(section: HTMLElement, heading: HTMLElement, rules: ConfirmedRule[], records: DataRecord[], topic: RuleTopic | null) {
    if (!records.length) {
      section.append(element("p", noDataHint, "hint"));
      return;
    }
    const subjects = checkSubjects(records);
    const today = uaeToday();
    const results = rules.flatMap((rule) => subjects.map((subject) => ({
      rule, label: subject.label, check: evaluateRule(rule.steps, subject, today),
    })));
    if (!topic) section.append(element("p", "Choose the request type to check its rules.", "hint"));
    const replies: string[] = [];
    const nonMatches: HTMLElement[] = [];
    for (const { rule, label, check } of results) {
      if (check.status === "reply") {
        section.append(replyCard(rule, label, check));
        replies.push(check.text);
      } else if (check.status === "cannot-check") {
        const card = element("article", undefined, "demo-notice rule-problem");
        card.append(element("strong", label), element("p", problemMessage(check.problem, rule.title)));
        section.append(card);
      } else {
        const row = element("details", undefined, "rule-not-applying");
        row.append(element("summary", `${rule.title} · ${label} — doesn't apply`));
        nonMatches.push(row);
      }
    }
    section.append(...nonMatches);
    if (replies.length) {
      const status = copyStatus();
      const buttons = element("div", undefined, "rule-actions");
      buttons.append(copyTextButton(page, replies.join("\n\n"), status, "Copy responses"), status);
      heading.append(buttons);
    }
  }

  function checkedRuleSection(rules: Rule[], records: DataRecord[] | null, topic: RuleTopic | null, onTopic: (topic: RuleTopic | null) => void) {
    // A rule whose date check isn't confirmed (saved before it, or not cleared by it) is never run.
    const confirmed = rules.filter((rule): rule is ConfirmedRule =>
      rule.active && isRuleTopic(rule.topic) && Boolean(rule.steps?.length) && isDateConfirmed(rule));
    if (!confirmed.length) return null;
    const section = element("section", undefined, "finder-rules");
    section.id = "finder-rule-checks";
    section.setAttribute("aria-labelledby", "finder-rule-checks-title");
    const heading = element("div", undefined, "record-info");
    const title = element("h4", "Rule checks", "finder-section-title");
    title.id = "finder-rule-checks-title";
    heading.append(title);
    section.append(heading, topicPicker(topic, onTopic));
    if (records === null) {
      section.append(element("p", "Rule checks run once the permit lookup finishes…", "hint"));
    } else {
      appendResults(section, heading, confirmed.filter((rule) => rule.topic === topic || rule.topic === "any"), records, topic);
    }
    return section;
  }

  return { checkedRuleSection };
}
