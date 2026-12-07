// Rules: stored masked, embedded locally, and matched to an issue's text with the same hybrid
// scoring as resolutions. Conditions on permit data are checked in the browser, where that data is.
import type { DataRecord, NewRule, Rule, RuleCheck, RuleCondition, RuleMatches, RuleSource } from "../rules.ts";
import { describeCondition, ruleOperators, ruleSources, valueOperators } from "../rules.ts";
import { ruleDataForModel } from "./rule-data.ts";
import { inputLimits, maxRuleMatches } from "../limits.ts";
import { containsPersonalIdentifier, contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts, scoring } from "./text-scoring.ts";

interface StoredRule extends Rule {
  searchText: string;
  embedModel: string | null;
  vector: Float32Array | null;
}

type RuleRecord = {
  title: string; appliesWhen: string | null; searchText: string; message: string; service: string | null;
  condition: RuleCondition | null; aiData: RuleSource[];
};

export interface RuleStore {
  list(): Rule[];
  active(): StoredRule[];
  add(entry: RuleRecord & { createdBy: string | null }, vector?: { model: string; values: number[] }): string;
  update(id: string, entry: RuleRecord, vector: { model: string; values: number[] } | undefined, by: string | null): Rule | undefined;
  setVector(id: string, model: string, values: number[]): void;
  deactivate(id: string, by: string | null): boolean;
}

export interface RuleModels {
  embedModel(): string;
  embedTexts(texts: string[]): Promise<number[][]>;
  summaryModel(): string;
  checkRule(
    rule: { title: string; appliesWhen: string | null; conditionText: string | null; message: string },
    maskedIssue: string,
    data: string,
  ): Promise<{ applies: RuleCheck["applies"]; reason: string; response: string }>;
}

const maxCheckRecords = 20;
const maxRecordLabelChars = 200;

const fieldPattern = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z][A-Za-z0-9_]*){0,3}$/;

/** A fixed message for the first invalid part of a rule, or null when the rule is valid. */
export function ruleProblem(rule: NewRule): string | null {
  const text = (value: unknown, limit: number, optional: boolean) =>
    (optional && (value === undefined || value === null || value === "")) ||
    (typeof value === "string" && value.trim() !== "" && value.length <= limit);
  if (!text(rule.title, inputLimits.ruleTitle, false)) return `Enter a title of up to ${inputLimits.ruleTitle} characters.`;
  if (!text(rule.message, inputLimits.ruleMessage, false)) return `Enter the message of up to ${inputLimits.ruleMessage.toLocaleString("en")} characters.`;
  if (!text(rule.appliesWhen, inputLimits.ruleAppliesWhen, true)) return `Describe when the rule applies in up to ${inputLimits.ruleAppliesWhen.toLocaleString("en")} characters.`;
  if (!text(rule.service, inputLimits.service, true)) return `Enter a service name of up to ${inputLimits.service} characters.`;
  if (rule.condition !== undefined && rule.condition !== null) {
    const problem = conditionProblem(rule.condition);
    if (problem) return problem;
  }
  if (rule.aiData !== undefined && (!Array.isArray(rule.aiData) || !rule.aiData.every((source) => Object.hasOwn(ruleSources, source)))) {
    return "Choose Parking permit and/or PoD card data for the AI check.";
  }
  if (!rule.appliesWhen?.trim() && !rule.condition && !rule.aiData?.length) {
    return "Describe when the rule applies, add a permit data condition, turn on the AI check, or a combination.";
  }
  return null;
}

/** The permit records sent with a check request, or null when they aren't well formed. */
export function readCheckRecords(value: unknown): DataRecord[] | null {
  if (!Array.isArray(value) || value.length > maxCheckRecords) return null;
  const valid = value.every((item) => item && typeof item === "object" && Object.hasOwn(ruleSources, item.source) &&
    typeof item.label === "string" && item.label.length <= maxRecordLabelChars && item.record && typeof item.record === "object");
  return valid ? value.map(({ source, label, record }) => ({ source, label, record })) : null;
}

function conditionProblem(condition: RuleCondition): string | null {
  if (typeof condition !== "object" || !Object.hasOwn(ruleSources, condition.source)) return "Choose Parking permit or PoD card for the condition.";
  if (typeof condition.field !== "string" || condition.field.length > inputLimits.ruleField || !fieldPattern.test(condition.field)) {
    return "Enter the condition's field name, such as expiryDate or vehicleDetails.plateSource.";
  }
  if (!Object.hasOwn(ruleOperators, condition.operator)) return "Choose how the condition compares the field.";
  const needsValue = valueOperators.includes(condition.operator);
  if (needsValue && (typeof condition.value !== "string" || !condition.value.trim() || condition.value.length > inputLimits.ruleValue)) {
    return `Enter the value to compare with (up to ${inputLimits.ruleValue} characters).`;
  }
  if (needsValue && containsPersonalIdentifier(condition.value!)) return "A condition value can't be an Emirates ID, plate, phone number or email.";
  return null;
}

/** Turns a stored username into the label shown in the interface. */
export type PersonLabel = (username: string) => string;

