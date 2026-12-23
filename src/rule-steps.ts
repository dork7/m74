// Rule steps: ordered checks over permit and PoD data, run by code on every issue (ADR 0005).
// Shared by the browser (finder, rule test) and the server (validating saved steps). No model here.
import type { Json } from "./permits";
import type { DataRecord, RuleSource } from "./rules";
import { fieldByKey, isTimeField, type FieldKey, type FieldType, type RuleField } from "./rule-fields.ts";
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
  /** Date conditions are not checked for now: a rule with one is refused when it is saved or run. */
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
export const maxReplyChars = 2000;
const placeholderPattern = /\{((?:permit|pod)\.[A-Za-z0-9_]+)\}/g;
const sourceLabels: Record<RuleSource, string> = { permit: "Parking permit", pod: "PoD card" };

// ---- Validation -------------------------------------------------------------------------

const knownField = (value: unknown) => typeof value === "string" && fieldByKey(value) !== undefined;
const isSource = (value: unknown): value is RuleSource => value === "permit" || value === "pod";

function comparisonValue(value: unknown, field: RuleField | undefined): boolean {
  if (!field) return false;
  if (field.type === "number") return Number.isFinite(value);
  if (field.type === "boolean") return typeof value === "boolean";
  if (field.type === "date") return typeof value === "string" && readDate(value) !== null;
  return typeof value === "string";
}

function validCondition(value: unknown): value is Condition {
  if (!value || typeof value !== "object") return false;
  const condition = value as Record<string, unknown>;
  const field = typeof condition.field === "string" ? fieldByKey(condition.field) : undefined;
  switch (condition.kind) {
    case "equals": case "notEquals": return comparisonValue(condition.value, field);
    case "oneOf": return field?.type !== "boolean" && Array.isArray(condition.values) && condition.values.length > 0 &&
      condition.values.length <= maxOneOfValues && condition.values.every((item) => comparisonValue(item, field));
    case "atLeast": case "atMost": return field?.type === "number" && Number.isFinite(condition.value);
    case "beforeToday": case "onOrAfterToday": return field?.type === "date";
    case "found": return isSource(condition.source) && typeof condition.value === "boolean";
    case "permitCount": return Number.isInteger(condition.atLeast) && (condition.atLeast as number) >= 0;
    default: return false;
  }
}

const placeholders = (reply: string) => [...reply.matchAll(placeholderPattern)].map((match) => match[1]);
// Any {source.name} token, so an unknown field in a reply is caught rather than left in the text.
const anyPlaceholder = /\{((?:permit|pod)\.[^}\s]+)\}/g;

function validStep(value: unknown): value is RuleStep {
  if (!value || typeof value !== "object") return false;
  const step = value as Record<string, unknown>;
  return typeof step.summary === "string" && step.summary.trim() !== "" && step.summary.length <= maxStepSummaryChars &&
    typeof step.reply === "string" && step.reply.trim() !== "" && step.reply.length <= maxReplyChars &&
    (step.replySource === "quoted" || step.replySource === "drafted") &&
    Array.isArray(step.when) && step.when.length <= maxConditionsPerStep && step.when.every(validCondition) &&
    [...step.reply.matchAll(anyPlaceholder)].every((match) => knownField(match[1]));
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

/**
 * Whether a condition compares a date or a time field (isTimeField). Date and time conditions are blocked for now (owner decision, 2026-12-22): such a
 * step is never saved or run, because every way of reading their wording into steps was found to get some days wrong.
 */
export function isDateCondition(condition: Condition): boolean {
  if (condition.kind === "beforeToday" || condition.kind === "onOrAfterToday") return true;
  const field = "field" in condition ? fieldByKey(condition.field) : undefined;
  const values = "values" in condition ? condition.values : "value" in condition ? [condition.value] : [];
  return (field !== undefined && isTimeField(field)) || values.some(isDateValue);
}

// A value that is a date, a time of day, a duration, or a status about expiry or validity, in any field.
const dateValue = new RegExp([
  String.raw`^\s*(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*\d{2,4}|\d{1,2}\s*/\s*\d{1,2}|\d{1,2}:\d{2})`,
  String.raw`^\s*P(?:\d+[YMWD])+(?:T\d+[HMS])*\s*$|^\s*PT\d+[HMS]`,
  String.raw`\d\s*(?:d|h|w|m|y|days?|weeks?|months?|years?|hours?|minutes?|يوم\S*|ايام|أيام|شهر\S*|اشهر|أشهر|سن\S*|ساع\S*)(?![\p{L}])`,
  String.raw`\b(?:expir\w*|lapsed|overdue|outdated|valid|invalid|ended|finished|terminated)\b|(?<!\p{L})(?:منته\S*|انته\S*|صالح\S*|ساري\S*)`,
].join("|"), "iu");

/** Whether a compared value is a date, a time, a duration or an expiry status, with Western or Arabic-Indic digits. */
export const isDateValue = (value: unknown): boolean =>
  typeof value === "string" && dateValue.test(value.replace(/[٠-٩۰-۹]/g, (digit) => String(digit.charCodeAt(0) & 0xF)));

/** Whether any step of a rule compares a date. */
export const hasDateCondition = (steps: readonly RuleStep[]) => steps.some(({ when }) => when.some(isDateCondition));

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
  permitCount: number | Stop;
}

