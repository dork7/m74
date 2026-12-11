// Rule steps: ordered checks over permit and PoD data, run by code on every issue (ADR 0005).
// Shared by the browser (finder, rule test) and the server (validating saved steps). No model here.
import type { Json } from "./permits";
import type { DataRecord, RuleSource } from "./rules";
import { fieldByKey, type FieldKey, type RuleField } from "./rule-fields.ts";
import { formatDate } from "./resolution-style.ts";

export const ruleTopics = {
  "permit-apply": "Parking permit · Apply",
  "permit-renew": "Parking permit · Renew",
  "permit-modify": "Parking permit · Modify",
  "pod-renew": "PoD card · Renew",
  any: "Any permit or PoD request",
} as const;
export type RuleTopic = keyof typeof ruleTopics;
export const isRuleTopic = (value: unknown): value is RuleTopic => typeof value === "string" && Object.hasOwn(ruleTopics, value);

type Scalar = string | number | boolean;
export type Condition =
  | { kind: "equals" | "notEquals"; field: FieldKey; value: Scalar }
  | { kind: "oneOf"; field: FieldKey; values: (string | number)[] }
  | { kind: "atLeast" | "atMost"; field: FieldKey; value: number }
  | { kind: "beforeToday" | "onOrAfterToday"; field: FieldKey }
  | { kind: "found"; source: RuleSource; value: boolean }
  | { kind: "permitCount"; atLeast: number };

export interface RuleStep {
  /** The step in the agent's words. */
  summary: string;
  /** All must hold. Empty means the step always applies. */
  when: Condition[];
  /** The reply, with placeholders such as {pod.expiryDate}. */
  reply: string;
  /** "quoted" when the agent wrote the reply, "drafted" when the model wrote it at save time. */
  replySource: "quoted" | "drafted";
}

export const maxRuleSteps = 10;
const maxConditionsPerStep = 6;
const maxOneOfValues = 20;
const maxStepSummaryChars = 200;
const maxReplyChars = 2000;
const placeholderPattern = /\{((?:permit|pod)\.[A-Za-z0-9_]+)\}/g;
const sourceLabels: Record<RuleSource, string> = { permit: "Parking permit", pod: "PoD card" };

// ---- Validation -------------------------------------------------------------------------

const scalar = (value: unknown): value is Scalar => ["string", "number", "boolean"].includes(typeof value);
const knownField = (value: unknown) => typeof value === "string" && fieldByKey(value) !== undefined;
const isSource = (value: unknown): value is RuleSource => value === "permit" || value === "pod";

/** A comparison value of the field's type: a number, true/false, or non-empty text (dates are compared as text). */
export function fitsField(key: unknown, value: unknown) {
  const field = typeof key === "string" ? fieldByKey(key) : undefined;
  if (!field) return false;
  if (field.type === "number") return typeof value === "number" && Number.isFinite(value);
  if (field.type === "boolean") return typeof value === "boolean";
  return typeof value === "string" && value.trim() !== "";
}

function validCondition(value: unknown): value is Condition {
  if (!value || typeof value !== "object") return false;
  const condition = value as Record<string, unknown>;
  switch (condition.kind) {
    case "equals": case "notEquals": return scalar(condition.value) && fitsField(condition.field, condition.value);
    case "oneOf": return knownField(condition.field) && Array.isArray(condition.values) && condition.values.length > 0 &&
      condition.values.length <= maxOneOfValues && condition.values.every((item) => fitsField(condition.field, item));
    case "atLeast": case "atMost": return knownField(condition.field) && Number.isFinite(condition.value);
    case "beforeToday": case "onOrAfterToday": return knownField(condition.field) && fieldByKey(condition.field as string)!.type === "date";
    case "found": return isSource(condition.source) && typeof condition.value === "boolean";
    case "permitCount": return Number.isInteger(condition.atLeast) && (condition.atLeast as number) >= 0;
    default: return false;
  }
}

const placeholders = (reply: string) => [...reply.matchAll(placeholderPattern)].map((match) => match[1]);
// Any {token}, so an unknown field in a reply is caught rather than left in the text.
const anyPlaceholder = /\{([^}]*)\}/g;
// [expiry date]-style or masking tokens ([EMAIL]) must never reach a customer: placeholders are {permit.x}/{pod.x}.
const bracketToken = /\[[^\]]*\]/;

