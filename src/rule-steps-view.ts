// A rule's steps in plain words, "When … → Reply …", for the Rules form preview and the library (ADR 0005).
import { elementFactory } from "./dom";
import { fieldByKey } from "./rule-fields";
import type { Condition, RuleStep } from "./rule-steps";
import { checkResolution } from "./resolution-style";
import { ruleSources } from "./rules";

const label = (key: string) => fieldByKey(key)?.label ?? key;
const sourceName = (source: keyof typeof ruleSources) => (source === "pod" ? "PoD card" : "parking permit");

/** One condition in plain words. */
export function conditionText(condition: Condition): string {
  switch (condition.kind) {
    case "equals": return `${label(condition.field)} is ${condition.value}`;
    case "notEquals": return `${label(condition.field)} isn't ${condition.value}`;
    case "oneOf": return `${label(condition.field)} is one of ${condition.values.join(", ")}`;
    case "atLeast": return `${label(condition.field)} is at least ${condition.value}`;
    case "atMost": return `${label(condition.field)} is at most ${condition.value}`;
    case "beforeToday": return `${label(condition.field)} is before today`;
    case "onOrAfterToday": return `${label(condition.field)} is today or later`;
    case "found": return condition.value ? `a ${sourceName(condition.source)} was found` : `no ${sourceName(condition.source)} was found`;
    case "permitCount": return `the customer has at least ${condition.atLeast} permits`;
  }
}

/** A step's condition and reply in plain words. */
export function stepText(step: RuleStep) {
  return {
    when: step.when.length ? `When ${step.when.map(conditionText).join(" and ")}` : "Always",
    reply: `Reply: ${step.reply}`,
  };
}

/** The steps as an ordered list. `withWarnings` adds style-check warnings under each reply (form preview). */
export function stepList(page: Document, steps: readonly RuleStep[], withWarnings = false) {
  const element = elementFactory(page);
  const list = element("ol", undefined, "rule-steps");
  for (const step of steps) {
    const text = stepText(step);
    const item = element("li");
    item.append(element("p", text.when, "rule-step-when"), element("blockquote", text.reply, "finder-resolution"));
    if (step.replySource === "drafted") item.append(element("p", "Drafted by AI · check the wording", "hint"));
    const warnings = withWarnings ? checkResolution(step.reply) : [];
    if (warnings.length) {
      const notes = element("ul", undefined, "style-warnings");
      notes.append(...warnings.map((warning) => element("li", warning.message)));
      item.append(notes);
    }
    list.append(item);
  }
  return list;
}
