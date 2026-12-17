// Finds rule sentences whose conditions can't be checked from permit or PoD data, so they are listed for the
// agent instead of being saved as an invented check (ADR 0005). The local model labels each sentence's conditions;
// the code here decides what those labels mean and compares them with the translated steps.
import { ruleFields } from "../rule-fields.ts";
import type { Condition, RuleStep } from "../rule-steps.ts";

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
}
export interface CheckedSentence {
  text: string;
  conditions: SentenceCondition[];
}

const closingQuotes: Record<string, string> = { '"': '"', "“": "”", "«": "»" };

/** Splits a rule into sentences and lines. A quoted reply stays in the sentence that introduces it. */
export function ruleSentences(text: string): string[] {
  const sentences: string[] = [];
  let start = 0;
  let closing: string | null = null;
  const endAt = (end: number) => {
    const sentence = text.slice(start, end).trim();
    if (sentence) sentences.push(sentence);
    start = end;
  };
  for (let index = 0; index < text.length; index++) {
    const character = text[index];
    const wasClosed = closing !== null && character === closing;
    if (wasClosed) closing = null;
    else if (closing === null) closing = closingQuotes[character] ?? null;
    if (closing !== null) continue;
    const rest = text.slice(index + 1);
    const endsSentence = character === "\n" || (/[.!?]/.test(character) && /^(?:\s|$)/.test(rest)) ||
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
// Date fields are only compared with today, so "within 30 days" or "before 2020" can't be checked.
const datePeriod = /\d|\b(?:days?|weeks?|months?|years?|soon|tomorrow|yesterday|recently)\b/i;
const dateChecks = new Set<string>(ruleFields.filter((field) => field.type === "date").map((field) => field.key));

/** Words of a quoted reply are not a condition, unless the same words are also outside the quotation marks. */
function isOnlyQuoted(words: string, sentence: string) {
  const text = plain(sentence);
  const wanted = plain(words).replace(/"/g, "").trim();
  return [...text.matchAll(quotedText)].some(([, quoted]) => quoted.includes(wanted)) && !text.replace(quotedText, " ").includes(wanted);
}

function readCondition(value: unknown): SentenceCondition | null {
  const { words, check } = (value ?? {}) as Record<string, unknown>;
  if (typeof words !== "string" || typeof check !== "string" || !conditionChecks.includes(check)) return null;
  return { words: words.trim(), check: dateChecks.has(check) && datePeriod.test(words) ? notTestable : check };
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

const inOrder = (sentences: readonly CheckedSentence[], chosen: readonly CheckedSentence[]) =>
  [...new Set(sentences.filter((sentence) => chosen.includes(sentence)).map(({ text }) => text))];

/** Sentences with a condition that permit and PoD data can't answer. */
export function untestableSentences(sentences: readonly CheckedSentence[]): string[] {
  return inOrder(sentences, sentences.filter(({ conditions }) => conditions.some(({ check }) => check === notTestable)));
}

/** Sentences the steps don't match: a condition no step checks, or a step that checks something no sentence says. */
export function mismatchedSentences(sentences: readonly CheckedSentence[], steps: readonly RuleStep[]): string[] {
  const conditional = sentences.filter(({ conditions }) => conditions.length);
  const stated = conditional.flatMap(({ conditions }) => conditions.map(({ check }) => check));
  const used = steps.flatMap(({ when }) => when.map(checkOf));
  const dropped = conditional.filter(({ conditions }) => conditions.some(({ check }) => !used.some((item) => covers(item, check))));
  const isStated = (condition: Condition) => (condition.kind === "found" && condition.value) ||
    stated.some((check) => covers(checkOf(condition), check));
  // A step without conditions always replies, so some sentence must have no condition.
  const isInvented = ({ when }: RuleStep) => (when.length ? !when.every(isStated) : conditional.length === sentences.length);
  const sourcesOf = ({ when }: RuleStep) => {
    const related = conditional.filter(({ conditions }) => conditions.some(({ check }) => when.some((item) => checkOf(item) === check)));
    if (related.length) return related;
    return conditional.length ? conditional : sentences;
  };
  return inOrder(sentences, [...dropped, ...steps.filter(isInvented).flatMap(sourcesOf)]);
}

/** Each stated condition with its check, for a second translation when the first didn't match them. */
export function conditionNotes(sentences: readonly CheckedSentence[]): string {
  const notes = sentences.flatMap(({ conditions }) => conditions.map(({ words, check }) => `- "${words}" -> ${check}`));
  return notes.length
    ? `The rule states only these conditions. Check each one and add no others:\n${notes.join("\n")}`
    : "The rule states no conditions, so leave the conditions of its step empty.";
}
