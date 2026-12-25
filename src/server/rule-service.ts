// Rules: stored masked, embedded locally, and matched to an issue's text with the same hybrid
// scoring as resolutions. A rule's opt-in AI check reads the customer's data, minimized (rule-data.ts).
import type { DataRecord, NewRule, Rule, RuleCheck, RuleMatches, RuleSource, RuleTranslation } from "../rules.ts";
import { ruleSources } from "../rules.ts";
import { ruleFields } from "../rule-fields.ts";
import { hasDateCondition, isRuleTopic, maxReplyChars, readSteps } from "../rule-steps.ts";
import { dateSentences } from "./date-sentences.ts";
import { conditionNotes, isOtherwiseText, mismatchedSentences, readSentenceConditions, ruleSentences, untestableSentences } from "./rule-conditions.ts";
import { ruleDataForModel } from "./rule-data.ts";
import { hasUnclearQuotes, hiddenQuoteNote, hideLongQuotes, quotedPassages } from "./rule-quotes.ts";
import { labelReplySources, lostQuoteSentences, maskedSteps, quotedRepliesKept, readHiddenTranslation, withUncheckable } from "./rule-translation.ts";
import { inputLimits, maxRuleMatches } from "../limits.ts";
import { contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts, scoring } from "./text-scoring.ts";

interface StoredRule extends Rule {
  searchText: string;
  embedModel: string | null;
  vector: Float32Array | null;
}

type RuleRecord = {
  title: string; appliesWhen: string | null; searchText: string; message: string; service: string | null;
  aiData: RuleSource[]; topic: Rule["topic"]; steps: Rule["steps"];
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
  translateRule(maskedText: string, fields: string): Promise<unknown>;
  listRuleConditions(maskedSentences: string[], fields: string): Promise<unknown>;
  checkRule(
    rule: { title: string; appliesWhen: string | null; message: string },
    maskedIssue: string,
    data: string,
  ): Promise<{ applies: RuleCheck["applies"]; reason: string; response: string }>;
}

const maxCheckRecords = 20;
const maxRecordLabelChars = 200;
const fieldCatalogue = ruleFields.map(({ key, type, label }) => `${key} (${type}): ${label}`).join("\n");

/** A fixed message when the description's quotes can't be used as replies, or null. Lengths are as stored, after masking. */
export function quoteProblem(appliesWhen: string): string | null {
  const masked = maskIdentifiers(appliesWhen).masked;
  if (hasUnclearQuotes(masked)) {
    return "The quotation marks in the rule don't pair up, so it's unclear where a reply ends. Put each reply in its own “ ” marks, then translate again.";
  }
  const longest = Math.max(0, ...quotedPassages(masked).map((passage) => passage.length));
  return longest > maxReplyChars
    ? `A quoted reply is too long: ${longest.toLocaleString("en")} characters. Shorten it to ${maxReplyChars.toLocaleString("en")} or fewer, then translate again.`
    : null;
}

const datesBlocked = "Rules with a date or time condition can't be saved for now. Remove the date from the rule, then translate again.";

/** The title and description sentences with a date or time condition, masked. These are blocked for now. */
export function datedSentences(title: string, appliesWhen: string): string[] {
  return dateSentences([maskIdentifiers(title).masked, ...ruleSentences(maskIdentifiers(appliesWhen).masked)]);
}

/** The dated sentences, and with them any "Otherwise" sentence, whose meaning depends on them. Empty when none is dated. */
function blockedForDates(title: string, appliesWhen: string): string[] {
  const sentences = [maskIdentifiers(title).masked, ...ruleSentences(maskIdentifiers(appliesWhen).masked)];
  const dated = dateSentences(sentences);
  return dated.length ? [...new Set(sentences.filter((sentence) => dated.includes(sentence) || isOtherwiseText(sentence)))] : [];
}

function steppedRuleProblem(rule: NewRule): string | null {
  if (!isRuleTopic(rule.topic)) return "Choose what this rule handles.";
  const steps = readSteps(rule.steps);
  if (!steps) return "Translate the rule again before saving.";
  const masked = maskedSteps(steps);
  if (!readSteps(masked)) return "Translate the rule again before saving.";
  if (!rule.appliesWhen?.trim()) return "Enter a rule description.";
  if (hasDateCondition(steps) || datedSentences(rule.title, rule.appliesWhen).length) return datesBlocked;
  const badQuote = quoteProblem(rule.appliesWhen);
  if (badQuote) return badQuote;
  if (!quotedRepliesKept(masked, rule.appliesWhen)) return "A quoted reply was changed in translation. Translate the rule again.";
  return null;
}

type RuleIntent = "modify" | "renew" | "apply";

