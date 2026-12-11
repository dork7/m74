// Validates the local model's translation of a rule into steps (ADR 0005). The model returns strings; this
// repairs a few unambiguous slips, types the conditions against the field catalogue, and reports each step it
// can't trust so the agent can reword that part. Saving stays blocked while anything is reported.
import { fieldByKey } from "../rule-fields.ts";
import { fitsField, isRuleTopic, readSteps, type RuleStep, type RuleTopic } from "../rule-steps.ts";

const maxUnsupported = 10;
const maxUnsupportedChars = 300;
// A step whose reply only says that nothing applies is the model restating "answer no"; it isn't a reply.
const noReplyPattern = /^\W*(?:applies\s*=\s*no|no reply|none|n\/a|leave (?:the )?response empty)\W*$/i;
// A reply that is an instruction to the checker, not text for the customer.
const instructionReplyPattern = /\bapplies\s*=|^\W*(?:yes|no|unclear|respond|skip)\W*$/i;
// Sentences about answering no, skipping or "unclear": code already stops or stays silent in those cases.
const checkerInstruction = /\b(?:applies\s*=\s*no|answer (?:no|unclear)|leave (?:the )?response empty|skip (?:this|the) rule)\b/i;

type RawCondition = { kind?: unknown; field?: unknown; value?: unknown; values?: unknown };
type RawStep = { summary?: unknown; conditions?: unknown; reply?: unknown; quoted?: unknown };
type Candidate = { summary: unknown; when: unknown[] | null; reply: unknown; replySource: "quoted" | "drafted" };

function typed(value: unknown, type: string | undefined) {
  if (typeof value !== "string") return value;
  const text = value.trim();
  if (type === "number" && text !== "" && Number.isFinite(Number(text))) return Number(text);
  if (type === "boolean" && /^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  return value;
}

/** "2", ">= 2" or "> 1" as the least number of permits, else the value unchanged (and then rejected). */
function leastCount(value: unknown) {
  const match = typeof value === "string" ? /^\s*(>=?)?\s*(\d+)\s*$/.exec(value) : null;
  if (!match) return typeof value === "number" ? value : value;
  return Number(match[2]) + (match[1] === ">" ? 1 : 0);
}

/** The one data source a rule's fields name ("permit" or "pod"), or null when it names both or neither. */
function onlySource(steps: unknown[]): string | null {
  const sources = new Set<string>();
  for (const item of steps) {
    const conditions = (item as RawStep | null)?.conditions;
    for (const raw of Array.isArray(conditions) ? conditions as RawCondition[] : []) {
      const prefix = typeof raw?.field === "string" ? /^(permit|pod)\./i.exec(raw.field)?.[1] : undefined;
      if (prefix && !/\.found$/i.test(raw.field as string)) sources.add(prefix.toLowerCase());
    }
  }
  return sources.size === 1 ? [...sources][0] : null;
}

/**
 * Unambiguous slips: "found" on a yes/no field; "pod.found", "found.pod" or a bare "found" (when the rule reads
 * only one source) as a field; "permitCount" as a field.
 */
function repaired(raw: RawCondition, source: string | null): RawCondition | object {
  const name = typeof raw.field === "string" ? raw.field.trim() : "";
  const field = fieldByKey(name);
  if (raw.kind === "found" && field?.type === "boolean") return { kind: "equals", field: name, value: raw.value ?? "true" };
  const foundField = /^(?:(permit|pod)\.found|found(?:\.(permit|pod))?)$/i.exec(name);
  const foundSource = foundField ? (foundField[1] ?? foundField[2] ?? source)?.toLowerCase() : undefined;
  if (foundSource && (raw.kind === "equals" || raw.kind === "notEquals" || raw.kind === "found")) {
    const value = typed(raw.value ?? "true", "boolean");
    return { kind: "found", source: foundSource, value: typeof value === "boolean" && raw.kind === "notEquals" ? !value : value };
  }
  if (/^permitCount$/i.test(name) || raw.kind === "permitCount") return { kind: "permitCount", atLeast: leastCount(raw.value) };
  return raw;
}

function condition(input: RawCondition, source: string | null) {
  const raw = repaired(input, source) as RawCondition & { source?: unknown; atLeast?: unknown };
  if (raw.kind === "permitCount" || raw.source !== undefined) return raw;
  const field = typeof raw.field === "string" ? fieldByKey(raw.field) : undefined;
  const key = field?.key ?? raw.field;
  switch (raw.kind) {
    case "found": return { kind: "found", source: raw.field, value: typed(raw.value, "boolean") };
    case "oneOf": return { kind: "oneOf", field: key, values: Array.isArray(raw.values) ? raw.values.map((item) => typed(item, field?.type)) : null };
    case "beforeToday": case "onOrAfterToday": return { kind: raw.kind, field: key };
    case "atLeast": case "atMost": return { kind: raw.kind, field: key, value: typed(raw.value, "number") };
    default: return { kind: raw.kind, field: key, value: typed(raw.value, field?.type) };
  }
}

function candidate(raw: RawStep, source: string | null): Candidate {
  return {
    summary: typeof raw.summary === "string" ? raw.summary.trim() : raw.summary,
    when: Array.isArray(raw.conditions) ? raw.conditions.map((item) => condition(item, source)) : null,
    reply: typeof raw.reply === "string" ? raw.reply.trim() : raw.reply,
    replySource: raw.quoted === true ? "quoted" : "drafted",
  };
}

/** Why one condition can't be trusted, in plain words. */
function conditionProblem(value: unknown) {
  const item = (value ?? {}) as { kind?: unknown; field?: unknown; value?: unknown; values?: unknown };
  const field = typeof item.field === "string" ? fieldByKey(item.field) : undefined;
  if (!["equals", "notEquals", "oneOf", "atLeast", "atMost", "beforeToday", "onOrAfterToday", "found", "permitCount"].includes(String(item.kind))) {
    return "it uses a kind of check that isn't allowed";
  }
  if (item.kind === "found" || item.kind === "permitCount") return "it checks whether a record exists in a way the portal can't read";
  if (!field) return `it uses "${String(item.field)}", which isn't a field the portal knows`;
  if (item.kind === "oneOf") return `it doesn't list valid values for ${field.label}`;
  if (item.value === "" || item.value === undefined) return `it compares ${field.label} with an empty value`;
  return `it compares ${field.label} with a value that isn't a ${field.type}`;
}

/** Why a step can't be trusted, or null when it is valid. */
function stepProblem(item: Candidate, ruleText: string) {
  if (typeof item.reply !== "string" || !item.reply || instructionReplyPattern.test(item.reply)) return "its reply is an instruction, not text for the customer";
  const valid = readSteps([item]);
  // ADR 0005: a quoted reply is used word for word, so a changed quote blocks saving.
  if (valid && item.replySource === "quoted" && !quotedRepliesKept(valid, ruleText)) {
    return "its reply doesn't match the quoted wording in the rule. Quote the exact reply, or describe it without quotes";
  }
  if (valid) return null;
  if (/\[[^\]]*\]|\{(?!(?:permit|pod)\.)[^}]*\}/.test(item.reply)) return "its reply contains text in brackets that would reach the customer";
  const bad = (item.when ?? []).find((value) => !readSteps([{ ...item, when: [value] }]));
  return bad === undefined ? "it couldn't be turned into a check" : conditionProblem(bad);
}

