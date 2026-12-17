// Converts and validates the local model's translation against the shared rule language (ADR 0005).
import { fieldByKey, type FieldType } from "../rule-fields.ts";
import { isRuleTopic, maxRuleSteps, readSteps, type RuleStep } from "../rule-steps.ts";
import type { RuleTranslation } from "../rules.ts";
import { maskIdentifiers } from "./issue-text.ts";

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
export function readTranslation(raw: unknown): Omit<RuleTranslation, "model"> | null {
  const value = object(raw);
  if (!value || !isRuleTopic(value.topic) || !Array.isArray(value.steps) || value.steps.length > maxRuleSteps ||
    !Array.isArray(value.unsupported) || value.unsupported.length > maxUnsupported ||
    !value.unsupported.every((item) => typeof item === "string" && item.trim() && item.length <= maxUnsupportedChars)) return null;
  const unsupported = value.unsupported.map((item: string) => mask(item.trim()));
  const steps = value.steps.length ? readSteps(value.steps.map(step)) : unsupported.length ? [] : null;
  const safeSteps = steps?.length ? readSteps(maskedSteps(steps)) : steps;
  return safeSteps ? { topic: value.topic, steps: safeSteps, unsupported } : null;
}

const isSameSentence = (first: string, second: string) => {
  const [a, b] = [first, second].map((sentence) => comparable(sentence).replace(/[.!?]+$/, ""));
  return a.includes(b) || b.includes(a);
};

/**
 * Puts the sentences whose conditions can't be checked first, then any others the model listed. A translation that
 * was unusable because of those sentences still gives the agent the list rather than a general error.
 */
export function withUncheckable(
  translation: ReturnType<typeof readTranslation>, uncheckable: readonly string[], title: string,
): Omit<RuleTranslation, "model"> | null {
  if (!translation) return uncheckable.length ? { topic: "any", steps: [], unsupported: [...uncheckable] } : null;
  // The model sees the title as a sentence and can list it next to the one that really needs rewording.
  const listed = uncheckable.length ? [...uncheckable, mask(title)] : [];
  const others = translation.unsupported.filter((item) => !listed.some((sentence) => isSameSentence(item, sentence)));
  return { ...translation, unsupported: [...uncheckable, ...others] };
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

const comparable = (text: string) => mask(text)
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\{[^}]*\}|\[[^\]]*\]/g, "")
  .replace(/\s+/g, " ").replace(/ +([,.!?;:])/g, "$1").trim().toLowerCase();

/** Text inside quotation marks. An apostrophe inside a word isn't a mark, and an unclosed double quote runs to the end. */
function quotedPassages(text: string): string[] {
  const plain = text.replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"');
  const passages = plain.matchAll(/"([^"]+)(?:"|$)|(?<![\p{L}\p{N}])'(.+?)'(?![\p{L}\p{N}])/gsu);
  return [...passages].map(([, double, single]) => comparable(double ?? single));
}

function comparedText({ when }: RuleStep): string[] {
  return when.flatMap((condition) => condition.kind === "oneOf" ? condition.values
    : condition.kind === "equals" || condition.kind === "notEquals" ? [condition.value] : [])
    .map((value) => comparable(String(value)));
}

/**
 * Sets each reply's source from the rule text, because the model's own label is unreliable. Words found in the text
 * are the agent's. A reply the model calls quoted is a draft when every quoted passage is already used elsewhere.
 * Otherwise it may be a changed quote, so it stays quoted for quotedRepliesKept to refuse.
 */
export function labelReplySources(steps: readonly RuleStep[], text: string): RuleStep[] {
  const description = comparable(text);
  const isKept = (step: RuleStep) => comparable(step.reply) !== "" && description.includes(comparable(step.reply));
  const keptReplies = steps.filter(isKept).map((step) => comparable(step.reply));
  const comparedValues = steps.flatMap(comparedText);
  const hasUnusedQuote = quotedPassages(text).some((passage) =>
    !comparedValues.includes(passage) && !keptReplies.some((reply) => passage.includes(reply)));
  return steps.map((step) => {
    if (isKept(step)) return { ...step, replySource: "quoted" };
    return hasUnusedQuote ? step : { ...step, replySource: "drafted" };
  });
}

/** Every quoted reply must appear as a phrase, ignoring quote style, spacing and placeholders. */
export function quotedRepliesKept(steps: readonly RuleStep[], text: string): boolean {
  const description = comparable(text);
  return steps.filter((step) => step.replySource === "quoted").every((step) => {
    const reply = comparable(step.reply);
    return reply ? description.includes(reply) : /\{[^}]+\}|\[[^\]]+\]/.test(text);
  });
}
