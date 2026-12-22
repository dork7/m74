// Sets the date comparisons of translated steps from the rule's own words (ADR 0005). A step gets a window only when
// it translates the sentence that states it; an "Otherwise" step gets the exact opposite of the earlier steps, or is
// left for the conditions check to refuse. A window is never copied onto another step.
import type { FieldKey } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";
import { dateOffset, windowConditions, type DateWindow } from "./date-window.ts";

/** What the steps code needs from a rule sentence: its text and its stated conditions. */
interface StatedSentence {
  text: string;
  conditions: readonly { check: string; window?: DateWindow }[];
}

// "Otherwise, reply …" and "In all other cases, …" reply when no earlier step did.
const otherwiseWords = /\b(?:otherwise|else|in (?:all|any|every) other cases?|for (?:all|any|every) other cases?|all other cases)\b/i;
export const isOtherwise = ({ text, conditions }: StatedSentence) => conditions.length === 0 && otherwiseWords.test(text);

export const sameConditions = (a: readonly Condition[], b: readonly Condition[]) =>
  a.length === b.length && a.every((condition) => b.some((other) => JSON.stringify(other) === JSON.stringify(condition)));

/** The step's date conditions on a field. */
export const dateConditionsOn = (when: readonly Condition[], field: string) => when.filter((condition) => dateOffset(condition, field));

const dateFields = (steps: readonly RuleStep[]) => [...new Set(steps.flatMap(({ when }) => when.flatMap((condition) =>
  condition.kind === "beforeToday" || condition.kind === "onOrAfterToday" ? [condition.field] : [])))];

/**
 * Whether a step's comparisons look like the model's copy of a window: each has a bound of the same kind, and at least
 * one is within a day of it ("more than 90 days ago" as 91 days, or "within 2 weeks" with its lower bound left out).
 */
function isNear(conditions: readonly Condition[], field: FieldKey, window: DateWindow) {
  const bounds = windowConditions(field, window).map((bound) => dateOffset(bound, field)!);
  const offsets = conditions.map((condition) => dateOffset(condition, field)!);
  const sameKind = offsets.map(({ kind, days }) => bounds.filter((bound) => bound.kind === kind).map((bound) => Math.abs(bound.days - days)));
  return sameKind.every((gaps) => gaps.length > 0) && sameKind.some((gaps) => Math.min(...gaps) <= 1);
}

/** The window a step checks on a field when it checks nothing else, or null. */
function onlyWindow({ when }: RuleStep, field: string): DateWindow | null {
  const offsets = when.map((condition) => dateOffset(condition, field));
  if (!offsets.length || offsets.some((offset) => !offset)) return null;
  const daysOf = (kind: string) => offsets.flatMap((offset) => (offset?.kind === kind ? [offset.days] : []));
  const [from, before] = [daysOf("onOrAfterToday"), daysOf("beforeToday")];
  return {
    ...(from.length ? { from: Math.max(...from) } : {}),
    ...(before.length ? { before: Math.min(...before) } : {}),
  };
}

/**
 * The dates not in any of the windows, as one window, or null when they are two stretches (an "or"). "none" means the
 * windows leave out no date.
 */
function complement(windows: readonly DateWindow[]): DateWindow | "none" | null {
  const spans = windows.map(({ from, before }) => [from ?? -Infinity, before ?? Infinity] as const).sort((a, b) => a[0] - b[0]);
  const gaps: [number, number][] = [];
  let reached = -Infinity;
  for (const [from, before] of spans) {
    if (from > reached) gaps.push([reached, from]);
    reached = Math.max(reached, before);
  }
  if (reached < Infinity) gaps.push([reached, Infinity]);
  if (gaps.length === 0) return "none";
  if (gaps.length > 1) return null;
  const [[from, before]] = gaps;
  return { ...(from > -Infinity ? { from } : {}), ...(before < Infinity ? { before } : {}) };
}

/**
 * What an "Otherwise" step must check on a field: the exact opposite of every earlier step that compares that date,
 * which is only exact when those steps compare nothing else. When the opposite is two stretches, the step checks
 * nothing on the field: the first matching step wins, so an unconditional step after them is that opposite. Null
 * when no exact opposite exists, so the step is left for the conditions check to refuse.
 */
export function otherwiseConditions(sentences: readonly StatedSentence[], steps: readonly RuleStep[], index: number, field: FieldKey): Condition[] | null {
  if (!sentences.some(isOtherwise)) return null;
  const earlier = steps.slice(0, index).filter(({ when }) => dateConditionsOn(when, field).length);
  const windows = earlier.map((step) => onlyWindow(step, field));
  if (!earlier.length || windows.some((window) => !window)) return null;
  const opposite = complement(windows as DateWindow[]);
  if (opposite === "none") return null;
  return opposite ? windowConditions(field, opposite) : [];
}

function replaceOn(when: readonly Condition[], field: string, replacement: readonly Condition[]): Condition[] {
  const onField = dateConditionsOn(when, field);
  const at = when.indexOf(onField[0]);
  const others = when.filter((condition) => !onField.includes(condition));
  return [...others.slice(0, at), ...replacement, ...others.slice(at)];
}

/** One field's comparisons in every step, set in rule order: a sentence's window once, then any "Otherwise" step. */
function exactField(sentences: readonly StatedSentence[], steps: readonly RuleStep[], field: FieldKey): RuleStep[] {
  const stated = sentences.flatMap(({ conditions }) => conditions).filter(({ check }) => check === field);
  const windows = stated.flatMap(({ window }) => (window ? [window] : []));
  if (!windows.length) return [...steps];
  const hasPlain = stated.some(({ window }) => !window);
  let next = 0;
  const result: RuleStep[] = [];
  for (const step of steps) {
    const onField = dateConditionsOn(step.when, field);
    const isPlain = onField.every((condition) => dateOffset(condition, field)!.days === 0);
    const match = onField.length && !(isPlain && hasPlain)
      ? windows.findIndex((window, index) => index >= next && isNear(onField, field, window)) : -1;
    if (match >= 0) {
      next = match + 1;
      result.push({ ...step, when: replaceOn(step.when, field, windowConditions(field, windows[match])) });
      continue;
    }
    const opposite = onField.length && next === windows.length && !(isPlain && hasPlain)
      ? otherwiseConditions(sentences, [...result, step], result.length, field) : null;
    result.push(opposite ? { ...step, when: replaceOn(step.when, field, opposite) } : step);
  }
  return result;
}

/**
 * The steps with each date window set from the rule's own words. The model picks the field, but its bounds are often a
 * day out or missing ("within 2 weeks" with no check that the permit hasn't expired yet), so code sets them.
 */
export function exactDays(sentences: readonly StatedSentence[], steps: readonly RuleStep[]): RuleStep[] {
  return dateFields(steps).reduce((current, field) => exactField(sentences, current, field), [...steps]);
}
