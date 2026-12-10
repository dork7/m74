// Rules: search text is masked, embedded locally, and matched to an issue's text with the same hybrid
// scoring as resolutions. Description-driven checks read relevant customer data, minimized (rule-data.ts).
import type { DataRecord, NewRule, Rule, RuleCheck, RuleMatches, RuleSource } from "../rules.ts";
import { ruleSources } from "../rules.ts";
import { ruleFields } from "../rule-fields.ts";
import { isRuleTopic, readSteps, type RuleStep, type RuleTopic } from "../rule-steps.ts";
import { quotedRepliesKept, readTranslation } from "./rule-translation.ts";
import { ruleDataForModel } from "./rule-data.ts";
import { inputLimits, maxRuleMatches } from "../limits.ts";
import { contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts, scoring } from "./text-scoring.ts";
import { intent, subject } from "../rule-topic.ts";

interface StoredRule extends Rule {
  searchText: string;
  embedModel: string | null;
  vector: Float32Array | null;
}

type RuleRecord = {
  title: string; appliesWhen: string | null; searchText: string; message: string; service: string | null;
  aiData: RuleSource[]; topic: RuleTopic | null; steps: RuleStep[] | null;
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
    rule: { title: string; appliesWhen: string | null; message: string },
    issueText: string,
    data: string,
  ): Promise<{ applies: RuleCheck["applies"]; reason: string; response: string }>;
  /** Translates masked rule text into steps; returns the model's raw JSON for rule-translation.ts to validate. */
  translateRule(maskedText: string, fields: string): Promise<unknown>;
}

const maxCheckRecords = 20;
const maxRecordLabelChars = 200;

/** Selects the supported data sources named by a new rule's description. */
export function inferRuleSources(description: string): RuleSource[] {
  const sources: RuleSource[] = [];
  if (/\b(?:permit|parking|isEditable|zhoApplicationId)\b/i.test(description)) sources.push("permit");
  if (/\b(?:PoD|People of Determination|card)\b/i.test(description)) sources.push("pod");
  return sources;
}

/** A fixed message for the first invalid part of a rule, or null when the rule is valid. */
export function ruleProblem(rule: NewRule): string | null {
  const text = (value: unknown, limit: number | undefined, optional: boolean) =>
    (optional && (value === undefined || value === null || value === "")) ||
    (typeof value === "string" && value.trim() !== "" && (limit === undefined || value.length <= limit));
  if (!text(rule.title, inputLimits.ruleTitle, false)) return `Enter a title of up to ${inputLimits.ruleTitle} characters.`;
  if (!text(rule.appliesWhen, undefined, true)) return "Enter a rule description.";
  if (rule.message !== undefined && !text(rule.message, inputLimits.ruleMessage, true)) return `Enter a message of up to ${inputLimits.ruleMessage.toLocaleString("en")} characters.`;
  if (!text(rule.service, inputLimits.service, true)) return `Enter a service name of up to ${inputLimits.service} characters.`;
  if (rule.aiData !== undefined && (!Array.isArray(rule.aiData) || !rule.aiData.every((source) => Object.hasOwn(ruleSources, source)))) {
    return "Choose Parking permit and/or PoD card data for the AI check.";
  }
  if (rule.steps !== undefined) return stepsProblem(rule);
  if (!rule.appliesWhen?.trim() && !(rule.message?.trim() && rule.aiData?.length)) return "Describe when the rule applies and what to say.";
  return null;
}

/** A fixed message for confirmed steps that can't be saved (ADR 0005), or null. */
function stepsProblem(rule: NewRule): string | null {
  if (!isRuleTopic(rule.topic)) return "Choose what this rule handles.";
  const steps = readSteps(rule.steps);
  if (!steps) return "Translate the rule again before saving.";
  if (!rule.appliesWhen?.trim()) return "Enter a rule description.";
  if (!quotedRepliesKept(steps, rule.appliesWhen)) return "A quoted reply was changed in translation. Translate the rule again.";
  return null;
}

/** The permit records sent with a check request, or null when they aren't well formed. */
export function readCheckRecords(value: unknown): DataRecord[] | null {
  if (!Array.isArray(value) || value.length > maxCheckRecords) return null;
  const valid = value.every((item) => item && typeof item === "object" && Object.hasOwn(ruleSources, item.source) &&
    typeof item.label === "string" && item.label.length <= maxRecordLabelChars && item.record && typeof item.record === "object");
  return valid ? value.map(({ source, label, record }) => ({ source, label, record, status: "found" as const })) : null;
}

/** Turns a stored username into the label shown in the interface. */
export type PersonLabel = (username: string) => string;