function readUnsupported(value: unknown) {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string" && item.trim() !== "" && !checkerInstruction.test(item))
      .slice(0, maxUnsupported).map((item) => item.trim().slice(0, maxUnsupportedChars))
    : [];
}

/**
 * The translation as typed steps, with every untrusted step listed in `unsupported` (and left out of `steps`),
 * or null when the model returned nothing usable at all.
 */
export function readTranslation(raw: unknown, ruleText: string): { topic: RuleTopic; steps: RuleStep[]; unsupported: string[] } | null {
  if (!raw || typeof raw !== "object") return null;
  const value = raw as { topic?: unknown; steps?: unknown; unsupported?: unknown };
  if (!isRuleTopic(value.topic) || !Array.isArray(value.steps)) return null;
  const source = onlySource(value.steps);
  const candidates = value.steps.map((item: RawStep) => candidate(item && typeof item === "object" ? item : {}, source))
    .filter((item) => !(typeof item.reply === "string" && noReplyPattern.test(item.reply)));
  const steps: RuleStep[] = [];
  const problems: string[] = [];
  candidates.forEach((item, index) => {
    const problem = stepProblem(item, ruleText);
    const summary = typeof item.summary === "string" && item.summary ? item.summary : "untitled";
    if (problem) problems.push(`Step ${index + 1} ("${summary}"): ${problem}. Reword this part of the rule, then translate again.`);
    else steps.push(readSteps([item])![0]);
  });
  const unsupported = [...problems, ...readUnsupported(value.unsupported)].slice(0, maxUnsupported);
  if (!steps.length && !unsupported.length) return null;
  return { topic: value.topic, steps, unsupported };
}

const placeholderMark = "\u0000";
const comparable = (text: string) => text
  .replace(/[‘’]/g, "'").replace(/[“”]/g, '"')
  .replace(/\{[^}]*\}|\[[^\]]*\]/g, placeholderMark) // placeholders in either style
  .replace(/\s+/g, " ").trim().toLowerCase();

/** Complete passages between matching quote marks; apostrophes inside words are not delimiters. */
function quotedPassages(text: string): string[] {
  const passages: string[] = [];
  const matching: Record<string, string> = { '"': '"', "'": "'", "“": "”", "‘": "’" };
  const word = (char: string | undefined) => Boolean(char && /[\p{L}\p{N}]/u.test(char));
  for (let start = 0; start < text.length; start++) {
    const close = matching[text[start]];
    if (!close || (text[start] === "'" && word(text[start - 1]))) continue;
    for (let end = start + 1; end < text.length; end++) {
      if (text[end] !== close || (close === "'" && word(text[end - 1]) && word(text[end + 1]))) continue;
      passages.push(text.slice(start + 1, end));
      start = end;
      break;
    }
  }
  return passages;
}

/** True when every quoted reply matches a complete passage, apart from placeholders, quote style and spacing. */
export function quotedRepliesKept(steps: readonly RuleStep[], text: string) {
  const passages = quotedPassages(text).map(comparable);
  return steps.filter((item) => item.replySource === "quoted")
    .every((item) => passages.includes(comparable(item.reply)));
}