/** The action a customer asks for, or the action a saved rule handles. */
function intent(text: string): RuleIntent | null {
  const patterns: [RuleIntent, RegExp][] = [
    ["modify", /\b(?:modify|modification|edit|replace|replacement|change|update)\b/i],
    ["renew", /\b(?:renew|renewal|renewing)\b/i],
    ["apply", /\b(?:apply|applies|applying|application|submit)\b/i],
  ];
  return patterns.map(([kind, pattern]) => ({ kind, index: text.search(pattern) }))
    .filter(({ index }) => index >= 0)
    .sort((a, b) => a.index - b.index)[0]?.kind ?? null;
}

function subject(text: string): "permit" | "pod" | null {
  const permit = /\b(?:parking|permit)\b/i.test(text);
  const pod = /\b(?:PoD|People of Determination|card)\b/i.test(text);
  return permit === pod ? null : permit ? "permit" : "pod";
}

/** A fixed message for the first invalid part of a rule, or null when the rule is valid. */
export function ruleProblem(rule: NewRule): string | null {
  const text = (value: unknown, limit: number, optional: boolean) =>
    (optional && (value === undefined || value === null || value === "")) ||
    (typeof value === "string" && value.trim() !== "" && value.length <= limit);
  if (!text(rule.title, inputLimits.ruleTitle, false)) return `Enter a title of up to ${inputLimits.ruleTitle} characters.`;
  if (!text(rule.message, inputLimits.ruleMessage, rule.steps !== undefined)) return `Enter the message of up to ${inputLimits.ruleMessage.toLocaleString("en")} characters.`;
  if (!text(rule.appliesWhen, inputLimits.ruleAppliesWhen, true)) return `Describe when the rule applies in up to ${inputLimits.ruleAppliesWhen.toLocaleString("en")} characters.`;
  if (!text(rule.service, inputLimits.service, true)) return `Enter a service name of up to ${inputLimits.service} characters.`;
  if (rule.aiData !== undefined && (!Array.isArray(rule.aiData) || !rule.aiData.every((source) => Object.hasOwn(ruleSources, source)))) {
    return "Choose Parking permit and/or PoD card data for the AI check.";
  }
  if (rule.steps !== undefined || rule.topic !== undefined) return steppedRuleProblem(rule);
  if (!rule.appliesWhen?.trim() && !rule.aiData?.length) {
    return "Describe when the rule applies, turn on the AI check, or both.";
  }
  return null;
}