function validStep(value: unknown): value is RuleStep {
  if (!value || typeof value !== "object") return false;
  const step = value as Record<string, unknown>;
  return typeof step.summary === "string" && step.summary.trim() !== "" && step.summary.length <= maxStepSummaryChars &&
    typeof step.reply === "string" && step.reply.trim() !== "" && step.reply.length <= maxReplyChars &&
    (step.replySource === "quoted" || step.replySource === "drafted") &&
    Array.isArray(step.when) && step.when.length <= maxConditionsPerStep && step.when.every(validCondition) &&
    !bracketToken.test(step.reply) && [...step.reply.matchAll(anyPlaceholder)].every((match) => knownField(match[1]));
}

/** Rebuilds one condition with only its own properties, and the catalogue's spelling of the field. */
function cleanCondition(condition: Condition): Condition {
  switch (condition.kind) {
    case "found": return { kind: "found", source: condition.source, value: condition.value };
    case "permitCount": return { kind: "permitCount", atLeast: condition.atLeast };
    case "oneOf": return { kind: "oneOf", field: fieldByKey(condition.field)!.key, values: [...condition.values] };
    case "beforeToday": case "onOrAfterToday": return { kind: condition.kind, field: fieldByKey(condition.field)!.key };
    case "atLeast": case "atMost": return { kind: condition.kind, field: fieldByKey(condition.field)!.key, value: condition.value };
    default: return { kind: condition.kind, field: fieldByKey(condition.field)!.key, value: condition.value };
  }
}

/** Steps sent by a browser or read from the store, rebuilt without extra properties, or null when any part is invalid. */
export function readSteps(value: unknown): RuleStep[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > maxRuleSteps || !value.every(validStep)) return null;
  return value.map(({ summary, when, reply, replySource }: RuleStep) => ({ summary, when: when.map(cleanCondition), reply, replySource }));
}

/** The data sources a rule's steps read. */
export function stepSources(steps: readonly RuleStep[]): RuleSource[] {
  const sources = new Set<RuleSource>();
  for (const step of steps) {
    for (const condition of step.when) {
      if (condition.kind === "found") sources.add(condition.source);
      else if (condition.kind === "permitCount") sources.add("permit");
      else sources.add(condition.field.split(".")[0] as RuleSource);
    }
    for (const key of placeholders(step.reply)) sources.add(key.split(".")[0] as RuleSource);
  }
  return [...sources];
}

// ---- Today, subjects, values ------------------------------------------------------------

const uaeDateFormat = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Dubai", year: "numeric", month: "2-digit", day: "2-digit" });

/** Today's date in the UAE as YYYY-MM-DD. */
export function uaeToday(now = new Date()) {
  return uaeDateFormat.format(now);
}

export interface CheckSubject {
  label: string;
  permit: DataRecord | null;
  pod: DataRecord | null;
  permitCount: number;
  /** A failed lookup makes the total permit count unknowable, including on another permit's subject. */
  permitLookupFailure?: DataRecord;
}

/**
 * One subject per permit found or failed (with its beneficiary's card), else one per PoD card, else one for the
 * customer. A confirmed "no permit" travels with the card subjects so rules can check it.
 */
export function checkSubjects(records: readonly DataRecord[]): CheckSubject[] {
  const permits = records.filter((record) => record.source === "permit" && record.status !== "not-found");
  const noPermit = records.find((record) => record.source === "permit" && record.status === "not-found") ?? null;
  const pods = records.filter((record) => record.source === "pod");
  // A card belongs to a permit by beneficiary; the only card is used only when the permit doesn't name one.
  const cardFor = (permit: DataRecord) =>
    pods.find((pod) => pod.beneficiaryId && pod.beneficiaryId === permit.beneficiaryId) ?? (!permit.beneficiaryId && pods.length === 1 ? pods[0] : null);
  const permitCount = permits.filter((permit) => permit.status === "found").length;
  const permitLookupFailure = permits.find((permit) => permit.status === "failed");
  const failure = permitLookupFailure ? { permitLookupFailure } : {};
  if (permits.length) return permits.map((permit) => ({ label: permit.label, permit, pod: cardFor(permit), permitCount, ...failure }));
  if (pods.length) return pods.map((pod) => ({ label: pod.label, permit: noPermit, pod, permitCount: 0 }));
  return [{ label: "This customer", permit: noPermit, pod: null, permitCount: 0 }];
}

