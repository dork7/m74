// Finds rule sentences whose conditions can't be checked from permit or PoD data, so they are listed for the
// agent instead of being saved as an invented check (ADR 0005). The local model labels each sentence's conditions;
// the code here decides what those labels mean and compares them with the translated steps.
// Date and time conditions are blocked for now (date-sentences.ts): a date field is never a check here.
import { isTimeField, ruleFields } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";
import { wordsStateTime } from "./date-sentences.ts";
import { ownWords, quotedPassages, readQuotes } from "./rule-quotes.ts";

export const notTestable = "cannot be tested";
const permitFound = "permit found";
const podFound = "PoD card found";
const numberOfPermits = "number of permits";
const dateChecks = new Set<string>(ruleFields.filter(isTimeField).map((field) => field.key));
/** What the model can choose for a condition. Date fields are left out: no date condition can be checked for now. */
export const conditionChecks: readonly string[] = [
  notTestable, permitFound, podFound, numberOfPermits, ...ruleFields.map((field) => field.key).filter((key) => !dateChecks.has(key)),
];

export interface SentenceCondition {
  /** The condition as written in the sentence. */
  words: string;
  check: string;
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
/** Words of a quoted reply are not a condition, unless the same words are also outside the quotation marks. */
function isOnlyQuoted(words: string, sentence: string) {
  const text = plain(sentence);
  const wanted = plain(words).replace(/"/g, "").trim();
  return [...text.matchAll(quotedText)].some(([, quoted]) => quoted.includes(wanted)) && !text.replace(quotedText, " ").includes(wanted);
}

function readCondition(value: unknown, readsTimeWords: boolean): SentenceCondition | null {
  const { words, check } = (value ?? {}) as Record<string, unknown>;
  if (typeof words !== "string" || typeof check !== "string" || !(conditionChecks.includes(check) || dateChecks.has(check))) return null;
  // However the model labelled it, a date or time condition can't be checked for now: by its field or by its words.
  return { words: words.trim(), check: dateChecks.has(check) || (readsTimeWords && wordsStateTime(words)) ? notTestable : check };
}

/**
 * The model's answers placed by their sentence number, or null when one is missing, repeated or out of range. The model
 * doesn't always answer in order: by position, a condition could land on the wrong sentence.
 */
function inSentenceOrder(items: unknown, count: number): { conditions?: unknown }[] | null {
  if (!Array.isArray(items) || items.length !== count) return null;
  const ordered: ({ conditions?: unknown } | undefined)[] = Array.from({ length: count }, () => undefined);
  for (const item of items) {
    const number = (item as { number?: unknown } | null)?.number;
    if (typeof number !== "number" || !Number.isInteger(number) || number < 1 || number > count || ordered[number - 1]) return null;
    ordered[number - 1] = item as { conditions?: unknown };
  }
  return ordered as { conditions?: unknown }[];
}

/**
 * The model's labels matched to the sentences it was given, or null when any part is missing or malformed.
 * `readsTimeWords` false leaves dates to the date check (date-check.ts), which has already run, so an answer of "no
 * date" from the agent isn't overruled by code reading the same words again. A label with a time field still can't be
 * checked.
 */
export function readSentenceConditions(raw: unknown, sentences: readonly string[], readsTimeWords = true): CheckedSentence[] | null {
  const items = inSentenceOrder((raw as { sentences?: unknown } | null)?.sentences, sentences.length);
  if (!items) return null;
  const checked: CheckedSentence[] = [];
  for (const [index, text] of sentences.entries()) {
    const values = items[index].conditions;
    const conditions = Array.isArray(values) ? values.map((value) => readCondition(value, readsTimeWords)) : [null];
    if (!conditions.every((condition) => condition !== null)) return null;
    // Words of a quoted reply or an instruction ("tell them to renew it now") are never a condition. A time condition
    // is never dropped otherwise: code may list more than the model does, never less.
    const kept = conditions.filter(({ words }) => !isOnlyQuoted(words, text) && !instruction.test(words) &&
      ((readsTimeWords && wordsStateTime(words)) || (!joiningWords.test(words) && !(words === text && topicName.test(text)))));
    checked.push({ text, conditions: kept });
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

/** Whether a step's condition is one the sentence states. */
const fits = (condition: Condition, wanted: SentenceCondition) => covers(checkOf(condition), wanted.check);

// "Otherwise, reply …" and "In all other cases, …" reply when no earlier step did.
const otherwiseWords = /\b(?:otherwise|else|in (?:all|any|every) other cases?|for (?:all|any|every) other cases?|all other cases)\b/i;
/** Whether a sentence replies when no earlier step did: "Otherwise", "In all other cases", or the Arabic وإلا. */
export const isOtherwiseText = (text: string) => otherwiseWords.test(text) || /(?<!\p{L})[وف]?(?:إلا|الا)(?!\p{L})|في (?:كل|جميع) الحالات الأخرى/u.test(text);
const isOtherwise = ({ text, conditions }: CheckedSentence) => conditions.length === 0 && isOtherwiseText(text);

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
  const isInvented = ({ when }: RuleStep) => when.length ? !when.every(isStated) : conditional.length === sentences.length;
  const sourcesOf = ({ when }: RuleStep) => {
    const related = conditional.filter(({ conditions }) => conditions.some(({ check }) => when.some((item) => checkOf(item) === check)));
    if (related.length) return related;
    return conditional.length ? conditional : sentences;
  };
  return inOrder(sentences, [...dropped, ...steps.filter(isInvented).flatMap(sourcesOf), ...narrowOtherwise(sentences, steps)]);
}

/**
 * "Otherwise" sentences whose step checks anything, such as only one of the earlier conditions turned round. Such a step
 * needs no condition: the first matching step wins. A step is the sentence's when its reply is the sentence's quoted
 * reply, or it is the last step and the sentence quotes nothing.
 */
function narrowOtherwise(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): CheckedSentence[] {
  return sentences.filter(isOtherwise).filter((sentence) => {
    const passages = quotedPassages(sentence.text);
    const isItsStep = (step: RuleStep, index: number) =>
      passages.length ? ownWords(step.reply, passages) !== null : index === steps.length - 1;
    return steps.some((step, index) => isItsStep(step, index) && step.when.length > 0);
  });
}

/** Each stated condition with its check, for a second translation when the first didn't match them. */
export function conditionNotes(sentences: readonly CheckedSentence[]): string {
  const notes = sentences.flatMap(({ conditions }) => conditions.map(({ words, check }) => `- "${words}" -> ${check}`));
  const otherwise = sentences.some(isOtherwise)
    ? "\nGive the step for an \"Otherwise\" or \"In all other cases\" sentence no conditions." : "";
  return notes.length
    ? `The rule states only these conditions. Check each one and add no others:\n${notes.join("\n")}${otherwise}`
    : "The rule states no conditions, so leave the conditions of its step empty.";
}
