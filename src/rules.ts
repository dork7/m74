// Rules: agent-written guidance with a message to use in resolutions. A rule applies when its
// "applies when" description matches the issue text, when its condition holds on the customer's
// permit or PoD data, or both (when it has both, both must hold).
import type { IssueLookupResponse, Json, Settled } from "./permits";

export const ruleSources = { permit: "Parking permit", pod: "PoD card" } as const;
export type RuleSource = keyof typeof ruleSources;

export const ruleOperators = {
  equals: "equals",
  notEquals: "does not equal",
  contains: "contains",
  notContains: "does not contain",
  isEmpty: "is empty",
  isNotEmpty: "is not empty",
  dateBeforeToday: "is a date before today",
  dateAfterToday: "is a date after today",
} as const;
export type RuleOperator = keyof typeof ruleOperators;

/** Operators that compare against a value; the others take none. */
export const valueOperators: readonly RuleOperator[] = ["equals", "notEquals", "contains", "notContains"];

export interface RuleCondition {
  source: RuleSource;
  /** Field name or dotted path in the response, e.g. "expiryDate" or "vehicleDetails.plateSource". */
  field: string;
  operator: RuleOperator;
  value?: string;
}

export interface Rule {
  id: string;
  title: string;
  appliesWhen: string | null;
  message: string;
  service: string | null;
  condition: RuleCondition | null;
  active: boolean;
  createdAt: string;
  createdBy: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
  deactivatedAt: string | null;
  deactivatedBy: string | null;
}

export interface NewRule {
  title: string;
  appliesWhen?: string;
  message: string;
  service?: string;
  condition?: RuleCondition | null;
}

/** A rule whose "applies when" text matched the issue. */
export interface RuleTextMatch {
  rule: Rule;
  score: number;
  semantic: number | null;
  keyword: number;
  sharedTerms: string[];
  serviceMatch: boolean;
}

export interface RuleMatches {
  threshold: number;
  /** Rules with an "applies when" description that matched the issue text (they may also have a condition). */
  textMatches: RuleTextMatch[];
  /** Active rules with only a condition; they apply when the customer's permit data satisfies it. */
  conditional: Rule[];
}

export interface RuleApi {
  list(): Promise<{ rules: Rule[] }>;
  add(rule: NewRule): Promise<{ id: string }>;
  edit(id: string, rule: NewRule): Promise<Rule>;
  deactivate(id: string): Promise<void>;
}

/** Field suggestions from the permit service's real responses (any field name or dotted path works). */
export const fieldSuggestions: Record<RuleSource, readonly string[]> = {
  permit: [
    "serviceNameEn", "isRequestOpen", "isRenewable", "isEditable", "expiryDate", "permitEndDate", "permitStartDate",
    "approvalEndDate", "isTourist", "regionId", "beneficiaryNationalityId", "entityName", "editCount",
    "vehicleDetails.plateSource", "vehicleDetails.plateColor", "vehicleDetails.plateKind", "vehicleDetails.vehicleLicenseExpiryDate",
    "vehicleDetails.isRelativeVehicle", "vehicleDetails.rentalEndDate",
  ],
  pod: ["expiryDate", "disabilityTypeId", "podCardNo", "gender", "nationalityId"],
};

/** One permit or PoD record from a lookup, with the label shown as evidence. */
export interface DataRecord {
  source: RuleSource;
  label: string;
  record: Json;
}

const isRecord = (value: Json | undefined): value is { [key: string]: Json } =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The payload inside { success, data } / { result } envelopes. */
function payload(settled: Settled | undefined): Json | undefined {
  if (!settled || !("data" in settled)) return undefined;
  let node: Json = settled.data;
  // success: false is the service's "no data" answer.
  const top = node;
  if (isRecord(top) && Object.keys(top).some((key) => key.toLowerCase() === "success" && top[key] === false)) return undefined;
  for (let depth = 0; depth < 3 && isRecord(node); depth++) {
    const key = Object.keys(node).find((candidate) => /^(data|result)$/i.test(candidate));
    if (key === undefined || !(isRecord(node[key]) || Array.isArray(node[key]))) break;
    node = node[key];
  }
  return node;
}

/** Landing-page summary and request details merged into one record (details win). */
function permitRecord(summary: Json, details: Settled): Json {
  const detail = payload(details);
  return { ...(isRecord(summary) ? summary : {}), ...(isRecord(detail) ? detail : {}) };
}

/** Every permit and PoD record in a permit lookup, each PoD card once. */
export function lookupRecords(response: IssueLookupResponse): DataRecord[] {
  const records: DataRecord[] = [];
  const pods = new Map<string, Settled>();
  for (const lookup of response.lookups) {
    for (const permit of lookup.result?.permits ?? []) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`, record: permitRecord(permit.summary, permit.details) });
    }
    for (const [id, settled] of Object.entries(lookup.result?.pod ?? {})) if (!pods.has(id)) pods.set(id, settled);
  }
  for (const application of response.applications ?? []) {
    const permit = application.result?.permit;
    const detail = permit && payload(permit.details);
    if (permit && isRecord(detail) && Object.keys(detail).length) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`, record: permitRecord(null, permit.details) });
    }
    for (const [id, settled] of Object.entries(application.result?.pod ?? {})) if (!pods.has(id)) pods.set(id, settled);
  }
  for (const [id, settled] of pods) {
    const record = payload(settled);
    if (isRecord(record) && Object.keys(record).length) records.push({ source: "pod", label: `PoD card for ${id}`, record });
  }
  return records;
}

