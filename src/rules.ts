// Rules describe when to respond and what to say. The local AI checks the issue and selected
// customer data, then writes a response. `message` remains for rules saved before this form changed.
import type { IssueLookupResponse, Json, Settled } from "./permits";
import type { RuleStep, RuleTopic } from "./rule-steps";

export const ruleSources = { permit: "Parking permit", pod: "PoD card" } as const;
export type RuleSource = keyof typeof ruleSources;

export interface Rule {
  id: string;
  title: string;
  appliesWhen: string | null;
  /** Legacy fixed message, empty for description-driven rules. */
  message: string;
  service: string | null;
  /** Data the local AI may read to check this rule; empty means no AI check. */
  aiData: RuleSource[];
  /** What the rule handles, chosen when it was confirmed (ADR 0005). */
  topic: RuleTopic | null;
  /** Confirmed steps checked by code; null means the rule still needs confirming. */
  steps: RuleStep[] | null;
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
}

/** A rule translated into steps by the local model, for the agent to confirm. Nothing is stored. */
export interface RuleTranslation {
  topic: RuleTopic;
  steps: RuleStep[];
  /** Sentences that can't be checked from permit or PoD data; saving is blocked while any remain. */
  unsupported: string[];
  model: string;
}

/** The local AI's answer for one rule and one customer. */
export interface RuleCheck {
  ruleId: string;
  applies: "yes" | "no" | "unclear";
  reason: string;
  /** A response for this customer based on the description; empty when the rule doesn't apply. */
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
  /** Active rules with confirmed steps, checked by code in the browser (ADR 0005). */
  checked: Rule[];
}

