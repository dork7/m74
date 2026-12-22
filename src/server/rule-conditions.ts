// Finds rule sentences whose conditions can't be checked from permit or PoD data, so they are listed for the
// agent instead of being saved as an invented check (ADR 0005). The local model labels each sentence's conditions;
// the code here decides what those labels mean and compares them with the translated steps.
import { ruleFields } from "../rule-fields.ts";
import { maxDayOffset, type Condition, type RuleStep } from "../rule-steps.ts";
import { readQuotes } from "./rule-quotes.ts";

export const notTestable = "cannot be tested";
const permitFound = "permit found";
const podFound = "PoD card found";
const numberOfPermits = "number of permits";
/** What the model can choose for a condition. */
export const conditionChecks: readonly string[] = [
  notTestable, permitFound, podFound, numberOfPermits, ...ruleFields.map((field) => field.key),
];

/** A number of days from today in a date condition. `sign` is -1 for the past, 1 for the future, 0 when unclear. */
export interface DayCount {
  count: number;
  sign: -1 | 0 | 1;
  /** Whether the counted day itself meets the condition ("at least", "within"), or not ("more than"); unset when unclear. */
  includesDay?: boolean;
}
export interface SentenceCondition {
  /** The condition as written in the sentence. */
  words: string;
  check: string;
  /** Set when a date condition counts days or weeks from today, which a step must then compare with the same day. */
  days?: DayCount;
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
// Date fields are compared with today or a number of days from it, so "more than 90 days ago" can be checked, but
// "within 3 months", "before 2020" or "recently" can't.
const datePeriod = /\d|\b(?:days?|weeks?|months?|years?|soon|tomorrow|yesterday|recently)\b/i;
const dayPeriod = /\b(\d+) ?(days?|weeks?)\b/gi;
const daysPerWeek = 7;
const pastWords = /\b(?:ago|before today|last|past|earlier)\b/i;
const futureWords = /\b(?:from (?:today|now)|after today|next|later|ahead|within|in)\b/i;
const includingWords = /\b(?:at least|at most|no (?:more|less|fewer) than|or (?:more|less|longer|earlier|later)|within|up to)\b/i;
const excludingWords = /\b(?:more|less|fewer|longer|shorter|older|newer) than\b|\b(?:over|under)\b/i;
const dateChecks = new Set<string>(ruleFields.filter((field) => field.type === "date").map((field) => field.key));

/** Words of a quoted reply are not a condition, unless the same words are also outside the quotation marks. */
function isOnlyQuoted(words: string, sentence: string) {
  const text = plain(sentence);
  const wanted = plain(words).replace(/"/g, "").trim();
  return [...text.matchAll(quotedText)].some(([, quoted]) => quoted.includes(wanted)) && !text.replace(quotedText, " ").includes(wanted);
}

/** The single count of days or weeks in a date condition, or null when it has another period, date or number. */
function dayCount(words: string): DayCount | null {
  const periods = [...words.matchAll(dayPeriod)];
  if (periods.length !== 1 || datePeriod.test(words.replace(dayPeriod, " "))) return null;
  const [, number, unit] = periods[0];
  const sign = pastWords.test(words) ? -1 : futureWords.test(words) ? 1 : 0;
  const includesDay = includingWords.test(words) ? true : excludingWords.test(words) ? false : undefined;
  return { count: Number(number) * (/^w/i.test(unit) ? daysPerWeek : 1), sign, ...(includesDay === undefined ? {} : { includesDay }) };
}

function readCondition(value: unknown): SentenceCondition | null {
  const { words, check } = (value ?? {}) as Record<string, unknown>;
  if (typeof words !== "string" || typeof check !== "string" || !conditionChecks.includes(check)) return null;
  const trimmed = words.trim();
  if (!dateChecks.has(check) || !datePeriod.test(trimmed)) return { words: trimmed, check };
  const days = dayCount(trimmed);
  return days ? { words: trimmed, check, days } : { words: trimmed, check: notTestable };
}

/** The model's labels matched to the sentences it was given, or null when any part is missing or malformed. */
export function readSentenceConditions(raw: unknown, sentences: readonly string[]): CheckedSentence[] | null {
  const items = (raw as { sentences?: unknown } | null)?.sentences;
  if (!Array.isArray(items) || items.length !== sentences.length) return null;
  const checked: CheckedSentence[] = [];
  for (const [index, text] of sentences.entries()) {
    const values = items[index]?.conditions;
    const conditions = Array.isArray(values) ? values.map(readCondition) : [null];
    if (!conditions.every((condition) => condition !== null)) return null;
    checked.push({ text, conditions: conditions.filter(({ words }) =>
      !joiningWords.test(words) && !instruction.test(words) && !(words === text && topicName.test(text)) && !isOnlyQuoted(words, text)) });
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
 * Whether a step's condition compares a date with the day the sentence counts, or with today when it counts none. The
 * count may be one day out, because "more than 90 days ago" and "at least 91 days ago" are the same check.
 */
function sameDay(condition: Condition, { check, days }: SentenceCondition) {
  if (!dateChecks.has(check)) return true;
  const offset = condition.kind === "beforeToday" || condition.kind === "onOrAfterToday" ? condition.days : undefined;
  if (!days || offset === undefined) return !days && offset === undefined;
  return Math.abs(Math.abs(offset) - days.count) <= 1 && (days.sign === 0 || Math.sign(offset) === days.sign);
}

const fits = (condition: Condition, wanted: SentenceCondition) => covers(checkOf(condition), wanted.check) && sameDay(condition, wanted);

/**
 * The offset that checks `days` exactly: beforeToday is true before the offset's day, onOrAfterToday from it on. So the
 * counted day moves one on when beforeToday must include it or onOrAfterToday must leave it out.
 */
function exactOffset(kind: "beforeToday" | "onOrAfterToday", { count, sign, includesDay }: DayCount): number | undefined {
  if (!sign || includesDay === undefined) return undefined;
  return sign * count + (includesDay === (kind === "beforeToday") ? 1 : 0);
}

/**
 * The steps with each day count set from the rule's own words. The model picks the field and direction, but it is often
 * one day out at the boundary ("more than 90 days ago" as 91 days). Counts the words leave unclear stay as they are.
 */
export function exactDays(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): RuleStep[] {
  const stated = sentences.flatMap(({ conditions }) => conditions);
  const exact = (condition: Condition): Condition => {
    if ((condition.kind !== "beforeToday" && condition.kind !== "onOrAfterToday") || condition.days === undefined) return condition;
    const offsets = new Set(stated.filter((wanted) => wanted.days && fits(condition, wanted))
      .map((wanted) => exactOffset(condition.kind as "beforeToday" | "onOrAfterToday", wanted.days!)));
    const [days] = offsets;
    if (offsets.size !== 1 || days === undefined || Math.abs(days) > maxDayOffset) return condition;
    return days ? { ...condition, days } : { kind: condition.kind, field: condition.field };
  };
  return steps.map((step) => ({ ...step, when: step.when.map(exact) }));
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
  const dropped = conditional.filter(({ conditions }) => conditions.some((wanted) => !used.some((item) => fits(item, wanted))));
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

const dayNote = (days: DayCount | undefined) => !days ? ""
  : `, compared with the day ${days.count} days ${days.sign < 0 ? "before" : days.sign > 0 ? "after" : "from"} today`;

/** Each stated condition with its check, for a second translation when the first didn't match them. */
export function conditionNotes(sentences: readonly CheckedSentence[]): string {
  const notes = sentences.flatMap(({ conditions }) => conditions.map(({ words, check, days }) => `- "${words}" -> ${check}${dayNote(days)}`));
  return notes.length
    ? `The rule states only these conditions. Check each one and add no others:\n${notes.join("\n")}`
    : "The rule states no conditions, so leave the conditions of its step empty.";
}
