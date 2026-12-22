import { elementFactory } from "./dom";
import { checkResolution } from "./resolution-style";
import { fieldByKey } from "./rule-fields";
import type { Condition, RuleStep } from "./rule-steps";
import { ruleSources } from "./rules";

const dayCount = (days: number) => `${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"}`;
const dayText = (days: number | undefined) => !days ? "today" : days < 0 ? `${dayCount(days)} ago` : `${dayCount(days)} from today`;

function conditionText(condition: Condition): string {
  if (condition.kind === "permitCount") return `the customer has at least ${condition.atLeast} permits`;
  if (condition.kind === "found") {
    const source = condition.source === "permit" ? ruleSources.permit.toLowerCase() : ruleSources.pod;
    return condition.value ? `a ${source} was found` : `no ${source} was found`;
  }
  const label = fieldByKey(condition.field)?.label ?? condition.field;
  switch (condition.kind) {
    case "equals": return `${label} is ${condition.value}`;
    case "notEquals": return `${label} isn't ${condition.value}`;
    case "oneOf": return `${label} is one of ${condition.values.join(", ")}`;
    case "atLeast": return `${label} is at least ${condition.value}`;
    case "atMost": return `${label} is at most ${condition.value}`;
    case "beforeToday": return `${label} is before ${dayText(condition.days)}`;
    case "onOrAfterToday": return condition.days ? `${label} is ${dayText(condition.days)} or later` : `${label} is today or later`;
  }
}

export function stepText(step: RuleStep) {
  return { when: step.when.map(conditionText).join(" and ") || "Always", reply: step.reply };
}

export function stepList(page: Document, steps: readonly RuleStep[]): HTMLOListElement {
  const element = elementFactory(page);
  const list = element("ol");
  for (const step of steps) {
    const { when, reply } = stepText(step);
    const item = element("li");
    item.append(element("strong", "When"), ` ${when} → `, element("strong", "Reply"), ` “${reply}”`);
    if (step.replySource === "drafted") {
      item.append(element("p", "Drafted by AI · check the wording", "hint"));
      const warnings = checkResolution(reply);
      if (warnings.length) {
        const warningList = element("ul", undefined, "style-warnings");
        warningList.append(...warnings.map(({ message }) => element("li", message, "style-warning")));
        item.append(warningList);
      }
    }
    list.append(item);
  }
  return list;
}
