// Sets the date comparisons of translated steps from the rule's own words (ADR 0005). A step gets a window only when
// it translates the sentence that states it; an "Otherwise" step gets the exact opposite of the earlier steps, or is
// left for the conditions check to refuse. A window is never copied onto another step.
import type { FieldKey } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";
import { dateOffset, windowConditions, type DateWindow } from "./date-window.ts";
import { ownWords, quotedPassages } from "./rule-quotes.ts";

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

/**
 * The one sentence a step translates on a date field: the sentence whose quoted reply the step copies. A drafted reply
 * is matched only when one sentence states that date and the rule has no "Otherwise". Null when it can't be told,
 * because handing windows out by position swaps them when the model reorders the steps.
 */
export function stepSource<Sentence extends StatedSentence>(sentences: readonly Sentence[], step: RuleStep, field: string): Sentence | null {
  const quoting = sentences.filter(({ text }) => {
    const passages = quotedPassages(text);
    return passages.length > 0 && ownWords(step.reply, passages) !== null;
  });
  if (quoting.length) return quoting.length === 1 ? quoting[0] : null;
  const onField = sentences.filter(({ conditions }) => conditions.some(({ check }) => check === field));
  const isOnly = onField.length === 1 && onField[0].conditions.filter(({ check }) => check === field).length === 1;
  return isOnly && !sentences.some(isOtherwise) ? onField[0] : null;
}

/** The window a sentence states for a field, when it states exactly one. */
const ownWindow = (sentence: StatedSentence, field: string) => {
  const stated = sentence.conditions.filter(({ check }) => check === field);
  return stated.length === 1 ? stated[0].window ?? null : null;
};

/** One field's comparisons in every step: the window of the step's own sentence, or the opposite under "Otherwise". */
function exactField(sentences: readonly StatedSentence[], steps: readonly RuleStep[], field: FieldKey): RuleStep[] {
  if (!sentences.some(({ conditions }) => conditions.some(({ check, window }) => check === field && window))) return [...steps];
  const result: RuleStep[] = [];
  for (const step of steps) {
    const source = dateConditionsOn(step.when, field).length ? stepSource(sentences, step, field) : null;
    const window = source && ownWindow(source, field);
    const replacement = !source ? null : window ? windowConditions(field, window)
      : isOtherwise(source) ? otherwiseConditions(sentences, [...result, step], result.length, field) : null;
    result.push(replacement ? { ...step, when: replaceOn(step.when, field, replacement) } : step);
  }
  return result;
}

/** The window a step's comparisons of a field allow, whatever else it checks. */
function windowOf(when: readonly Condition[], field: string): DateWindow {
  const offsets = dateConditionsOn(when, field).map((condition) => dateOffset(condition, field)!);
  const from = offsets.filter(({ kind }) => kind === "onOrAfterToday").map(({ days }) => days);
  const before = offsets.filter(({ kind }) => kind === "beforeToday").map(({ days }) => days);
  return { ...(from.length ? { from: Math.max(...from) } : {}), ...(before.length ? { before: Math.min(...before) } : {}) };
}
const lower = ({ from }: DateWindow) => from ?? -Infinity;
const upper = ({ before }: DateWindow) => before ?? Infinity;
const overlaps = (a: DateWindow, b: DateWindow) => Math.max(lower(a), lower(b)) < Math.min(upper(a), upper(b));
const isInside = (a: DateWindow, b: DateWindow) => lower(a) >= lower(b) && upper(a) <= upper(b);

/**
 * Sentences whose date windows the steps don't keep apart: a step whose sentence can't be told, a step that compares
 * a date its own sentence doesn't state that way, or two overlapping windows in an order where the first match is
 * wrong. Overlapping windows need the narrower one first, or its reply is never used.
 */
export function misplacedDates<Sentence extends StatedSentence>(sentences: readonly Sentence[], steps: readonly RuleStep[]): Sentence[] {
  return dateFields(steps).flatMap((field) => {
    const windowed = sentences.filter((sentence) => sentence.conditions.some(({ check, window }) => check === field && window));
    if (!windowed.length) return [];
    const dated = steps.flatMap((step) => {
      if (!dateConditionsOn(step.when, field).length) return [];
      const source = stepSource(sentences, step, field);
      return source && isOtherwise(source) ? [] : [{ step, source }];
    });
    const wrong = dated.flatMap(({ step, source }) => {
      if (!source) return windowed;
      const window = ownWindow(source, field);
      const onField = dateConditionsOn(step.when, field);
      const isOwn = window ? sameConditions(onField, windowConditions(field as FieldKey, window))
        : source.conditions.some(({ check }) => check === field) && onField.every((condition) => dateOffset(condition, field)!.days === 0);
      return isOwn ? [] : [source];
    });
    const misordered = dated.flatMap(({ step, source }, index) => dated.slice(index + 1).flatMap((later) => {
      const [first, second] = [windowOf(step.when, field), windowOf(later.step.when, field)];
      return overlaps(first, second) && !isInside(first, second) ? [source ?? windowed[0], later.source ?? windowed[0]] : [];
    }));
    return [...wrong, ...misordered];
  });
}

/**
 * The steps with each date window set from the rule's own words. The model picks the field, but its bounds are often a
 * day out or missing ("within 2 weeks" with no check that the permit hasn't expired yet), so code sets them.
 */
export function exactDays(sentences: readonly StatedSentence[], steps: readonly RuleStep[]): RuleStep[] {
  return dateFields(steps).reduce((current, field) => exactField(sentences, current, field), [...steps]);
}
