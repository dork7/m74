// Validates the local model's translation of a rule into steps (ADR 0005). The model returns strings;
// this turns them into typed conditions against the field catalogue, or rejects the translation.
import { fieldByKey } from "../rule-fields.ts";
import { isRuleTopic, readSteps, type RuleStep, type RuleTopic } from "../rule-steps.ts";

const maxUnsupported = 10;
const maxUnsupportedChars = 300;
// A step whose reply only says that nothing applies is the model restating "answer no"; it isn't a reply.
const noReplyPattern = /^\W*(?:applies\s*=\s*no|no reply|none|n\/a|leave (?:the )?response empty)\W*$/i;

type RawCondition = { kind?: unknown; field?: unknown; value?: unknown; values?: unknown };
type RawStep = { summary?: unknown; conditions?: unknown; reply?: unknown; quoted?: unknown };

function typed(value: unknown, type: string | undefined) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (type === "number" && text !== "" && Number.isFinite(Number(text))) return Number(text);
  if (type === "boolean" && /^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  return value;
}

function condition(raw: RawCondition) {
  const field = typeof raw.field === "string" ? fieldByKey(raw.field) : undefined;
  const key = field?.key ?? raw.field;
  switch (raw.kind) {
    case "found": return { kind: "found", source: raw.field, value: typed(raw.value, "boolean") };
    case "permitCount": return { kind: "permitCount", atLeast: typed(raw.value, "number") };
    case "oneOf": return { kind: "oneOf", field: key,
      values: Array.isArray(raw.values) ? raw.values.map((item) => typed(item, field?.type === "number" ? "number" : "text")) : null };
    case "beforeToday": case "onOrAfterToday": return { kind: raw.kind, field: key };
    case "atLeast": case "atMost": return { kind: raw.kind, field: key, value: typed(raw.value, "number") };
    default: return { kind: raw.kind, field: key, value: typed(raw.value, field?.type) };
  }
}

function step(raw: RawStep) {
  return {
    summary: typeof raw.summary === "string" ? raw.summary.trim() : raw.summary,
    when: Array.isArray(raw.conditions) ? raw.conditions.map(condition) : null,
    reply: typeof raw.reply === "string" ? raw.reply.trim() : raw.reply,
    replySource: raw.quoted === true ? "quoted" : "drafted",
  };
}

/** The translation as typed steps, or null when it doesn't fit the allowed comparisons and fields. */
export function readTranslation(raw: unknown, ruleText: string): { topic: RuleTopic; steps: RuleStep[]; unsupported: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { topic?: unknown; steps?: unknown; unsupported?: unknown };
  if (!isRuleTopic(value.topic) || !Array.isArray(value.steps)) return null;
  const unsupported = Array.isArray(value.unsupported)
    ? value.unsupported.filter((item): item is string => typeof item === "string" && item.trim() !== "")
      .slice(0, maxUnsupported).map((item) => item.trim().slice(0, maxUnsupportedChars))
    : [];
  const rawSteps = value.steps
    .map((item: RawStep) => step(item && typeof item === "object" ? item : {}))
    .filter((item) => !(typeof item.reply === "string" && noReplyPattern.test(item.reply)));
  const steps = readSteps(rawSteps);
  if (!steps) return null;
  // A reply the model calls quoted but that isn't in the rule is its own wording: show it as drafted.
  const labelled = steps.map((item) => (item.replySource === "quoted" && !quotedRepliesKept([item], ruleText) ? { ...item, replySource: "drafted" as const } : item));
  return { topic: value.topic, steps: labelled, unsupported };
}

const placeholderMark = "\u0000";
const comparable = (text: string) => text
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\{[^}]*\}|\[[^\]]*\]/g, placeholderMark) // placeholders in either style
  .replace(/\s+/g, " ").trim().toLowerCase();

/** True when every quoted reply appears in the rule text, apart from placeholders, quote style and spacing. */
export function quotedRepliesKept(steps: readonly RuleStep[], text: string) {
  const haystack = comparable(text);
  return steps.filter((item) => item.replySource === "quoted").every((item) => {
    const parts = comparable(item.reply).split(placeholderMark).map((part) => part.trim()).filter(Boolean);
    let from = 0;
    return parts.every((part) => {
      const index = haystack.indexOf(part, from);
      if (index < 0) return false;
      from = index + part.length;
      return true;
    });
  });
}
