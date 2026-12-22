// Reads a time phrase in a rule's date condition ("expired more than 90 days ago", "expires within 2 weeks") into the
// exact dates a step must check (ADR 0005). Code sets every bound from the words; the model's numbers are never used.
// A phrase whose bounds can't all be set from its words gives null, so the sentence is listed rather than guessed.
import { maxDayOffset, type Condition } from "../rule-steps.ts";
import type { FieldKey } from "../rule-fields.ts";

/**
 * The days from today a date may fall in: on or after `from` and before `before` (each a day offset, 0 is today). An
 * unset bound is open. These are the offsets of onOrAfterToday and beforeToday.
 */
export interface DateWindow {
  from?: number;
  before?: number;
}

type Comparison = "beyond" | "atLeast" | "under" | "within";

const daysPerWeek = 7;
const dayCount = /\b(\d+) ?(days?|weeks?)\b/gi;
// Anything else that sets a time: another number, a month or year, or a vague word.
const otherTime = /\d|[\u0660-\u0669\u06F0-\u06F9]|\b(?:days?|weeks?|months?|years?|soon|tomorrow|yesterday|recently|later|earlier)\b|[\u0600-\u06FF]/i;
const expiry = String.raw`(?:the |its |their )?(?:expiry(?: date)?|expiration|it expired|it expires|expiring|the (?:card|permit) expired)`;
const pastAnchor = new RegExp(String.raw`\bago\b|\b(?:last|past|previous)\b|\b(?:after|since) ${expiry}`, "i");
const futureAnchor = new RegExp(String.raw`\bfrom (?:today|now)\b|\b(?:next|coming)\b|\bbefore ${expiry}`, "i");
// "within 2 weeks" and "in less than 10 days" look ahead, unless the condition is in the past tense.
const lookingAhead = /\b(?:within|in)\b/i;
const pastTense = /\b(?:expired|was|were|had|passed|ended)\b/i;
/**
 * Negation or an exception turns a window into its opposite or leaves part of it out ("does not expire within 30 days",
 * "unless it expires in more than 30 days", "no longer than 30 days ago"). Code doesn't invert them: such a clause has
 * no window, so its sentence is listed for the agent to reword.
 */
const negation = /\b(?:not|no|never|none|nor|neither|nothing|unless|except|excepting|excluding|without|otherwise|else|other than|apart from|save for|instead|rather than|fail(?:s|ed)? to|yet to|cannot|lacks?)\b|n['’]t\b/i;
// Arabic negation and exception words, alone or after the conjunctions و and ف: لا، لم، لن، ليس، غير، إلا، بدون، ما.
const arabicNegation = /(?<!\p{L})[وف]?(?:لا|لم|لن|ليس|ليست|لست|غير|إلا|الا|بدون|دون|ما|عدا|سوى|باستثناء)(?!\p{L})/u;
// Short vowels and the shadda don't change a word: "إلّا" is "إلا".
const arabicMarks = /[\u064B-\u065F\u0670]/g;
export const hasNegation = (text: string) => negation.test(text) || arabicNegation.test(text.replace(arabicMarks, ""));
// Checked in order, each match removed before the next, so "or more than" isn't read twice.
const comparisons: readonly [RegExp, Comparison][] = [
  [/\bat most\b|\bor (?:less|fewer|sooner)\b|\bup to\b|\bwithin\b/gi, "within"],
  [/\bat least\b|\bor (?:more|longer|over)\b/gi, "atLeast"],
  [/\b(?:more|longer|older) than\b|\bover\b/gi, "beyond"],
  [/\b(?:less|fewer|shorter) than\b|\bunder\b/gi, "under"],
];
// "in the last 30 days" and "in the next 30 days" have no comparison word but mean within.
const spanWords = /\b(?:last|past|previous|next|coming)\b/i;

function comparisonOf(words: string): Comparison | null {
  let rest = words;
  const found = new Set<Comparison>();
  for (const [pattern, comparison] of comparisons) {
    if (pattern.test(rest)) found.add(comparison);
    rest = rest.replace(pattern, " ");
  }
  if (found.size > 1) return null;
  return [...found][0] ?? (spanWords.test(words) ? "within" : null);
}

function directionOf(words: string): -1 | 1 | null {
  const isPast = pastAnchor.test(words);
  const isFuture = futureAnchor.test(words) || (!isPast && lookingAhead.test(words) && !pastTense.test(words));
  return isPast === isFuture ? null : isPast ? -1 : 1;
}

/**
 * A past date has passed (before today); a future one hasn't (today or later), so "within" and "under" also need that
 * bound. `count` days from today is the counted day.
 */
function windowFor(comparison: Comparison, direction: -1 | 1, count: number): DateWindow {
  if (direction < 0) {
    switch (comparison) {
      case "beyond": return { before: -count };
      case "atLeast": return { before: -count + 1 };
      case "under": return { from: -count + 1, before: 0 };
      case "within": return { from: -count, before: 0 };
    }
  }
  switch (comparison) {
    case "beyond": return { from: count + 1 };
    case "atLeast": return { from: count };
    case "under": return { from: 0, before: count };
    case "within": return { from: 0, before: count + 1 };
  }
}

const isBound = (offset: number | undefined) => offset === undefined || Math.abs(offset) <= maxDayOffset;

/**
 * The window a date condition's words set, or null when they set none exactly. Words without a time phrase set none,
 * and nor does any condition whose words or clause (the rule's sentence outside its quoted replies) has a negation.
 */
export function dateWindow(words: string, clause = words): DateWindow | null {
  if (hasNegation(words) || hasNegation(clause)) return null;
  const counts = [...words.matchAll(dayCount)];
  if (counts.length !== 1 || otherTime.test(words.replace(dayCount, " "))) return null;
  const [, number, unit] = counts[0];
  const count = Number(number) * (/^w/i.test(unit) ? daysPerWeek : 1);
  const comparison = comparisonOf(words);
  const direction = directionOf(words);
  if (!comparison || !direction || count === 0) return null;
  const window = windowFor(comparison, direction, count);
  const isEmpty = window.from !== undefined && window.before !== undefined && window.from >= window.before;
  return !isEmpty && isBound(window.from) && isBound(window.before) ? window : null;
}

const dateCondition = (kind: "onOrAfterToday" | "beforeToday", field: FieldKey, days: number): Condition =>
  days ? { kind, field, days } : { kind, field };

/** The conditions that check a window on a date field, the lower bound first. */
export function windowConditions(field: FieldKey, { from, before }: DateWindow): Condition[] {
  return [
    ...(from === undefined ? [] : [dateCondition("onOrAfterToday", field, from)]),
    ...(before === undefined ? [] : [dateCondition("beforeToday", field, before)]),
  ];
}

/** A date condition on `field` with its offset; 0 when it compares with today itself. */
export function dateOffset(condition: Condition, field: string): { kind: "onOrAfterToday" | "beforeToday"; days: number } | null {
  if ((condition.kind !== "beforeToday" && condition.kind !== "onOrAfterToday") || condition.field !== field) return null;
  return { kind: condition.kind, days: condition.days ?? 0 };
}
