// Rules: agent-written guidance with a message to use in resolutions. A rule applies when its
// "applies when" description matches the issue text. A rule can also pass the customer's permit and/or
// PoD data (stripped of identity fields) to the local AI, which decides whether the rule applies and
// writes a response for this customer; with both, the AI is asked only when the description matches.
import type { IssueLookupOutcome, Json, Permit, Settled } from "./permits";
import type { RuleStep, RuleTopic } from "./rule-steps";

export const ruleSources = { permit: "Parking permit", pod: "PoD card" } as const;
export type RuleSource = keyof typeof ruleSources;

export interface Rule {
  id: string;
  title: string;
  appliesWhen: string | null;
  message: string;
  service: string | null;
  /** Data the local AI may read to check this rule; empty means no AI check. */
  aiData: RuleSource[];
  topic: RuleTopic | null;
  /** Confirmed steps checked by code; null means the rule needs confirming. */
  steps: RuleStep[] | null;
  /** How the rule was checked for dates. A rule with steps is used only when this is confirmed (isDateConfirmed). */
  dateCheck: DateCheckStatus | null;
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
  message?: string;
  service?: string;
  aiData?: RuleSource[];
  topic?: RuleTopic;
  steps?: RuleStep[];
  /** The agent's answer to "Does this rule depend on a date or time?", when the translation asked it. */
  dateAnswer?: DateAnswer;
}

/**
 * The date check of a rule with steps: "not-dated" when code and the local AI both found no date or time,
 * "answered-no" when they didn't agree and the agent said the rule doesn't depend on one, and "unconfirmed" when a
 * re-check of a rule saved before the date check found one or was unsure. Null: saved before the date check, not
 * re-checked yet.
 */
export type DateCheckStatus = "not-dated" | "answered-no" | "unconfirmed";
export type DateAnswer = "yes" | "no";

/** A sentence that code and the local AI didn't agree on, or that the local AI couldn't judge, with why. */
export interface DateQuestion {
  sentence: string;
  reason: string;
}

/** Whether a rule's date check lets its steps be used. */
export const isDateConfirmed = (rule: Pick<Rule, "dateCheck">) => rule.dateCheck === "not-dated" || rule.dateCheck === "answered-no";

export interface RuleTranslation {
  topic: RuleTopic;
  steps: RuleStep[];
  unsupported: string[];
  /** Sentences to ask "Does this rule depend on a date or time?" about. Save waits for the answer. */
  dateQuestion: DateQuestion[];
  model: string;
}

/** The local AI's answer for one rule and one customer. */
export interface RuleCheck {
  ruleId: string;
  applies: "yes" | "no" | "unclear";
  reason: string;
  /** A response for this customer based on the rule's message; empty when the rule doesn't apply. */
  response: string;
  model: string;
}

/** A rule whose "applies when" text matched the issue. */
export interface RuleTextMatch {
  rule: Rule;
  score: number;
  semantic: number | null;
  semanticVia?: "issue" | "resolution" | null;
  keyword: number;
  sharedTerms: string[];
  serviceMatch: boolean;
}

export interface RuleMatches {
  threshold: number;
  /** Rules with an "applies when" description that matched the issue text (they may also have an AI check). */
  textMatches: RuleTextMatch[];
  /** Active rules without an "applies when" description: the AI decides from the customer's data. */
  aiOnly: Rule[];
  /** Active rules with confirmed steps, checked by code in the browser. */
  checked: Rule[];
}

export interface RuleApi {
  list(): Promise<{ rules: Rule[] }>;
  add(rule: NewRule): Promise<{ id: string }>;
  edit(id: string, rule: NewRule): Promise<Rule>;
  translate(input: { title: string; appliesWhen: string }): Promise<RuleTranslation>;
  deactivate(id: string): Promise<void>;
  /** Asks the local AI whether the rule applies to this issue and customer data. */
  check(issue: string, ruleId: string, records: DataRecord[]): Promise<RuleCheck>;
}

/** One permit or PoD record from a lookup, labelled for the AI. */
export interface DataRecord {
  source: RuleSource;
  label: string;
  record: Json;
  /** "found" with data, "not-found" when the service confirmed there is none, "failed" when the lookup errored. */
  status: "found" | "not-found" | "failed";
  /** The permit-service error code when status is "failed". */
  code?: string;
  /** The beneficiary's Emirates ID, linking a permit to its PoD card. */
  beneficiaryId?: string;
}

const isRecord = (value: Json | undefined): value is { [key: string]: Json } =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The payload inside { success, data } / { result } envelopes. */
function payload(settled: Settled | undefined): Json | undefined {
  if (!settled || !("data" in settled)) return undefined;
  let node: Json = settled.data;
  for (let depth = 0; depth < 3 && isRecord(node); depth++) {
    // success: false is the service's "no data" answer.
    if (Object.entries(node).some(([key, value]) => key.toLowerCase() === "success" && value === false)) return undefined;
    const key = Object.keys(node).find((candidate) => /^(data|result)$/i.test(candidate));
    if (key === undefined) break;
    node = node[key];
  }
  return node;
}

type RecordIdentity = Pick<DataRecord, "source" | "label" | "beneficiaryId">;

function failedRecord(identity: RecordIdentity, code: string): DataRecord {
  return { ...identity, status: "failed", code, record: {} };
}

function lookupRecord(identity: RecordIdentity, settled: Settled, summary?: Json): DataRecord {
  if ("error" in settled && settled.error !== "not-found") return failedRecord(identity, settled.error);
  const detail = payload(settled);
  if (!isRecord(detail) || !Object.keys(detail).length) {
    return { ...identity, status: "not-found", record: { found: false } };
  }
  const record = isRecord(summary) ? { ...summary, ...detail } : detail;
  return { ...identity, status: "found", record };
}