const isObject = (value: Json | undefined): value is { [key: string]: Json } =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function readPath(record: Json, path: readonly string[]): Json | undefined {
  let node: Json | undefined = record;
  for (const segment of path) {
    if (!isObject(node)) return undefined;
    const object: { [key: string]: Json } = node;
    const key = Object.keys(object).find((candidate) => candidate.toLowerCase() === segment.toLowerCase());
    node = key === undefined ? undefined : object[key];
  }
  return node;
}

/** "YYYY-MM-DD" from "2026/03/05", "2026-03-05T…" or day-first "05/03/2026"; null when it isn't a date. */
function readDate(value: Json): string | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const yearFirst = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:$|[T ])/.exec(text);
  const dayFirst = /^(\d{1,2})[-/](\d{1,2})[-/](\d{4})$/.exec(text);
  const parts = yearFirst ? [yearFirst[1], yearFirst[2], yearFirst[3]] : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1]] : null;
  if (!parts || !formatDate(Number(parts[0]), Number(parts[1]), Number(parts[2]))) return null;
  return `${parts[0]}-${parts[1].padStart(2, "0")}-${parts[2].padStart(2, "0")}`;
}

/** A comparable value; for yes/no fields, 1/0 and "1"/"0" read as true/false. */
function normalize(value: Json | Scalar, type?: RuleField["type"]): Scalar | null {
  if (type === "boolean" && (value === 1 || value === 0 || value === "1" || value === "0")) return value === 1 || value === "1";
  if (typeof value === "boolean" || typeof value === "number") return value;
  if (typeof value !== "string") return null;
  const text = value.trim();
  if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
  if (text !== "" && Number.isFinite(Number(text))) return Number(text);
  return text.toLowerCase();
}

// ---- Evaluation -------------------------------------------------------------------------

export type ProblemReason = "no-lookup" | "lookup-failed" | "record-not-found" | "missing-field" | "bad-value";

export interface CheckProblem {
  step: number;
  stepSummary: string;
  source: RuleSource;
  /** The catalogue key, when the problem is about one field. */
  field: FieldKey | null;
  reason: ProblemReason;
  /** The permit-service error code for lookup-failed. */
  code?: string;
}

export type StepResult =
  | { status: "reply"; step: number; text: string }
  | { status: "none" }
  | { status: "cannot-check"; problem: CheckProblem };

type Stop = Omit<CheckProblem, "step" | "stepSummary">;
type Holds = boolean | Stop;

const sourceOf = (key: FieldKey) => key.split(".")[0] as RuleSource;

function recordProblem(source: RuleSource, record: DataRecord | null, field: FieldKey | null): Stop | null {
  if (!record) return { source, field, reason: "no-lookup" };
  if (record.status === "failed") return { source, field, reason: "lookup-failed", ...(record.code ? { code: record.code } : {}) };
  return null;
}

function fieldValue(subject: CheckSubject, key: FieldKey): { value: Json; field: RuleField } | Stop {
  const field = fieldByKey(key)!;
  const source = sourceOf(field.key);
  const record = subject[source];
  const problem = recordProblem(source, record, field.key);
  if (problem) return problem;
  if (record!.status === "not-found") return { source, field: field.key, reason: "record-not-found" };
  const value = readPath(record!.record, field.path);
  if (value === undefined || value === null || value === "") return { source, field: field.key, reason: "missing-field" };
  return { value, field };
}

function compare(condition: Exclude<Condition, { kind: "found" | "permitCount" }>, value: Json, field: RuleField, today: string): Holds {
  const bad: Stop = { source: sourceOf(field.key), field: field.key, reason: "bad-value" };
  if (condition.kind === "beforeToday" || condition.kind === "onOrAfterToday") {
    const date = readDate(value);
    if (!date) return bad;
    return condition.kind === "beforeToday" ? date < today : date >= today;
  }
  const actual = normalize(value, field.type);
  if (actual === null) return bad;
  switch (condition.kind) {
    case "atLeast": return typeof actual === "number" ? actual >= condition.value : bad;
    case "atMost": return typeof actual === "number" ? actual <= condition.value : bad;
    case "oneOf": return condition.values.some((item) => normalize(item) === actual);
    case "equals": return normalize(condition.value, field.type) === actual;
    case "notEquals": return normalize(condition.value, field.type) !== actual;
  }
}

