// "Matching rules" section of the finder result: each applying rule with why it applies and its message.
import { elementFactory } from "./dom";
import type { AppliedRule, DataRecord, RuleMatches } from "./rules";
import { applicableRules, describeCondition } from "./rules";

const percent = (value: number) => `${Math.round(value * 100)}%`;

export interface RuleSectionActions {
  /** Puts the message into the resolution being written. */
  use(message: string, ruleId: string): void;
}

export function ruleRenderers(page: Document, actions: RuleSectionActions) {
  const element = elementFactory(page);

  function reasons(applied: AppliedRule, threshold: number) {
    const list = element("ul", undefined, "finder-reasoning");
    const { textMatch, rule, evidence } = applied;
    if (textMatch) {
      const parts = [`score ${percent(textMatch.score)} against a threshold of ${percent(threshold)}`];
      if (textMatch.semantic !== null) parts.push(`meaning similarity ${textMatch.semantic.toFixed(2)}`);
      if (textMatch.sharedTerms.length) parts.push(`shared terms: ${textMatch.sharedTerms.slice(0, 6).join(", ")}`);
      if (textMatch.serviceMatch) parts.push("same service");
      list.append(element("li", `The issue matches "${rule.appliesWhen}" (${parts.join("; ")}).`));
    }
    if (rule.condition) {
      list.append(element("li", `Condition met: ${describeCondition(rule.condition)}.`));
      list.append(...evidence.map((line) => element("li", line, "rule-evidence")));
    }
    return list;
  }

  function copyButton(message: string, status: HTMLElement) {
    const copy = element("button", "Copy message");
    copy.type = "button";
    copy.addEventListener("click", () => {
      const clipboard = page.defaultView?.navigator.clipboard;
      if (!clipboard) {
        status.textContent = "Copying isn't available here; select the message and copy it.";
        return;
      }
      void clipboard.writeText(message).then(
        () => (status.textContent = "Message copied."),
        () => (status.textContent = "Couldn't copy; select the message and copy it."),
      );
    });
    return copy;
  }

  function card(applied: AppliedRule, threshold: number) {
    const { rule } = applied;
    const article = element("article", undefined, "demo-record rule-match");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", rule.id, "classification"), element("span", rule.title));
    if (applied.textMatch) info.append(element("span", `Issue match ${percent(applied.textMatch.score)}`, "status"));
    if (rule.condition) info.append(element("span", "Permit data", "status"));
    const status = element("p", undefined, "hint");
    status.setAttribute("role", "status");
    const use = element("button", "Add to resolution");
    use.type = "button";
    use.addEventListener("click", () => actions.use(rule.message, rule.id));
    const buttons = element("div", undefined, "rule-actions");
    buttons.append(use, copyButton(rule.message, status));
    article.append(info, reasons(applied, threshold), element("blockquote", rule.message, "finder-resolution"), buttons, status);
    return article;
  }

  /** The section, or null when no rule applies and none is waiting for permit data. */
  function ruleSection(matches: RuleMatches | null | undefined, records: DataRecord[] | null) {
    if (!matches) return null;
    const { applied, waitingForData } = applicableRules(matches, records);
    if (!applied.length && !waitingForData) return null;
    const section = element("section", undefined, "finder-rules");
    section.id = "finder-rules";
    section.setAttribute("aria-label", "Matching rules");
    section.append(element("h4", `Matching rules (${applied.length})`, "finder-section-title"));
    section.append(...applied.map((rule) => card(rule, matches.threshold)));
    if (waitingForData) section.append(element("p", "Checking rules with permit data conditions once the permit lookup finishes…", "hint"));
    return section;
  }

  return { ruleSection };
}
