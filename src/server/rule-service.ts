// Rules: stored masked, embedded locally, and matched to an issue's text with the same hybrid
// scoring as resolutions. A rule's opt-in AI check reads the customer's data, minimized (rule-data.ts).
import type { DataRecord, DateCheckStatus, NewRule, Rule, RuleCheck, RuleMatches, RuleSource, RuleTranslation } from "../rules.ts";
import { isDateConfirmed, ruleSources } from "../rules.ts";
import { ruleFields } from "../rule-fields.ts";
import { hasDateCondition, isRuleTopic, maxReplyChars, readSteps } from "../rule-steps.ts";
import { combineDateChecks, readDateJudgements, type DateCheck } from "./date-check.ts";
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
  aiData: RuleSource[]; topic: Rule["topic"]; steps: Rule["steps"]; dateCheck: DateCheckStatus | null;
};

export interface RuleStore {
  list(): Rule[];
  active(): StoredRule[];
  add(entry: RuleRecord & { createdBy: string | null }, vector?: { model: string; values: number[] }): string;
  update(id: string, entry: RuleRecord, vector: { model: string; values: number[] } | undefined, by: string | null): Rule | undefined;
  setVector(id: string, model: string, values: number[]): void;
  setDateCheck(rule: Pick<Rule, "id" | "title" | "appliesWhen">, dateCheck: DateCheckStatus): void;
  deactivate(id: string, by: string | null): boolean;
}

export interface RuleModels {
  embedModel(): string;
  embedTexts(texts: string[]): Promise<number[][]>;
  summaryModel(): string;
  translateRule(maskedText: string, fields: string): Promise<unknown>;
  listRuleConditions(maskedSentences: string[], fields: string): Promise<unknown>;
  judgeRuleDates(maskedSentences: string[]): Promise<unknown>;
  checkRule(
    rule: { title: string; appliesWhen: string | null; message: string },
    maskedIssue: string,
    data: string,
  ): Promise<{ applies: RuleCheck["applies"]; reason: string; response: string }>;
}

const maxCheckRecords = 20;
// Date checks kept from translation so Save reads the same answer the agent saw. Older ones are checked again.
const maxKeptDateChecks = 200;
// Rules saved before the date check, re-checked per list or search, and the wait after the local AI couldn't answer.
const maxRechecksAtOnce = 5;
const recheckRetryMs = 5 * 60_000;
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
const dateAnswerNeeded = "Answer whether this rule depends on a date or time before saving. Translate the rule again to see the question.";

/** A fixed message for the agent when a rule can't be saved, thrown by add and edit. */
export class RuleProblem extends Error {}

/** The title and description sentences with a date or time condition by code alone, masked. One of the date check's two signals. */
export function datedSentences(title: string, appliesWhen: string): string[] {
  return dateSentences(checkedSentences(title, appliesWhen));
}

/** The masked title and description sentences, once each, as the date check reads them. */
function checkedSentences(title: string, appliesWhen: string): string[] {
  return [...new Set([maskIdentifiers(title).masked, ...ruleSentences(maskIdentifiers(appliesWhen).masked)])];
}

/** The blocked sentences, and with them any "Otherwise" sentence, whose meaning depends on them. */
function withOtherwise(sentences: readonly string[], blocked: readonly string[]): string[] {
  return sentences.filter((sentence) => blocked.includes(sentence) || isOtherwiseText(sentence));
}

