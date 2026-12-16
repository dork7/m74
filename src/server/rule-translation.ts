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

/** Every quoted reply must appear as a phrase, ignoring quote style, spacing and placeholders. */
export function quotedRepliesKept(steps: readonly RuleStep[], text: string): boolean {
  const description = comparable(text);
  return steps.filter((step) => step.replySource === "quoted").every((step) => {
    const reply = comparable(step.reply);
    return reply ? description.includes(reply) : /\{[^}]+\}|\[[^\]]+\]/.test(text);
  });
}