/** One subject per permit (with its beneficiary's card), else one per PoD card, else one empty subject. */
export function checkSubjects(records: readonly DataRecord[]): CheckSubject[] {
  const permits = records.filter((record) => record.source === "permit");
  const pods = records.filter((record) => record.source === "pod");
  const failedPermit = permits.find((permit) => permit.status === "failed");
  const permitCount = failedPermit || !permits.length
    ? recordProblem("permit", failedPermit ?? null, null)!
    : permits.filter((permit) => permit.status === "found").length;
  function cardFor(permit: DataRecord): DataRecord | null {
    const pod = permit.beneficiaryId
      ? pods.find((record) => record.beneficiaryId === permit.beneficiaryId)
      : pods.length === 1 && !pods[0].beneficiaryId ? pods[0] : undefined;
    if (pod) return pod;
    // A failed lookup can stop before the service gets to the associated PoD card.
    return permit.status === "failed"
      ? { source: "pod", label: sourceLabels.pod, status: "failed", code: permit.code, record: {} }
      : null;
  }
  if (permits.length) return permits.map((permit) => ({ label: permit.label, permit, pod: cardFor(permit), permitCount }));
  if (pods.length) return pods.map((pod) => ({ label: pod.label, permit: null, pod, permitCount }));
  return [{ label: "This customer", permit: null, pod: null, permitCount }];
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

function comparisonValueFromData(value: Json, type: FieldType): Scalar | null {
  const text = typeof value === "string" ? value.trim().toLowerCase() : "";
  switch (type) {
    case "text": return text || null;
    case "date": return readDate(value);
    case "number": {
      const number = typeof value === "number" ? value : text ? Number(text) : NaN;
      return Number.isFinite(number) ? number : null;
    }
    case "boolean":
      if (value === true || value === 1 || text === "true" || text === "1") return true;
      if (value === false || value === 0 || text === "false" || text === "0") return false;
      return null;
  }
}

// ---- Evaluation -------------------------------------------------------------------------

export type ProblemReason = "no-lookup" | "lookup-failed" | "record-not-found" | "missing-field" | "bad-value" | "date-condition";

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
  const actual = comparisonValueFromData(value, field.type);
  if (actual === null) return bad;
  switch (condition.kind) {
    case "atLeast": return typeof actual === "number" ? actual >= condition.value : bad;
    case "atMost": return typeof actual === "number" ? actual <= condition.value : bad;
    case "oneOf": {
      const options = condition.values.map((item) => comparisonValueFromData(item, field.type));
      return options.includes(null) ? bad : options.includes(actual);
    }
    case "equals": case "notEquals": {
      const expected = comparisonValueFromData(condition.value, field.type);
      if (expected === null) return bad;
      return condition.kind === "equals" ? expected === actual : expected !== actual;
    }
  }
}

function conditionHolds(condition: Condition, subject: CheckSubject, today: string): Holds {
  if (condition.kind === "permitCount") {
    return typeof subject.permitCount === "number" ? subject.permitCount >= condition.atLeast : subject.permitCount;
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
    const value = comparisonValueFromData(read.value, read.field.type);
    if (value === null) {
      problem ??= { source: sourceOf(read.field.key), field: read.field.key, reason: "bad-value" };
      return match;
    }
    if (read.field.type !== "date") return String(read.value);
    const [year, month, day] = String(value).split("-").map(Number);
    return formatDate(year, month, day)!;
  });
  return problem ?? text;
}

/** A rule with a date condition is never run: the problem names its first date step. */
function dateProblem(steps: readonly RuleStep[]): StepResult | null {
  const index = steps.findIndex(({ when }) => when.some(isDateCondition));
  if (index < 0) return null;
  const condition = steps[index].when.find(isDateCondition) as Extract<Condition, { field: FieldKey }>;
  return { status: "cannot-check", problem: {
    step: index + 1, stepSummary: steps[index].summary, source: sourceOf(condition.field), field: condition.field, reason: "date-condition",
  } };
}

/** Runs the steps in order. The first step whose conditions all hold gives the reply. No date condition is ever run. */
export function evaluateRule(steps: readonly RuleStep[], subject: CheckSubject, today: string): StepResult {
  const blocked = dateProblem(steps);
  if (blocked) return blocked;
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
export function problemMessage(problem: CheckProblem, ruleTitle: string) {
  const what = sourceLabels[problem.source];
  const lower = what.toLowerCase().replace("pod", "PoD");
  const field = problem.field ? fieldByKey(problem.field)! : null;
  const detail = {
    "no-lookup": `No ${lower} data was looked up for this issue. Add the customer's Emirates ID or application ID to the issue and search again.`,
    "lookup-failed": `${what} lookup failed: ${lookupReasons[problem.code ?? ""] ?? "the permit service returned an error"}. Run Find resolution again, or check the ${problem.source === "pod" ? "card" : "permit"} in TAMM.`,
    "record-not-found": `No ${lower} was found, so this step can't be checked. If the rule should cover that, add a "no ${lower}" step before it.`,
    "missing-field": `The ${lower} record has no ${field?.label ?? "value for this field"}. The service may have changed this field, so ask an admin to review the rule.`,
    "date-condition": "Rules with a date or time condition aren't checked for now. Edit the rule to remove the date, then translate and save it again.",
    "bad-value": `The ${field?.label ?? "value"} on the ${lower} record isn't a ${field?.type ?? "value"} the rule can compare. Check the record in TAMM.`,
  }[problem.reason];
  return `${ruleTitle} · ${what} — can't check step ${problem.step} ("${problem.stepSummary}"). ${detail}`;
}