function steppedRuleProblem(rule: NewRule): string | null {
  if (!isRuleTopic(rule.topic)) return "Choose what this rule handles.";
  const steps = readSteps(rule.steps);
  if (!steps) return "Translate the rule again before saving.";
  const masked = maskedSteps(steps);
  if (!readSteps(masked)) return "Translate the rule again before saving.";
  if (!rule.appliesWhen?.trim()) return "Enter a rule description.";
  // The second gate: a step on a time field or with a date-like value is never saved, whatever the date check says.
  if (hasDateCondition(steps)) return datesBlocked;
  if (rule.dateAnswer !== undefined && rule.dateAnswer !== "yes" && rule.dateAnswer !== "no") return "Translate the rule again before saving.";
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

  const keptDateChecks = new Map<string, DateCheck>();
  let recheck: Promise<void> | null = null;
  let recheckAfter = 0;

  /**
   * Code's and the local AI's reading of every sentence of the rule. The model failing or answering out of shape is
   * not an error: every sentence is then asked about.
   */
  async function checkDates(title: string, appliesWhen: string): Promise<DateCheck> {
    const sentences = checkedSentences(title, appliesWhen);
    let judgements = null;
    try {
      judgements = readDateJudgements(await models.judgeRuleDates(sentences), sentences);
    } catch {
      judgements = null;
    }
    const dates = combineDateChecks(sentences, judgements);
    const key = JSON.stringify(sentences);
    keptDateChecks.delete(key);
    keptDateChecks.set(key, dates);
    if (keptDateChecks.size > maxKeptDateChecks) keptDateChecks.delete(keptDateChecks.keys().next().value!);
    return dates;
  }

  /** The date check the agent saw when translating, or a fresh one. */
  const savedDateCheck = (title: string, appliesWhen: string) =>
    keptDateChecks.get(JSON.stringify(checkedSentences(title, appliesWhen))) ?? checkDates(title, appliesWhen);

  /** How a rule with steps passed the date check, or a RuleProblem when it can't be saved. Null for a rule without steps. */
  async function dateCheckFor(rule: NewRule): Promise<DateCheckStatus | null> {
    if (rule.steps === undefined) return null;
    const dates = await savedDateCheck(rule.title, rule.appliesWhen ?? "");
    if (dates.blocked.length || (dates.asked.length && rule.dateAnswer === "yes")) throw new RuleProblem(datesBlocked);
    if (!dates.asked.length) return "not-dated";
    if (rule.dateAnswer === "no") return "answered-no";
    throw new RuleProblem(dateAnswerNeeded);
  }

  /**
   * Re-checks rules saved with steps before the date check, a few at a time. Until then they aren't used. One the
   * check doesn't clear is marked unconfirmed, for an agent to translate and answer again.
   */
  function recheckOlderRules(): Promise<void> {
    if (recheck) return recheck;
    if (Date.now() < recheckAfter) return Promise.resolve();
    const older = store.active().filter((rule) => rule.steps && rule.dateCheck === null).slice(0, maxRechecksAtOnce);
    if (!older.length) return Promise.resolve();
    recheck = (async () => {
      for (const rule of older) {
        if (hasDateCondition(rule.steps!)) {
          store.setDateCheck(rule, "unconfirmed");
          continue;
        }
        const dates = await checkDates(rule.title, rule.appliesWhen ?? "");
        if (!dates.modelReached) {
          recheckAfter = Date.now() + recheckRetryMs;
          return;
        }
        store.setDateCheck(rule, dates.blocked.length || dates.asked.length ? "unconfirmed" : "not-dated");
      }
    })().finally(() => {
      recheck = null;
    });
    return recheck;
  }

  /** Starts re-checking older rules without waiting: a list or search never waits for the local AI. */
  function startRecheck() {
    void recheckOlderRules().catch(() => undefined);
  }

  /** The rule as stored: free text masked, and the text used for matching. */
  function record(rule: NewRule, dateCheck: DateCheckStatus | null): RuleRecord {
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
      dateCheck: steps ? dateCheck : null,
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
    const entry = record(rule, await dateCheckFor(rule));
    return { id: store.add({ ...entry, createdBy: by }, await embed(entry.searchText)) };
  }

  async function edit(id: string, rule: NewRule, by: string | null = null) {
    const entry = record(rule, await dateCheckFor(rule));
    const updated = store.update(id, entry, await embed(entry.searchText), by);
    return updated && labelled(updated);
  }

  async function listConditions(maskedSentences: string[]) {
    // The date check has already run, so code doesn't read the condition words for dates again.
    const checked = readSentenceConditions(await models.listRuleConditions(maskedSentences, fieldCatalogue), maskedSentences, false);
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
  function withoutDates(translation: Omit<RuleTranslation, "model" | "dateQuestion">, sentences: readonly string[]): Omit<RuleTranslation, "model" | "dateQuestion"> {
    if (!hasDateCondition(translation.steps)) return translation;
    return { ...translation, steps: [], unsupported: translation.unsupported.length ? translation.unsupported : [...sentences] };
  }

  async function translate(title: string, appliesWhen: string): Promise<RuleTranslation> {
    // A date or time condition is blocked for now: a rule code and the local AI both find one in is listed without
    // translating it. A sentence they don't agree on is asked about; the steps are shown only after the answer.
    const dates = await checkDates(title, appliesWhen);
    if (dates.blocked.length) {
      const unsupported = withOtherwise(checkedSentences(title, appliesWhen), dates.blocked);
      return { topic: "any", steps: [], unsupported, dateQuestion: [], model: models.summaryModel() };
    }
    return { ...await translateSteps(title, appliesWhen), dateQuestion: dates.asked };
  }

  async function translateSteps(title: string, appliesWhen: string) {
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

  /** Rules with steps that may run: their date check is confirmed. */
  const usable = (rule: Rule) => Boolean(rule.steps) && isDateConfirmed(rule);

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
    startRecheck();
    const active = store.active();
    // A rule with steps whose date check isn't confirmed is never run, and isn't matched on text either.
    const checked = active.filter(usable).map(publicRule);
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
    list: () => {
      startRecheck();
      return { rules: store.list().map(labelled) };
    },
    recheckOlderRules,
    checkDates,
    add,
    edit,
    translate,
    match,
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
  };
}