function permitRecord(permit: Permit): DataRecord {
  return lookupRecord({
    source: "permit", label: `Application ${permit.zhoApplicationId}`,
    beneficiaryId: permit.beneficiaryEmiratesId ?? undefined,
  }, permit.details, permit.summary);
}

/** Permit and PoD records from a lookup, including confirmed absences and errors. */
export function lookupRecords(response: IssueLookupOutcome): DataRecord[] {
  const records: DataRecord[] = [];
  if ("lookupError" in response) {
    return [
      failedRecord({ source: "permit", label: "Parking permits" }, response.lookupError),
      failedRecord({ source: "pod", label: "PoD card" }, response.lookupError),
    ];
  }
  const applicationIndices = new Map<string, number>();
  function collectPermit(applicationId: string, record: DataRecord) {
    const key = applicationId.toUpperCase();
    const index = applicationIndices.get(key);
    if (index === undefined) {
      applicationIndices.set(key, records.length);
      records.push(record);
      return;
    }
    const previous = records[index];
    if ((previous.status === "failed" && record.status === "not-found") ||
        (previous.status !== "found" && record.status === "found")) {
      records[index] = record;
    }
  }
  const pods = new Map<string, DataRecord>();
  function rememberPod(id: string, next: DataRecord) {
    const previous = pods.get(id);
    if (previous?.status === "found") return;
    if (previous?.status === "not-found" && next.status !== "found") return;
    if (previous && next.status === "failed") return;
    pods.set(id, next);
  }
  function collectPods(results: Record<string, Settled>) {
    for (const [id, settled] of Object.entries(results)) {
      rememberPod(id, lookupRecord({ source: "pod", label: `PoD card for ${id}`, beneficiaryId: id }, settled));
    }
  }
  for (const { emiratesId, result, code } of response.lookups) {
    const permit = { source: "permit" as const, label: "Parking permits", beneficiaryId: emiratesId };
    if (!result) {
      const failure = code ?? "upstream-error";
      records.push(failedRecord(permit, failure));
      rememberPod(emiratesId, failedRecord({ source: "pod", label: "PoD card", beneficiaryId: emiratesId }, failure));
      continue;
    }
    if (result.permits.length) {
      for (const entry of result.permits) collectPermit(entry.zhoApplicationId, permitRecord(entry));
    } else records.push(lookupRecord(permit, { data: null }));
    collectPods(result.pod);
  }
  for (const { applicationId, result, code } of response.applications ?? []) {
    collectPermit(result?.permit.zhoApplicationId ?? applicationId, result
      ? permitRecord(result.permit)
      : lookupRecord({ source: "permit", label: `Application ${applicationId}` }, { error: code ?? "upstream-error" }));
    if (result) collectPods(result.pod);
  }
  return [...records, ...pods.values()];
}

/** Legacy AI checks use actual permit data and can also act on a confirmed missing PoD card. */
export function legacyCheckRecord(record: DataRecord): boolean {
  return record.status === "found" || (record.source === "pod" && record.status === "not-found");
}

const aiCanRead = (rule: Rule, record: DataRecord) => legacyCheckRecord(record) && rule.aiData.includes(record.source);

/** A rule that applies to the current issue, with why. */
export interface AppliedRule {
  rule: Rule;
  /** Set when the rule's "applies when" text matched the issue. */
  textMatch: RuleTextMatch | null;
}

/**
 * Rules that apply: text matches without an AI check at once. Rules with an AI check (text-matched or
 * AI-only) go to `aiCandidates` once there is customer data of the kind they read (`records` null means
 * the permit lookup is still running). Without that data, a text-matched rule applies as usual and an
 * AI-only rule doesn't.
 */
export function applicableRules(matches: RuleMatches, records: DataRecord[] | null) {
  const applied: AppliedRule[] = [];
  const aiCandidates: AppliedRule[] = [];
  let waitingForData = false;
  const check = (rule: Rule, textMatch: RuleTextMatch | null) => {
    if (!rule.aiData.length) return void (textMatch && applied.push({ rule, textMatch }));
    if (records === null) return void (waitingForData = true);
    if (records.some((record) => aiCanRead(rule, record))) return void aiCandidates.push({ rule, textMatch });
    if (textMatch) applied.push({ rule, textMatch });
  };
  for (const match of matches.textMatches) check(match.rule, match);
  for (const rule of matches.aiOnly) check(rule, null);
  return { applied, aiCandidates, waitingForData };
}

/** The records a rule's AI check may read, without attachments, ready to send to the server. */
export function recordsForAi(rule: Rule, records: DataRecord[]): DataRecord[] {
  return records.filter((record) => aiCanRead(rule, record)).map(({ source, label, status, record }) => ({
    source, label, status, record: compact(record),
  }));
}

const attachmentKey = /attachment|base64/i;
// Strings this long are attachment content or blobs, not fields a rule needs.
const maxFieldChars = 500;

/** A copy of `value` without attachments and long blobs. */
export function compact(value: Json, depth = 0): Json {
  if (depth > 6) return null;
  if (Array.isArray(value)) return value.map((item) => compact(item, depth + 1));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value)
      .filter(([key, inner]) => !attachmentKey.test(key) && !(typeof inner === "string" && inner.length > maxFieldChars))
      .map(([key, inner]) => [key, compact(inner, depth + 1)]));
  }
  return value;
}
