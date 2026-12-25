// Finds rule sentences whose conditions can't be checked from permit or PoD data, so they are listed for the
// agent instead of being saved as an invented check (ADR 0005). The local model labels each sentence's conditions;
// the code here decides what those labels mean and compares them with the translated steps.
import { ruleFields } from "../rule-fields.ts";
import type { FieldKey } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";
import { dateConditionsOn, isOtherwise, misplacedDates, otherwiseConditions, sameConditions } from "./date-steps.ts";
import { ownWords, quotedPassages } from "./rule-quotes.ts";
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
const arabicDate = /[\u0660-\u0669\u06F0-\u06F9]|يوم|أيام|ايام|أسبوع|اسبوع|أسابيع|شهر|أشهر|شهور|سنة|سنوات|عام|انته|ينتهي|تنتهي|صلاحي|صالح/;
const dateWords = /\b(?:expir\w*|valid(?:ity)?|due)\b|انته|ينتهي|تنتهي|صلاحي|صالح/i;
// Arabic digits and time words count too: code reads only English time phrases, so an Arabic one is listed.
const datePeriod = /\d|[\u0660-\u0669\u06F0-\u06F9]|\b(?:days?|weeks?|months?|years?|soon|tomorrow|yesterday|recently)\b|يوم|أيام|ايام|أسبوع|اسبوع|أسابيع|شهر|أشهر|شهور|سنة|سنوات|عام/i;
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
    // However the model labelled it, a negated date or time phrase is listed: its steps could check the opposite. So is
    // an Arabic one, because code reads only English time phrases.
    const isDated = datePeriod.test(clause) || dateWords.test(clause);
    const isNegatedTime = isDated && (hasNegation(clause) || arabicDate.test(clause)) && !kept.some(({ check }) => check === notTestable);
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

/**
 * Whether a step's condition is one the sentence states. A date compared with a day other than today needs a window
 * with that exact bound, and a window needs its exact bounds; the model's own offsets are never close enough.
 */
function fits(condition: Condition, wanted: SentenceCondition) {
  if (!covers(checkOf(condition), wanted.check)) return false;
  const offset = dateOffset(condition, wanted.check);
  if (!offset) return true;
  if (!wanted.window) return offset.days === 0;
  return windowConditions(wanted.check as FieldKey, wanted.window).some((bound) => sameConditions([bound], [condition]));
}

/** Whether one step checks a stated condition: a window in full, with no other comparison of that date. */
function satisfies({ when }: RuleStep, wanted: SentenceCondition) {
  if (!wanted.window) return when.some((condition) => fits(condition, wanted));
  return sameConditions(dateConditionsOn(when, wanted.check), windowConditions(wanted.check as FieldKey, wanted.window));
}

export { exactDays } from "./date-steps.ts";

/** A step's date comparisons that are the exact opposite of the earlier steps, under an "Otherwise" sentence. */
function otherwiseBounds(sentences: readonly CheckedSentence[], steps: readonly RuleStep[], index: number): Condition[] {
  const { when } = steps[index];
  const fields = [...new Set(when.flatMap((condition) =>
    condition.kind === "beforeToday" || condition.kind === "onOrAfterToday" ? [condition.field] : []))];
  return fields.flatMap((field) => {
    const opposite = otherwiseConditions(sentences, steps, index, field);
    const onField = dateConditionsOn(when, field);
    return opposite?.length && sameConditions(onField, opposite) ? onField : [];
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
  const isInvented = ({ when }: RuleStep, index: number) => {
    const opposite = otherwiseBounds(sentences, steps, index);
    return when.length ? !when.every((condition) => opposite.includes(condition) || isStated(condition)) : conditional.length === sentences.length;
  };
  const sourcesOf = ({ when }: RuleStep) => {
    const related = conditional.filter(({ conditions }) => conditions.some(({ check }) => when.some((item) => checkOf(item) === check)));
    if (related.length) return related;
    return conditional.length ? conditional : sentences;
  };
  return inOrder(sentences, [...dropped, ...steps.filter(isInvented).flatMap(sourcesOf),
    ...narrowOtherwise(sentences, steps), ...misplacedDates(sentences, steps)]);
}

/**
 * "Otherwise" sentences whose step checks something other than the exact opposite of the earlier steps, such as only
 * one of their conditions turned round. Such a step needs no condition: the first matching step wins. A step is the
 * sentence's when its reply is the sentence's quoted reply, or it is the last step and the sentence quotes nothing.
 */
function narrowOtherwise(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): CheckedSentence[] {
  return sentences.filter(isOtherwise).filter((sentence) => {
    const passages = quotedPassages(sentence.text);
    const isItsStep = (step: RuleStep, index: number) =>
      passages.length ? ownWords(step.reply, passages) !== null : index === steps.length - 1;
    // It must also come after every conditional step, or it replies before them.
    return steps.some((step, index) => isItsStep(step, index) && ((step.when.length > 0 &&
      !sameConditions(step.when, otherwiseBounds(sentences, steps, index))) || steps.slice(index + 1).some(({ when }) => when.length > 0)));
  });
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