export function createRuleService(store: RuleStore, models: RuleModels, personLabel: PersonLabel = (name) => name) {
  const label = (username: string | null) => (username ? personLabel(username) : null);
  const labelled = <T extends Rule>(rule: T): T => ({
    ...rule, createdBy: label(rule.createdBy), updatedBy: label(rule.updatedBy), deactivatedBy: label(rule.deactivatedBy),
  });

  /** The rule as stored: free text masked, and the text used for matching. */
  function record(rule: NewRule): RuleRecord {
    const mask = (value: string | undefined) => (value?.trim() ? maskIdentifiers(value.trim()).masked : null);
    const title = mask(rule.title)!;
    const appliesWhen = mask(rule.appliesWhen);
    const condition = rule.condition
      ? { source: rule.condition.source, field: rule.condition.field, operator: rule.condition.operator,
          ...(valueOperators.includes(rule.condition.operator) ? { value: rule.condition.value!.trim() } : {}) }
      : null;
    return {
      title,
      appliesWhen,
      // Only rules with an "applies when" description are matched on text.
      searchText: appliesWhen ? prepareIssue(`${title}. ${appliesWhen}`).searchText : "",
      message: mask(rule.message)!,
      service: rule.service?.trim() || null,
      condition,
      aiData: [...new Set(rule.aiData ?? [])],
    };
  }

  async function embed(text: string) {
    if (!text) return undefined;
    try {
      const [values] = await models.embedTexts([text]);
      return { model: models.embedModel(), values };
    } catch {
      return undefined; // Embedded on the next match with Ollama available.
    }
  }

  async function add(rule: NewRule, by: string | null = null) {
    const entry = record(rule);
    return { id: store.add({ ...entry, createdBy: by }, await embed(entry.searchText)) };
  }

  async function edit(id: string, rule: NewRule, by: string | null = null) {
    const entry = record(rule);
    const updated = store.update(id, entry, await embed(entry.searchText), by);
    return updated && labelled(updated);
  }

  /** Text-matchable rules with vectors from the current model, embedding stale ones. Inputs are left unchanged. */
  async function withVectors(rules: StoredRule[]) {
    const model = models.embedModel();
    const stale = rules.filter((rule) => rule.embedModel !== model || !rule.vector);
    if (!stale.length) return rules;
    const vectors = await models.embedTexts(stale.map((rule) => rule.searchText));
    const refreshed = new Map(stale.map((rule, index) => {
      store.setVector(rule.id, model, vectors[index]);
      return [rule.id, { ...rule, embedModel: model, vector: Float32Array.from(vectors[index]) }];
    }));
    return rules.map((rule) => refreshed.get(rule.id) ?? rule);
  }

  /** Rules whose "applies when" text matches the issue, plus the condition-only rules for the browser to check. */
  async function match(issueText: string, service?: string | null): Promise<RuleMatches> {
    const active = store.active();
    const conditional = active.filter((rule) => !rule.searchText && (rule.condition || rule.aiData.length));
    const textRules = active.filter((rule) => rule.searchText);
    const prepared = prepareIssue(issueText);
    if (!textRules.length || !prepared.searchText) {
      return { threshold: scoring.hybridThreshold, textMatches: [], conditional: conditional.map(publicRule) };
    }
    let candidates = textRules;
    let queryVector: number[] | undefined;
    try {
      candidates = await withVectors(textRules);
      [queryVector] = await models.embedTexts([prepared.searchText]);
    } catch {
      queryVector = undefined; // Key terms only.
    }
    const threshold = queryVector ? scoring.hybridThreshold : scoring.keywordThreshold;
    const scores = scoreTexts(candidates.map((rule) => ({ searchText: rule.searchText, vector: queryVector ? rule.vector : null, service: rule.service })), {
      queryTerms: contentTerms(prepared.searchText), queryVector, service: service ?? prepared.mentionedService,
    });
    const textMatches = candidates
      .map((rule, index) => ({ rule: publicRule(rule), ...scores[index] }))
      .filter((matched) => matched.score >= threshold)
      .sort((a, b) => b.score - a.score || a.rule.id.localeCompare(b.rule.id))
      .slice(0, maxRuleMatches);
    return { threshold, textMatches, conditional: conditional.map(publicRule) };
  }

  function publicRule({ searchText: _, embedModel: __, vector: ___, ...rule }: StoredRule): Rule {
    return labelled(rule);
  }

  /**
   * The local AI's verdict on one active rule with an AI check, for this issue and the customer's records.
   * Only the rule's chosen sources are sent, minimized; the issue is masked. Nothing is stored.
   */
  async function check(issueText: string, ruleId: string, records: DataRecord[]): Promise<RuleCheck | undefined> {
    const rule = store.active().find((candidate) => candidate.id === ruleId);
    if (!rule?.aiData.length) return undefined;
    const data = ruleDataForModel(records, rule.aiData);
    if (!data) throw new Error("no-data");
    const verdict = await models.checkRule({
      title: rule.title, appliesWhen: rule.appliesWhen, message: rule.message,
      conditionText: rule.condition ? describeCondition(rule.condition) : null,
    }, prepareIssue(issueText).masked, data);
    const mask = (text: string) => maskIdentifiers(text).masked;
    return { ruleId, applies: verdict.applies, reason: mask(verdict.reason), response: mask(verdict.response), model: models.summaryModel() };
  }

  return {
    check,
    list: () => ({ rules: store.list().map(labelled) }),
    add,
    edit,
    match,
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
  };
}
