// Finds rule sentences whose conditions can't be checked from permit or PoD data, so they are listed for the
// agent instead of being saved as an invented check (ADR 0005). The local model labels each sentence's conditions;
// the code here decides what those labels mean and compares them with the translated steps.
import { ruleFields } from "../rule-fields.ts";
import type { FieldKey } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";
import { dateOffset, dateWindow, hasNegation, windowConditions, type DateWindow } from "./date-window.ts";
import { readQuotes } from "./rule-quotes.ts";

export const notTestable = "cannot be tested";
const permitFound = "permit found";
const podFound = "PoD card found";
const numberOfPermits = "number of permits";
/** What the model can choose for a condition. */
export const conditionChecks: readonly string[] = [
  notTestable, permitFound, podFound, numberOfPermits, ...ruleFields.map((field) => field.key),
];

export interface SentenceCondition {
  /** The condition as written in the sentence. */
  words: string;
  check: string;
  /** Set when a date condition counts days or weeks from today: the exact dates a step must check, set from the words. */
  window?: DateWindow;
}
export interface CheckedSentence {
  text: string;
  conditions: SentenceCondition[];
}

/** Splits a rule into sentences and lines. A quoted reply stays in the sentence that introduces it. */
export function ruleSentences(text: string): string[] {
  const { spans } = readQuotes(text);
  const sentences: string[] = [];
  let start = 0;
  const endAt = (end: number) => {
    const sentence = text.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
  };
  for (let index = 0; index < text.length; index++) {
    if (spans.some((span) => index >= span.start && index < span.end)) continue;
    const wasClosed = spans.some(({ end }) => index === end);
    const rest = text.slice(index + 1);
    const endsSentence = text[index] === "\n" || (/[.!?]/.test(text[index]) && /^(?:\s|$)/.test(rest)) ||
      (wasClosed && /[.!?]/.test(text[index - 1]) && /^\s+\p{Lu}/u.test(rest));
    if (endsSentence) endAt(index + 1);
  }
  endAt(text.length);
  return sentences;
}