export function createRuleService(store: RuleStore, models: RuleModels, personLabel: PersonLabel = (name) => name) {
  const label = (username: string | null) => (username ? personLabel(username) : null);
  const labelled = <T extends Rule>(rule: T): T => ({
    ...rule, createdBy: label(rule.createdBy), updatedBy: label(rule.updatedBy), deactivatedBy: label(rule.deactivatedBy),
  });

  /** The rule as stored, and the text used for matching. */
  function record(rule: NewRule): RuleRecord {
    const clean = (value: string | undefined) => (value?.trim() ? value.trim() : null);
    const title = clean(rule.title)!;
    const appliesWhen = clean(rule.appliesWhen);
    const steps = rule.steps === undefined ? null : readSteps(rule.steps);
    if (steps) {
      // Confirmed rules are checked by code and picked by topic, never matched on text (ADR 0005).
      return { title, appliesWhen, searchText: "", message: "", service: rule.service?.trim() || null, aiData: [],
        topic: isRuleTopic(rule.topic) ? rule.topic : null, steps };
    }
    return {
      title,
      appliesWhen,
      // Only rules with an "applies when" description are matched on text.
      searchText: appliesWhen ? prepareIssue(`${title}. ${appliesWhen}`).searchText : "",
      message: clean(rule.message) ?? "",
      service: rule.service?.trim() || null,
      aiData: [...new Set(rule.aiData ?? (rule.message ? [] : inferRuleSources(rule.appliesWhen ?? "")))],
      topic: null,
      steps: null,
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

  /** Rules whose "applies when" text matches the issue, plus the AI-only rules for the browser to have checked. */
  async function match(issueText: string, service?: string | null): Promise<RuleMatches> {
    const active = store.active();
    const checked = active.filter((rule) => rule.steps).map(publicRule);
    const legacy = active.filter((rule) => !rule.steps);
    const aiOnly = legacy.filter((rule) => !rule.searchText && rule.aiData.length);
    const textRules = legacy.filter((rule) => rule.searchText);
    const prepared = prepareIssue(issueText);
    if (!textRules.length || !prepared.searchText) {
      return { threshold: scoring.hybridThreshold, textMatches: [], aiOnly: aiOnly.map(publicRule), checked };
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
    const issueIntent = intent(issueText);
    const issueSubject = subject(issueText);
    const scores = scoreTexts(candidates.map((rule) => ({ searchText: rule.searchText, vector: queryVector ? rule.vector : null, service: rule.service })), {
      queryTerms: contentTerms(prepared.searchText), queryVector, service: service ?? prepared.mentionedService,
    });
    const textMatches = candidates
      .map((rule, index) => {
        const ruleIntent = intent(rule.title) ?? intent(rule.appliesWhen ?? "");
        const ruleSubject = subject(rule.title);
        if (issueIntent && ruleIntent && issueIntent !== ruleIntent) return null;
        if (issueSubject && ruleSubject && issueSubject !== ruleSubject && issueIntent !== "apply") return null;
        const score = issueIntent && ruleIntent === issueIntent && issueSubject && ruleSubject === issueSubject
          ? Math.max(scores[index].score, threshold + 0.01) : scores[index].score;
        return { rule: publicRule(rule), ...scores[index], score };
      })
      .filter((matched) => matched !== null)
      .filter((matched) => matched.score >= threshold)
      .sort((a, b) => b.score - a.score || a.rule.id.localeCompare(b.rule.id))
      .slice(0, maxRuleMatches);
    return { threshold, textMatches, aiOnly: aiOnly.map(publicRule), checked };
  }

  function publicRule({ searchText: _, embedModel: __, vector: ___, ...rule }: StoredRule): Rule {
    return labelled(rule);
  }

  /**
   * The local AI's verdict on one active rule with an AI check, for this issue and the customer's records.
   * Only the rule's chosen sources are sent; attachment fields are removed. Nothing is stored.
   */
  async function check(issueText: string, ruleId: string, records: DataRecord[]): Promise<RuleCheck | undefined> {
    const rule = store.active().find((candidate) => candidate.id === ruleId);
    if (!rule || (!rule.aiData.length && rule.message)) return undefined;
    const data = ruleDataForModel(records, rule.aiData);
    if (!data && rule.aiData.length) throw new Error("no-data");
    const verdict = await models.checkRule({
      title: rule.title, appliesWhen: rule.appliesWhen, message: rule.message,
    }, issueText, data || "No customer data selected.");
    return { ruleId, applies: verdict.applies, reason: verdict.reason, response: verdict.response, model: models.summaryModel() };
  }

  /** Translates a rule's text into steps with the local model. Only masked rule text and field names are sent. */
  async function translate(title: string, appliesWhen: string) {
    const { masked } = maskIdentifiers(`${title}. ${appliesWhen}`);
    const fields = ruleFields.map((field) => `${field.key} (${field.type}): ${field.label}`).join("\n");
    const translation = readTranslation(await models.translateRule(masked, fields), masked);
    if (!translation) throw new Error("invalid-response");
    return { ...translation, model: models.summaryModel() };
  }

  return {
    check,
    translate,
    async test(issueText: string, draft: NewRule, records: DataRecord[]): Promise<RuleCheck & { records: number }> {
      const rule = record(draft);
      const data = ruleDataForModel(records, rule.aiData);
      if (!data && rule.aiData.length) throw new Error("no-data");
      const verdict = await models.checkRule({ title: rule.title, appliesWhen: rule.appliesWhen, message: "" },
        issueText, data || "No customer data selected.");
      return { ruleId: "draft", applies: verdict.applies, reason: verdict.reason,
        response: verdict.response, model: models.summaryModel(),
        records: records.filter((item) => rule.aiData.includes(item.source)).length };
    },
    list: () => ({ rules: store.list().map(labelled) }),
    add,
    edit,
    match,
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
  };
}