function conditionHolds(condition: Condition, subject: CheckSubject, today: string): Holds {
  if (condition.kind === "permitCount") {
    return recordProblem("permit", subject.permitLookupFailure ?? subject.permit, null) ?? subject.permitCount >= condition.atLeast;
  }
  if (condition.kind === "found") {
    const record = subject[condition.source];
    return recordProblem(condition.source, record, null) ?? ((record!.status === "found") === condition.value);
  }
  const read = fieldValue(subject, condition.field);
  return "value" in read ? compare(condition, read.value, read.field, today) : read;
}

/** The reply with placeholders filled (dates as "15 April 2025"), or the problem that stopped it. */
export function fillReply(reply: string, subject: CheckSubject): string | Stop {
  let problem: Stop | null = null;
  const text = reply.replace(placeholderPattern, (match, key: FieldKey) => {
    const read = fieldValue(subject, key);
    if (!("value" in read)) {
      problem ??= read;
      return match;
    }
    if (read.field.type !== "date") return String(read.value);
    const date = readDate(read.value);
    if (!date) {
      problem ??= { source: sourceOf(read.field.key), field: read.field.key, reason: "bad-value" };
      return match;
    }
    const [year, month, day] = date.split("-").map(Number);
    return formatDate(year, month, day)!;
  });
  return problem ?? text;
}

/** Runs the steps in order. The first step whose conditions all hold gives the reply. */
export function evaluateRule(steps: readonly RuleStep[], subject: CheckSubject, today: string): StepResult {
  for (const [index, step] of steps.entries()) {
    const stop = (problem: Stop): StepResult => ({ status: "cannot-check", problem: { ...problem, step: index + 1, stepSummary: step.summary } });
    let holds = true;
    for (const condition of step.when) {
      const outcome = conditionHolds(condition, subject, today);
      if (typeof outcome !== "boolean") return stop(outcome);
      if (!outcome) {
        holds = false;
        break;
      }
    }
    if (!holds) continue;
    const text = fillReply(step.reply, subject);
    return typeof text === "string" ? { status: "reply", step: index + 1, text } : stop(text);
  }
  return { status: "none" };
}

// ---- Problem messages -------------------------------------------------------------------

const lookupReasons: Record<string, string> = {
  timeout: "the permit service didn't respond in time",
  unreachable: "the permit service couldn't be reached from this machine",
  "auth-failed": "the permit service rejected the portal's credentials (ask an admin)",
  "token-missing": "the permit service didn't return a token (ask an admin)",
  "invalid-response": "the permit service returned a response the portal couldn't read",
};

/** A fixed, data-free explanation of why a rule couldn't be checked, with what to do next. */
export function problemMessage(problem: CheckProblem, ruleTitle: string, subjectLabel: string) {
  const what = sourceLabels[problem.source];
  const lower = what.toLowerCase().replace("pod", "PoD");
  const field = problem.field ? fieldByKey(problem.field)! : null;
  const detail = {
    "no-lookup": `No ${lower} data was looked up for this issue. Add the customer's Emirates ID or application ID to the issue and search again.`,
    "lookup-failed": `${what} lookup failed: ${lookupReasons[problem.code ?? ""] ?? "the permit service returned an error"}. Run Find resolution again, or check the ${problem.source === "pod" ? "card" : "permit"} in TAMM.`,
    "record-not-found": `No ${lower} was found, so this step can't be checked. If the rule should cover that, add a "no ${lower}" step before it.`,
    "missing-field": `The ${lower} record has no ${field?.label ?? "value for this field"}. The service may have changed this field, so ask an admin to review the rule.`,
    "bad-value": `The ${field?.label ?? "value"} on the ${lower} record isn't a ${field?.type ?? "value"} the rule can compare. Check the record in TAMM.`,
  }[problem.reason];
  return `${ruleTitle} · ${subjectLabel} — can't check step ${problem.step} ("${problem.stepSummary}"). ${detail}`;
}