/** Values at a dotted path, matching keys case-insensitively and looking inside arrays. */
export function valuesAt(record: Json, path: string): Json[] {
  let nodes: Json[] = [record];
  for (const part of path.split(".")) {
    nodes = nodes.flatMap((node) => (Array.isArray(node) ? node : [node])).flatMap((node) => {
      if (!isRecord(node)) return [];
      const key = Object.keys(node).find((candidate) => candidate.toLowerCase() === part.toLowerCase());
      return key === undefined ? [] : [node[key]];
    });
  }
  return nodes.flatMap((node) => (Array.isArray(node) ? node : [node]));
}

/** Calendar date from yyyy/MM/dd, yyyy-MM-dd (optionally with a time) or dd/MM/yyyy; null otherwise. */
export function parseDate(value: Json): Date | null {
  if (typeof value !== "string") return null;
  const text = value.trim();
  const iso = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})/.exec(text);
  const dayFirst = /^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/.exec(text);
  const [year, month, day] = iso ? [iso[1], iso[2], iso[3]] : dayFirst ? [dayFirst[3], dayFirst[2], dayFirst[1]] : [];
  if (!year) return null;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return date.getMonth() === Number(month) - 1 ? date : null;
}

const text = (value: Json) => (value === null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value)).trim().toLowerCase();
const display = (value: Json) => (value !== null && typeof value === "object" ? JSON.stringify(value) : String(value)).trim();
const empty = (value: Json | undefined) => value === undefined || value === null || text(value) === "" || text(value) === "{}";

/** Whether one value satisfies the operator. `today` is a local calendar date at midnight. */
function holds(operator: RuleOperator, value: Json | undefined, expected: string, today: Date) {
  const target = expected.trim().toLowerCase();
  switch (operator) {
    case "equals": return !empty(value) && text(value!) === target;
    case "notEquals": return !empty(value) && text(value!) !== target;
    case "contains": return !empty(value) && text(value!).includes(target);
    case "notContains": return !empty(value) && !text(value!).includes(target);
    case "isEmpty": return empty(value);
    case "isNotEmpty": return !empty(value);
    case "dateBeforeToday": return (parseDate(value ?? null)?.getTime() ?? Infinity) < today.getTime();
    case "dateAfterToday": return (parseDate(value ?? null)?.getTime() ?? -Infinity) > today.getTime();
  }
}

export const startOfToday = (now = new Date()) => new Date(now.getFullYear(), now.getMonth(), now.getDate());

/**
 * Where the condition holds, as evidence lines ("Application X: expiryDate is 2025/01/01").
 * Empty when it holds nowhere. A missing field counts as empty.
 */
export function conditionEvidence(condition: RuleCondition, records: DataRecord[], today = startOfToday()) {
  const evidence: string[] = [];
  for (const { source, label, record } of records) {
    if (source !== condition.source) continue;
    const values = valuesAt(record, condition.field);
    const candidates: (Json | undefined)[] = values.length ? values : [undefined];
    const index = candidates.findIndex((value) => holds(condition.operator, value, condition.value ?? "", today));
    if (index >= 0) evidence.push(`${label}: ${condition.field} is ${empty(candidates[index]) ? "empty" : display(candidates[index]!)}`);
  }
  return evidence;
}

export function describeCondition(condition: RuleCondition) {
  const value = valueOperators.includes(condition.operator) ? ` "${condition.value ?? ""}"` : "";
  return `${ruleSources[condition.source]} · ${condition.field} ${ruleOperators[condition.operator]}${value}`;
}

/** A rule that applies to the current issue, with why. */
export interface AppliedRule {
  rule: Rule;
  /** Set when the rule's "applies when" text matched the issue. */
  textMatch: RuleTextMatch | null;
  /** Where its condition held in the permit data (empty when it has no condition). */
  evidence: string[];
}

/**
 * Rules that apply: text-only matches at once; rules with a condition once permit data is in (`records`
 * null means the lookup is still running, an empty array means there is no permit data).
 */
export function applicableRules(matches: RuleMatches, records: DataRecord[] | null, today = startOfToday()) {
  const applied: AppliedRule[] = [];
  let waitingForData = false;
  const check = (rule: Rule, textMatch: RuleTextMatch | null) => {
    if (!rule.condition) return void applied.push({ rule, textMatch, evidence: [] });
    if (records === null) return void (waitingForData = true);
    const evidence = conditionEvidence(rule.condition, records, today);
    if (evidence.length) applied.push({ rule, textMatch, evidence });
  };
  for (const match of matches.textMatches) check(match.rule, match);
  for (const rule of matches.conditional) check(rule, null);
  return { applied, waitingForData };
}