export interface RuleApi {
  list(): Promise<{ rules: Rule[] }>;
  add(rule: NewRule): Promise<{ id: string }>;
  edit(id: string, rule: NewRule): Promise<Rule>;
  deactivate(id: string): Promise<void>;
  /** Asks the local AI whether the rule applies to this issue and customer data. */
  check(issue: string, ruleId: string, records: DataRecord[]): Promise<RuleCheck>;
  /** Tests an unsaved rule against live permit data without storing the identifier or response. */
  test(input: NewRule & { issue: string }): Promise<RuleCheck & { records: number }>;
  /** Translates an unsaved rule into steps with the local model; only masked rule text is sent. */
  translate(input: { title: string; appliesWhen: string }): Promise<RuleTranslation>;
  /** Rephrases an unsaved description as instructions for the rule-checking agent. */
  rephraseDescription(description: string): Promise<{ description: string; model: string }>;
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
function permitRecord(summary: Json, details: Settled, zhoApplicationId: string): Json {
  const detail = payload(details);
  return { ...(isRecord(summary) ? summary : {}), ...(isRecord(detail) ? detail : {}), zhoApplicationId };
}

const beneficiary = (permit: { beneficiaryEmiratesId: string | null }) =>
  (permit.beneficiaryEmiratesId ? { beneficiaryId: permit.beneficiaryEmiratesId } : {});

/** Permit records: one per permit found, a not-found record for a completed lookup with none, a failed record per error. */
function permitRecords(response: IssueLookupResponse): DataRecord[] {
  const records: DataRecord[] = [];
  for (const lookup of response.lookups) {
    if (lookup.error !== undefined || !lookup.result) {
      records.push({ source: "permit", label: "Parking permit lookup", record: {}, status: "failed", ...(lookup.code ? { code: lookup.code } : {}) });
      continue;
    }
    if (!lookup.result.permits.length) records.push({ source: "permit", label: "Parking permit", record: {}, status: "not-found" });
    for (const permit of lookup.result.permits) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`,
        record: permitRecord(permit.summary, permit.details, permit.zhoApplicationId), status: "found", ...beneficiary(permit) });
    }
  }
  for (const application of response.applications ?? []) {
    const permit = application.result?.permit;
    const detail = permit && payload(permit.details);
    if (application.error !== undefined) {
      records.push({ source: "permit", label: `Application ${application.applicationId}`, record: {}, status: "failed",
        ...(application.code ? { code: application.code } : {}) });
    } else if (permit && "error" in permit.details) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`, record: {}, status: "failed",
        code: permit.details.error, ...beneficiary(permit) });
    } else if (permit && isRecord(detail) && Object.keys(detail).length) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`,
        record: permitRecord(null, permit.details, permit.zhoApplicationId), status: "found", ...beneficiary(permit) });
    }
  }
  return records;
}

/** One record per PoD card looked up: found, confirmed missing, or failed. */
function podRecords(response: IssueLookupResponse): DataRecord[] {
  const pods = new Map<string, Settled>();
  const results = [...response.lookups.map((lookup) => lookup.result), ...(response.applications ?? []).map((application) => application.result)];
  for (const result of results) for (const [id, settled] of Object.entries(result?.pod ?? {})) if (!pods.has(id)) pods.set(id, settled);
  return [...pods].map(([id, settled]): DataRecord => {
    const record = payload(settled);
    const label = `PoD card for ${id}`;
    if (isRecord(record) && Object.keys(record).length) return { source: "pod", label, record, status: "found", beneficiaryId: id };
    // A completed lookup with no card is evidence for rules that handle missing PoD cards.
    if ("data" in settled || settled.error === "not-found") return { source: "pod", label, record: { found: false, emiratesId: id }, status: "not-found", beneficiaryId: id };
    // Other errors don't establish that there's no card: code checks stop and say the lookup failed.
    return { source: "pod", label, record: {}, status: "failed", code: settled.error, beneficiaryId: id };
  });
}

/** Every permit and PoD record in a permit lookup, each PoD card once. */
export function lookupRecords(response: IssueLookupResponse): DataRecord[] {
  return [...permitRecords(response), ...podRecords(response)];
}

/** Stands for a permit lookup that failed as a whole, so rule checks report it rather than asking for an ID. */
export function failedLookupRecords(): DataRecord[] {
  return [
    { source: "permit", label: "Parking permit lookup", record: {}, status: "failed" },
    { source: "pod", label: "PoD card lookup", record: {}, status: "failed" },
  ];
}

/** Records the legacy AI check (ADR 0002) reads: data it had before ADR 0005, never failed or empty permit records. */
const legacyRecord = (record: DataRecord) => record.status === "found" || (record.source === "pod" && record.status === "not-found");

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
export function applicableRules(matches: RuleMatches, allRecords: DataRecord[] | null) {
  // A failed lookup is no data for the AI check (ADR 0002 path); code checks report it instead.
  const records = allRecords && allRecords.filter(legacyRecord);
  const applied: AppliedRule[] = [];
  const aiCandidates: AppliedRule[] = [];
  let waitingForData = false;
  const check = (rule: Rule, textMatch: RuleTextMatch | null) => {
    if (!rule.aiData.length && rule.message) return void (textMatch && applied.push({ rule, textMatch }));
    if (records === null) return void (waitingForData = true);
    if (!rule.aiData.length) return void aiCandidates.push({ rule, textMatch });
    if (records.some((record) => rule.aiData.includes(record.source))) return void aiCandidates.push({ rule, textMatch });
    if (textMatch && rule.message) applied.push({ rule, textMatch });
  };
  for (const match of matches.textMatches) check(match.rule, match);
  for (const rule of matches.aiOnly) check(rule, null);
  return { applied, aiCandidates, waitingForData };
}

/** The records a rule's AI check may read, without attachments, ready to send to the server. */
export function recordsForAi(rule: Rule, records: DataRecord[]): DataRecord[] {
  return records.filter((record) => legacyRecord(record) && rule.aiData.includes(record.source)).map((record) => ({ ...record, record: compact(record.record) }));
}

const attachmentKey = /attachment|base64/i;

/** A copy of `value` without attachment fields; other fields remain intact. */
export function compact(value: Json): Json {
  if (Array.isArray(value)) return value.map((item) => compact(item));
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value)
      .filter(([key]) => !attachmentKey.test(key))
      .map(([key, inner]) => [key, compact(inner)]));
  }
  return value;
}