const plain = (text: string) => text.replace(/[“”«»]/g, '"').replace(/[‘’]/g, "'").toLowerCase();
const quotedText = /"([^"]*)(?:"|$)/g;
const joiningWords = /^(?:and|or|but|if|when|unless)?$/i;
// "Tell the customer to wait" is what to do, not a condition; "the customer asks for a refund" is one.
const instruction = /^(?:then |please |also )*(?:tell|say|reply|respond|ask|explain|advise|inform|apologise|give|direct|remind|let|send)\b/i;
// A title such as "PoD card renewal" names a kind of request; it doesn't say when the rule applies.
const topicName = /^(?:(?:the|an?|for|of|and|parking|permits?|pod|cards?|renew(?:al|ing)?|modify(?:ing)?|modification|apply(?:ing)?|application|requests?|help|information|general)\s*)+$/i;
// A date condition with a time phrase is checked only when code can set every bound from its words (date-window.ts), so
// "more than 90 days ago" can be checked, but "within 3 months", "before 2020" or "recently" can't.
const dateWords = /\b(?:expir\w*|valid(?:ity)?|due)\b/i;
const datePeriod = /\d|\b(?:days?|weeks?|months?|years?|soon|tomorrow|yesterday|recently)\b/i;
const dateChecks = new Set<string>(ruleFields.filter((field) => field.type === "date").map((field) => field.key));

/** Words of a quoted reply are not a condition, unless the same words are also outside the quotation marks. */
function isOnlyQuoted(words: string, sentence: string) {
  const text = plain(sentence);
  const wanted = plain(words).replace(/"/g, "").trim();
  return [...text.matchAll(quotedText)].some(([, quoted]) => quoted.includes(wanted)) && !text.replace(quotedText, " ").includes(wanted);
}

/** A sentence without its quoted replies, whose words are what to say rather than when. */
function unquoted(text: string) {
  return readQuotes(text).spans.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text);
}

function readCondition(value: unknown, clause: string): SentenceCondition | null {
  const { words, check } = (value ?? {}) as Record<string, unknown>;
  if (typeof words !== "string" || typeof check !== "string" || !conditionChecks.includes(check)) return null;
  const trimmed = words.trim();
  if (!dateChecks.has(check)) return { words: trimmed, check };
  // Code can't tell which way a step compares a date in "hasn't expired yet", so a negated date is listed.
  if (hasNegation(trimmed) || hasNegation(clause)) return { words: trimmed, check: notTestable };
  if (!datePeriod.test(trimmed)) return { words: trimmed, check };
  const window = dateWindow(trimmed, clause);
  return window ? { words: trimmed, check, window } : { words: trimmed, check: notTestable };
}

/** The model's labels matched to the sentences it was given, or null when any part is missing or malformed. */
export function readSentenceConditions(raw: unknown, sentences: readonly string[]): CheckedSentence[] | null {
  const items = (raw as { sentences?: unknown } | null)?.sentences;
  if (!Array.isArray(items) || items.length !== sentences.length) return null;
  const checked: CheckedSentence[] = [];
  for (const [index, text] of sentences.entries()) {
    const values = items[index]?.conditions;
    const clause = unquoted(text);
    const conditions = Array.isArray(values) ? values.map((value) => readCondition(value, clause)) : [null];
    if (!conditions.every((condition) => condition !== null)) return null;
    const kept = conditions.filter(({ words }) =>
      !joiningWords.test(words) && !instruction.test(words) && !(words === text && topicName.test(text)) && !isOnlyQuoted(words, text));
    // However the model labelled it, a negated date or time phrase is listed: its steps could check the opposite.
    const isNegatedTime = (datePeriod.test(clause) || dateWords.test(clause)) && hasNegation(clause) &&
      !kept.some(({ check }) => check === notTestable);
    checked.push({ text, conditions: isNegatedTime ? [...kept, { words: text, check: notTestable }] : kept });
  }
  return checked;
}

function checkOf(condition: Condition): string {
  if (condition.kind === "found") return condition.source === "permit" ? permitFound : podFound;
  return condition.kind === "permitCount" ? numberOfPermits : condition.field;
}

/** Whether a step's check covers a condition. Reading a permit or card field also shows that the record was found. */
const covers = (used: string, wanted: string) => used === wanted ||
  (wanted === permitFound && (used === numberOfPermits || used.startsWith("permit."))) ||
  (wanted === podFound && used.startsWith("pod."));

const sameWindow = (a: readonly Condition[], b: readonly Condition[]) =>
  a.length === b.length && a.every((condition) => b.some((other) => JSON.stringify(other) === JSON.stringify(condition)));

/** The step's date conditions on a field. */
const dateConditionsOn = (when: readonly Condition[], field: string) => when.filter((condition) => dateOffset(condition, field));

/**
 * Whether a step's condition is one the sentence states. A date compared with a day other than today needs a window
 * with that exact bound, and a window needs its exact bounds; the model's own offsets are never close enough.
 */
function fits(condition: Condition, wanted: SentenceCondition) {
  if (!covers(checkOf(condition), wanted.check)) return false;
  const offset = dateOffset(condition, wanted.check);
  if (!offset) return true;
  if (!wanted.window) return offset.days === 0;
  return windowConditions(wanted.check as FieldKey, wanted.window).some((bound) => sameWindow([bound], [condition]));
}

/** Whether one step checks a stated condition: a window in full, with no other comparison of that date. */
function satisfies({ when }: RuleStep, wanted: SentenceCondition) {
  if (!wanted.window) return when.some((condition) => fits(condition, wanted));
  return sameWindow(dateConditionsOn(when, wanted.check), windowConditions(wanted.check as FieldKey, wanted.window));
}

/** How far a step's date comparisons are from a window's bounds, to tell which sentence the model translated. */
function distance(conditions: readonly Condition[], field: FieldKey, window: DateWindow) {
  const bounds = windowConditions(field, window).map((bound) => dateOffset(bound, field)!);
  return conditions.reduce((total, condition) => {
    const { kind, days } = dateOffset(condition, field)!;
    const near = bounds.filter((bound) => bound.kind === kind).map((bound) => Math.abs(bound.days - days));
    return total + (near.length ? Math.min(...near) : maxDistance);
  }, 0);
}
const maxDistance = 100_000;

/** The one window the step's comparisons of `field` translate, or null when the rule leaves that unclear. */
function windowFor(conditions: readonly Condition[], field: FieldKey, stated: readonly SentenceCondition[]): DateWindow | null {
  const onField = stated.filter((wanted) => wanted.check === field);
  const isPlain = conditions.every((condition) => dateOffset(condition, field)!.days === 0);
  if (isPlain && onField.some((wanted) => !wanted.window)) return null;
  const windows = [...new Map(onField.flatMap(({ window }) => window ? [[JSON.stringify(window), window] as const] : [])).values()];
  if (windows.length < 2) return windows[0] ?? null;
  const distances = windows.map((window) => distance(conditions, field, window));
  const nearest = Math.min(...distances);
  return distances.filter((value) => value === nearest).length === 1 ? windows[distances.indexOf(nearest)] : null;
}

/**
 * The steps with each date window set from the rule's own words. The model picks the field, but its bounds are often
 * a day out or missing ("within 2 weeks" with no check that the permit hasn't expired yet), so code replaces them.
 */
export function exactDays(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): RuleStep[] {
  const stated = sentences.flatMap(({ conditions }) => conditions);
  return steps.map((step) => {
    const fields = [...new Set(step.when.flatMap((condition) =>
      condition.kind === "beforeToday" || condition.kind === "onOrAfterToday" ? [condition.field] : []))];
    const when = fields.reduce((conditions, field) => {
      const onField = dateConditionsOn(conditions, field);
      const window = windowFor(onField, field, stated);
      if (!window) return conditions;
      const at = conditions.indexOf(onField[0]);
      const others = conditions.filter((condition) => !onField.includes(condition));
      return [...others.slice(0, at), ...windowConditions(field, window), ...others.slice(at)];
    }, step.when);
    return { ...step, when };
  });
}

const inOrder = (sentences: readonly CheckedSentence[], chosen: readonly CheckedSentence[]) =>
  [...new Set(sentences.filter((sentence) => chosen.includes(sentence)).map(({ text }) => text))];

/** Sentences with a condition that permit and PoD data can't answer. */
export function untestableSentences(sentences: readonly CheckedSentence[]): string[] {
  return inOrder(sentences, sentences.filter(({ conditions }) => conditions.some(({ check }) => check === notTestable)));
}

/** Sentences the steps don't match: a condition no step checks, or a step that checks something no sentence says. */
export function mismatchedSentences(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): string[] {
  const conditional = sentences.filter(({ conditions }) => conditions.length);
  const stated = conditional.flatMap(({ conditions }) => conditions);
  const used = steps.flatMap(({ when }) => when);
  const dropped = conditional.filter(({ conditions }) => conditions.some((wanted) =>
    wanted.window ? !steps.some((step) => satisfies(step, wanted)) : !used.some((item) => fits(item, wanted))));
  const isStated = (condition: Condition) => (condition.kind === "found" && condition.value) ||
    stated.some((wanted) => fits(condition, wanted));
  // A step without conditions always replies, so some sentence must have no condition.
  const isInvented = ({ when }: RuleStep) => (when.length ? !when.every(isStated) : conditional.length === sentences.length);
  const sourcesOf = ({ when }: RuleStep) => {
    const related = conditional.filter(({ conditions }) => conditions.some(({ check }) => when.some((item) => checkOf(item) === check)));
    if (related.length) return related;
    return conditional.length ? conditional : sentences;
  };
  return inOrder(sentences, [...dropped, ...steps.filter(isInvented).flatMap(sourcesOf)]);
}

/** A window in the translating model's own JSON, where every value is a string. */
function windowNote(check: string, window: DateWindow | undefined) {
  if (!window) return "";
  const shapes = windowConditions(check as FieldKey, window).map((condition) => dateOffset(condition, check)!)
    .map(({ kind, days }) => JSON.stringify({ kind, field: check, ...(days ? { days: String(days) } : {}) }));
  return `, checked by exactly these conditions: ${shapes.join(" and ")}`;
}

/** Each stated condition with its check, for a second translation when the first didn't match them. */
export function conditionNotes(sentences: readonly CheckedSentence[]): string {
  const notes = sentences.flatMap(({ conditions }) => conditions.map(({ words, check, window }) => `- "${words}" -> ${check}${windowNote(check, window)}`));
  return notes.length
    ? `The rule states only these conditions. Check each one and add no others:\n${notes.join("\n")}`
    : "The rule states no conditions, so leave the conditions of its step empty.";
}
