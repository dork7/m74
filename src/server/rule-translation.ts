// Converts and validates the local model's translation against the shared rule language (ADR 0005).
import { fieldByKey, type FieldType } from "../rule-fields.ts";
import { isRuleTopic, maxRuleSteps, readSteps, type RuleStep } from "../rule-steps.ts";
import type { RuleTranslation } from "../rules.ts";
import { maskIdentifiers } from "./issue-text.ts";
import { comparable, hasUnclearQuotes, isLongQuote, ownWords, quotedPassages, readQuotes, summarizeHidden, type HiddenQuotes } from "./rule-quotes.ts";

const maxUnsupported = 10;
const maxUnsupportedChars = 300;

const object = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const mask = (value: string) => maskIdentifiers(value).masked;

function typed(value: unknown, type: FieldType | undefined) {
  if (typeof value !== "string") return value;
  if (type === "number" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  if (type === "boolean" && /^(true|false)$/i.test(value.trim())) return value.trim().toLowerCase() === "true";
  return value;
}

function condition(value: unknown) {
  const raw = object(value);
  if (!raw) return null;
  const field = typeof raw.field === "string" ? fieldByKey(raw.field) : undefined;
  switch (raw.kind) {
    case "found": return { kind: "found", source: raw.field, value: typed(raw.value, "boolean") };
    case "permitCount": return raw.field === undefined ? { kind: "permitCount", atLeast: typed(raw.value, "number") } : null;
    case "oneOf": return { kind: "oneOf", field: field?.key,
      values: Array.isArray(raw.values) ? raw.values.map((item) => typed(item, field?.type)) : null };
    case "beforeToday": case "onOrAfterToday": return { kind: raw.kind, field: field?.key };
    default: return { kind: raw.kind, field: field?.key, value: typed(raw.value, field?.type) };
  }
}

function step(value: unknown) {
  const raw = object(value);
  if (!raw || typeof raw.quoted !== "boolean" || !Array.isArray(raw.conditions)) return null;
  return {
    summary: typeof raw.summary === "string" ? raw.summary.trim() : raw.summary,
    when: raw.conditions.map(condition),
    reply: typeof raw.reply === "string" ? raw.reply.trim() : raw.reply,
    replySource: raw.quoted ? "quoted" : "drafted",
  };
}

/** The translation as typed steps, or null when any part doesn't fit the rule language. */
export function readTranslation(raw: unknown): Omit<RuleTranslation, "model" | "dateQuestion"> | null {
  const value = object(raw);
  if (!value || !isRuleTopic(value.topic) || !Array.isArray(value.steps) || value.steps.length > maxRuleSteps ||
    !Array.isArray(value.unsupported) || value.unsupported.length > maxUnsupported ||
    !value.unsupported.every((item) => typeof item === "string" && item.trim() && item.length <= maxUnsupportedChars)) return null;
  const unsupported = value.unsupported.map((item: string) => mask(item.trim()));
  const steps = value.steps.length ? readSteps(value.steps.map(step)) : unsupported.length ? [] : null;
  const safeSteps = steps?.length ? readSteps(maskedSteps(steps)) : steps;
  return safeSteps ? { topic: value.topic, steps: safeSteps, unsupported } : null;
}

/** Puts the quoted words hidden from the model back into the replies and the sentences it listed. */
export function readHiddenTranslation(raw: unknown, hidden: HiddenQuotes): ReturnType<typeof readTranslation> {
  const value = object(raw);
  const restored = value && Array.isArray(value.steps) ? { ...value, steps: value.steps.map((item) => {
    const step = object(item);
    return step && typeof step.reply === "string" && typeof step.summary === "string"
      ? { ...step, reply: hidden.restore(step.reply), summary: summarizeHidden(step.summary) } : item;
  }) } : raw;
  const translation = readTranslation(restored);
  return translation && { ...translation, unsupported: translation.unsupported.map(hidden.restore) };
}

const sentenceKey = (sentence: string) => comparable(mask(sentence)).replace(/[.!?…]+$/, "");

/**
 * The rule's own sentences that the model listed, whole or in part. The model also adds comments and claims of its own,
 * so nothing it wrote is shown. The title counts only when listed by itself, because a comment can repeat its words.
 */
function listedSentences(items: readonly string[], sentences: readonly string[], title: string): string[] {
  const keys = items.map(sentenceKey).filter(Boolean);
  const isListed = (sentence: string) => {
    const wanted = sentenceKey(sentence);
    return wanted !== "" && keys.some((key) => key === wanted || (sentence !== title && (key.includes(wanted) || wanted.includes(key))));
  };
  return [...new Set([...sentences, title])].filter(isListed);
}

/**
 * Puts the sentences whose conditions can't be checked first, then any others from the rule that the model listed. A
 * translation that was unusable because of those sentences still gives the agent the list rather than a general error.
 * When the model lists anything there are no steps: it may have invented any of them, and none can be saved. The list
 * is then empty if nothing the model listed is in the rule.
 */
export function withUncheckable(
  translation: ReturnType<typeof readTranslation>, uncheckable: readonly string[], title: string, sentences: readonly string[],
): Omit<RuleTranslation, "model" | "dateQuestion"> | null {
  if (!translation) return uncheckable.length ? { topic: "any", steps: [], unsupported: [...uncheckable] } : null;
  const maskedTitle = mask(title);
  // The model sees the title as a sentence and can list it next to the one that really needs rewording.
  const others = listedSentences(translation.unsupported, sentences, maskedTitle)
    .filter((sentence) => !uncheckable.includes(sentence) && !(uncheckable.length && sentence === maskedTitle));
  const isBlocked = uncheckable.length > 0 || translation.unsupported.length > 0;
  return { ...translation, steps: isBlocked ? [] : translation.steps, unsupported: [...uncheckable, ...others] };
}

/** The canonical steps can contain free text in replies, summaries and comparison values. */
export function maskedSteps(steps: RuleStep[]): RuleStep[] {
  return steps.map((step) => ({
    ...step, reply: mask(step.reply), summary: mask(step.summary),
    when: step.when.map((condition) => {
      if (condition.kind === "oneOf") return { ...condition, values: condition.values.map((value) => typeof value === "string" ? mask(value) : value) };
      if ((condition.kind === "equals" || condition.kind === "notEquals") && typeof condition.value === "string") {
        return { ...condition, value: mask(condition.value) };
      }
      return condition;
    }),
  }));
}

function comparedText({ when }: RuleStep): string[] {
  return when.flatMap((condition) => condition.kind === "oneOf" ? condition.values
    : condition.kind === "equals" || condition.kind === "notEquals" ? [condition.value] : [])
    .map((value) => comparable(String(value)));
}

// "say", "reply with" and "tell the customer:" directly before a quote mean it is the reply itself, and so do the Arabic
// قل، رد، أجب، اكتب، أرسل، أخبر and أبلغ ("say", "reply", "answer", "write", "send", "tell", "inform").
const introducesReply = /\b(?:say|reply|respond|answer|write|tell)\b[^.!?"“”«»]{0,40}$/i;
const introducesArabicReply =
  /(?<!\p{L})[وف]?(?:قل|قولي|قولوا|رد|ردي|ردوا|أجب|اجب|أجيبي|اجيبي|اكتب|اكتبي|أرسل|ارسل|أرسلي|ارسلي|أخبر|اخبر|أبلغ|ابلغ|بلغ)(?!\p{L})[^.!?؟"“”«»]{0,40}$/u;
const arabicMarks = /[\u064B-\u065F\u0670]/g;
// A quote that ends its clause, as in: if no card is found, "No card." It isn't a name inside a longer sentence.
const endsClause = /^[\s,،;:)\]]*(?:[.!?؟\n]|$)/u;

/** Quoted passages that are a reply to the customer, not a name such as: tell them the "Modify" button is off. */
function replyPassages(text: string): string[] {
  return readQuotes(text).spans.filter(({ start, end }) => {
    const passage = text.slice(start, end).trim();
    const isWholeReply = /[.!?]$/.test(passage) || !/^\s*\p{Ll}/u.test(text.slice(end + 1));
    const before = text.slice(0, start - 1);
    const isIntroduced = introducesReply.test(before) || introducesArabicReply.test(before.replace(arabicMarks, ""));
    return isLongQuote(passage) || (isWholeReply && isIntroduced) || endsClause.test(text.slice(end + 1));
  }).map(({ start, end }) => text.slice(start, end).trim());
}

/** The rule's quoted passages, those no step uses, and the unused ones that are replies rather than names. */
function unusedPassages(steps: readonly RuleStep[], masked: string) {
  const passages = quotedPassages(masked);
  const comparedValues = steps.flatMap(comparedText);
  const replies = replyPassages(masked);
  const isCopied = (passage: string) => steps.some((step) => ownWords(step.reply, [passage]) !== null);
  // A reply passage has to be copied whole. A name can be mentioned in a longer reply.
  const isMentioned = (passage: string) => !replies.includes(passage) && steps.some((step) => comparable(step.reply).includes(comparable(passage)));
  const unused = passages.filter((passage) => !comparedValues.includes(comparable(passage)) && !isCopied(passage) && !isMentioned(passage));
  return { passages, unused, lostReplies: unused.filter((passage) => replies.includes(passage)) };
}

/**
 * The sentences whose quoted reply the steps don't keep word for word, such as an Arabic quote replaced by an English
 * draft. A drafted reply never stands in for a quote.
 */
export function lostQuoteSentences(steps: readonly RuleStep[], text: string, sentences: readonly string[]): string[] {
  const { unused } = unusedPassages(steps, mask(text));
  const keys = unused.map(comparable);
  const lost = sentences.filter((sentence) => quotedPassages(sentence).some((passage) => keys.includes(comparable(passage))));
  return lost.length ? lost : sentences.filter((sentence) => quotedPassages(sentence).length);
}

/**
 * Sets each reply's source from the rule text, because the model's own label is unreliable. A reply that copies a whole
 * quoted passage gets that passage's own words. Any other reply is a draft, unless a quoted passage is left unused:
 * then it may be a changed quote, so it stays quoted for quotedRepliesKept to refuse.
 */
export function labelReplySources(steps: readonly RuleStep[], text: string): RuleStep[] {
  const { passages, unused, lostReplies } = unusedPassages(steps, mask(text));
  const copies = steps.map((step) => ownWords(step.reply, passages));
  const hasLostReply = lostReplies.length > 0;
  return steps.map((step, index) => {
    const reply = copies[index];
    if (reply !== null) return { ...step, reply, replySource: "quoted" };
    return { ...step, replySource: hasLostReply || (unused.length && step.replySource === "quoted") ? "quoted" : "drafted" };
  });
}

/**
 * Whether every quoted reply is exactly a whole quoted passage of the rule, apart from its filled placeholders. A reply
 * counts as quoted when the step says so or when the rule text does, so a changed quote can't be saved as a draft.
 */
export function quotedRepliesKept(steps: readonly RuleStep[], text: string): boolean {
  if (hasUnclearQuotes(mask(text))) return false;
  const passages = quotedPassages(mask(text));
  return labelReplySources(steps, text).every((labelled, index) =>
    (labelled.replySource === "drafted" && steps[index].replySource === "drafted") ||
    ownWords(steps[index].reply, passages) === steps[index].reply);
}