/** The permit records sent with a check request, or null when they aren't well formed. */
export function readCheckRecords(value: unknown): DataRecord[] | null {
  if (!Array.isArray(value) || value.length > maxCheckRecords) return null;
  const valid = value.every((item) => item && typeof item === "object" && Object.hasOwn(ruleSources, item.source) &&
    typeof item.label === "string" && item.label.length <= maxRecordLabelChars && item.record && typeof item.record === "object" &&
    (item.status === undefined || item.status === "found" || item.status === "not-found" || item.status === "failed"));
  return valid ? value.map(({ source, label, record, status }) => ({ source, label, record, status: status ?? "found" })) : null;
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
    const steps = readSteps(rule.steps);
    return {
      title,
      appliesWhen,
      // Only rules with an "applies when" description are matched on text.
      searchText: appliesWhen && !steps ? prepareIssue(`${title}. ${appliesWhen}`).searchText : "",
      message: mask(rule.message) ?? "",
      service: rule.service?.trim() || null,
      aiData: steps ? [] : [...new Set(rule.aiData ?? [])],
      topic: steps ? rule.topic ?? null : null,
      steps: steps ? maskedSteps(steps) : null,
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

  async function listConditions(maskedSentences: string[]) {
    const checked = readSentenceConditions(await models.listRuleConditions(maskedSentences, fieldCatalogue), maskedSentences);
    if (!checked) throw new Error("invalid-response");
    return checked;
  }

  /** The description's sentences with their conditions. When none has a condition, the title says when the rule applies. */
  async function ruleConditions(title: string, appliesWhen: string) {
    const sentences = await listConditions(ruleSentences(maskIdentifiers(appliesWhen).masked));
    if (sentences.some(({ conditions }) => conditions.length)) return sentences;
    return [...await listConditions([maskIdentifiers(title).masked]), ...sentences];
  }

  /**
   * Whatever the model returns, a step that compares a date is never offered: its rule's sentences are listed instead.
   * The model is told dates can't be checked, so this only catches one it made up.
   */
  function withoutDates(translation: Omit<RuleTranslation, "model">, sentences: readonly string[]): Omit<RuleTranslation, "model"> {
    if (!hasDateCondition(translation.steps)) return translation;
    return { ...translation, steps: [], unsupported: translation.unsupported.length ? translation.unsupported : [...sentences] };
  }

  async function translate(title: string, appliesWhen: string) {
    // A date or time condition is blocked for now, so a rule with one is listed without asking the model.
    const dated = blockedForDates(title, appliesWhen);
    if (dated.length) return { topic: "any" as const, steps: [], unsupported: dated, model: models.summaryModel() };
    const hidden = hideLongQuotes(maskIdentifiers(appliesWhen).masked);
    const ruleText = `${maskIdentifiers(title).masked}. ${hidden.text}`;
    const maskedText = hidden.isHidden ? `${ruleText}\n\n${hiddenQuoteNote}` : ruleText;
    const sentences = await ruleConditions(title, appliesWhen);
    const translateText = async (text: string) => readHiddenTranslation(await models.translateRule(text, fieldCatalogue), hidden);
    const untestable = untestableSentences(sentences);
    let draft = await translateText(maskedText);
    // Steps made from an untestable sentence never match, so only a checkable rule is translated again.
    if (!untestable.length && (!draft || mismatchedSentences(sentences, draft.steps).length)) {
      draft = await translateText(`${maskedText}\n\n${conditionNotes(sentences)}`);
    }
    const uncheckable = untestable.length || !draft ? untestable : mismatchedSentences(sentences, draft.steps);
    const checked = withUncheckable(draft, uncheckable, title, sentences.map(({ text }) => text));
    if (!checked) throw new Error("invalid-response");
    const translation = withoutDates(checked, sentences.map(({ text }) => text));
    const steps = labelReplySources(translation.steps, appliesWhen);
    // A quoted reply is kept word for word or the rule is listed: a drafted reply never replaces a quote.
    if (steps.length && !quotedRepliesKept(steps, appliesWhen)) {
      const lost = lostQuoteSentences(steps, appliesWhen, ruleSentences(maskIdentifiers(appliesWhen).masked));
      return { ...translation, steps: [], unsupported: [...new Set([...translation.unsupported, ...lost])], model: models.summaryModel() };
    }
    return { ...translation, steps, model: models.summaryModel() };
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
    const aiOnly = active.filter((rule) => !rule.steps && !rule.searchText && rule.aiData.length).map(publicRule);
    const textRules = active.filter((rule) => !rule.steps && rule.searchText);
    const prepared = prepareIssue(issueText);
    if (!textRules.length || !prepared.searchText) {
      return { threshold: scoring.ruleThreshold, textMatches: [], aiOnly, checked };
    }
    let candidates = textRules;
    let queryVector: number[] | undefined;
    try {
      candidates = await withVectors(textRules);
      [queryVector] = await models.embedTexts([prepared.searchText]);
    } catch {
      queryVector = undefined; // Key terms only.
    }
    const threshold = queryVector ? scoring.ruleThreshold : scoring.keywordThreshold;
    const scores = scoreTexts(candidates.map((rule) => ({ searchText: rule.searchText, vector: queryVector ? rule.vector : null, service: rule.service })), {
      queryTerms: contentTerms(prepared.searchText), queryVector, service: service ?? prepared.mentionedService,
    });
    const issueIntent = intent(issueText);
    const issueSubject = subject(issueText);
    // Read from the search text, so the ticket's framing ("while applying for …") can't make it the same request.
    const problemIntent = intent(prepared.searchText);
    const problemSubject = subject(prepared.searchText);
    const textMatches = candidates
      .map((rule, index) => {
        const ruleIntent = intent(rule.title) ?? intent(rule.appliesWhen ?? "");
        const ruleSubject = subject(rule.title);
        if (issueIntent && ruleIntent && issueIntent !== ruleIntent) return null;
        if (issueSubject && ruleSubject && issueSubject !== ruleSubject && issueIntent !== "apply") return null;
        const boosted = issueIntent && ruleIntent === issueIntent && issueSubject && ruleSubject === issueSubject;
        // The rule's title names the same action on the same subject as the problem: the rule is about this request.
        const sameRequest = Boolean(problemIntent && ruleIntent === problemIntent && problemSubject && ruleSubject === problemSubject);
        const score = boosted ? Math.max(scores[index].score, threshold + 0.01) : scores[index].score;
        return { rule: publicRule(rule), ...scores[index], score, sameRequest };
      })
      .filter((matched) => matched !== null)
      // Without a shared problem term (or the same request) a rule matches on ticket wording alone, however high it scores.
      .filter((matched) => matched.score >= threshold && (matched.hasProblemOverlap || matched.sameRequest))
      .map(({ sameRequest: _, ...matched }) => matched)
      .sort((a, b) => b.score - a.score || a.rule.id.localeCompare(b.rule.id))
      .slice(0, maxRuleMatches);
    return { threshold, textMatches, aiOnly, checked };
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
    if (!rule?.aiData.length || rule.steps) return undefined;
    const data = ruleDataForModel(records, rule.aiData);
    if (!data) throw new Error("no-data");
    const verdict = await models.checkRule({
      title: rule.title, appliesWhen: rule.appliesWhen, message: rule.message,
    }, prepareIssue(issueText).masked, data);
    const mask = (text: string) => maskIdentifiers(text).masked;
    return { ruleId, applies: verdict.applies, reason: mask(verdict.reason), response: mask(verdict.response), model: models.summaryModel() };
  }

  return {
    check,
    list: () => ({ rules: store.list().map(labelled) }),
    add,
    edit,
    translate,
    match,
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
  };
}
