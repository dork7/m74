import { canBeSuggested } from "../resolution-finder.ts";
import type {
  FindResult,
  FitCheck,
  NewResolvedIssue,
  ResolutionReference,
  ResolvedIssue,
  SearchMode,
} from "../resolution-finder.ts";
import { maxExplainReferences } from "../limits.ts";
import { checkResolution } from "../resolution-style.ts";
import { addedFacts } from "./wording-facts.ts";
import { contentTerms, findEmirates, findSubjects, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { cosine, scoreTexts, scoring, type TextQuery } from "./text-scoring.ts";

interface StoredIssue extends ResolvedIssue {
  searchText: string;
  embedModel: string | null;
  issueVector: Float32Array | null;
  resolutionVector: Float32Array | null;
}

export interface ResolutionStore {
  list(): ResolvedIssue[];
  services(): string[];
  active(): StoredIssue[];
  get(ids: string[]): ResolvedIssue[];
  add(
    entry: { issue: string; searchText: string; resolution: string; service: string | null; sourceCase: string | null; incident: string | null; createdBy?: string | null },
    vectors?: { model: string; issue: number[]; resolution: number[] },
  ): string;
  setVectors(id: string, model: string, issueVector: number[], resolutionVector: number[]): void;
  deactivate(id: string, by?: string | null): boolean;
  editResolution(
    id: string,
    resolution: string,
    vector?: { model: string; resolution: number[] },
    by?: string | null,
  ): { id: string; resolution: string; updatedAt: string | null } | undefined;
}

export interface LocalModels {
  embedModel(): string;
  embedTexts(texts: string[]): Promise<number[][]>;
  summaryModel(): string;
  summarizeMatch(issue: string, references: ResolvedIssue[]): Promise<string>;
  suggestWording(maskedDraft: string): Promise<string>;
  checkResolutionFit(maskedIssue: string, reference: ResolvedIssue): Promise<{ fits: FitCheck["fits"]; reason: string }>;
}

export { scoring } from "./text-scoring.ts";

const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

type ScoredCandidate = ResolutionReference & { resolutionVector: Float32Array | null; hasProblemOverlap: boolean };

/**
 * Saved issues with their search text prepared as for a new issue, so older rows lose ticket framing too.
 * Issues with no problem left to compare (template only) are left out.
 */
function withProblemText(entries: StoredIssue[], services: readonly string[]): StoredIssue[] {
  return entries
    .map((entry) => ({ ...entry, searchText: prepareIssue(entry.issue, services).searchText }))
    .filter((entry) => entry.searchText);
}

/**
 * Candidates that can be suggested (shared problem term, not set aside) first, each group best first, so
 * `classifyOutcome` and the first reference only ever pick a case that fits.
 */
function rankForOutcome(scored: ScoredCandidate[]): ScoredCandidate[] {
  return [...scored.filter(canBeSuggested), ...scored.filter((entry) => !canBeSuggested(entry))];
}

/** Scores every candidate against the query (meaning, key terms, service), best first. */
function scoreCandidates(candidates: StoredIssue[], query: TextQuery): ScoredCandidate[] {
  const scores = scoreTexts(candidates.map((entry) => ({
    searchText: entry.searchText, vector: entry.issueVector, resolutionVector: entry.resolutionVector,
    resolutionText: entry.resolution, service: entry.service,
  })), query);
  const scored = candidates.map((entry, index): ScoredCandidate => ({
    id: entry.id,
    issue: entry.issue,
    resolution: entry.resolution,
    service: entry.service,
    sourceCase: entry.sourceCase,
    incident: entry.incident,
    createdAt: entry.createdAt,
    updatedAt: entry.updatedAt,
    createdBy: entry.createdBy,
    updatedBy: entry.updatedBy,
    ...scores[index],
    resolutionVector: entry.resolutionVector,
  }));
  return [...scored].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/**
 * Adds each candidate's emirates and subjects checks: a case about another emirate or subject is set aside
 * (`isSetAside`), listed but never suggested.
 */
function checkDetails(scored: ScoredCandidate[], pasted: { emirates: string[]; subjects: string[] }): ScoredCandidate[] {
  return scored.map((candidate) => {
    const savedText = `${candidate.issue}\n${candidate.resolution}`;
    return {
      ...candidate,
      emirates: { saved: findEmirates(savedText), pasted: pasted.emirates },
      subjects: { saved: findSubjects(savedText), pasted: pasted.subjects },
    };
  });
}

/**
 * SUGGESTED when the best match that can be suggested (shares a problem term, not set aside) clears the threshold;
 * CONFLICTING when the next such match also does, is within `conflictMargin` of the best, and disagrees. Other
 * candidates are skipped, however high they score.
 */
function classifyOutcome(scored: ScoredCandidate[], threshold: number, mode: SearchMode): FindResult["outcome"] {
  const [best, second] = scored.filter(canBeSuggested);
  if (!best || best.score < threshold) return "NOT_FOUND";
  if (!second || second.score < threshold || sameText(best.resolution, second.resolution)) return "SUGGESTED";
  if (best.score - second.score >= scoring.conflictMargin) return "SUGGESTED";
  const sameAdvice = mode === "HYBRID" && best.resolutionVector && second.resolutionVector &&
    cosine(best.resolutionVector, second.resolutionVector) >= scoring.sameResolution;
  return sameAdvice ? "SUGGESTED" : "CONFLICTING";
}

/** Turns a stored username into the label shown in the interface. */
export type PersonLabel = (username: string) => string;

export function createResolutionService(store: ResolutionStore, models: LocalModels, personLabel: PersonLabel = (name) => name) {
  const label = (username: string | null) => (username ? personLabel(username) : null);
  const labelled = <T extends ResolvedIssue>(entry: T): T => ({
    ...entry,
    createdBy: label(entry.createdBy),
    updatedBy: label(entry.updatedBy),
    deactivatedBy: label(entry.deactivatedBy),
  });

  /**
   * Returns the candidates with vectors from `model`, embedding (and storing) any stored without
   * vectors or with vectors from a different model. The input objects are left unchanged.
   */
  async function withCurrentVectors(candidates: StoredIssue[], model: string): Promise<StoredIssue[]> {
    const isStale = (entry: StoredIssue) => entry.embedModel !== model || !entry.issueVector || !entry.resolutionVector;
    const stale = candidates.filter(isStale);
    if (!stale.length) return candidates;
    const vectors = await models.embedTexts(stale.flatMap((entry) => [entry.searchText, entry.resolution]));
    const refreshed = new Map(stale.map((entry, index) => {
      const [issueVector, resolutionVector] = [vectors[index * 2], vectors[index * 2 + 1]];
      store.setVectors(entry.id, model, issueVector, resolutionVector);
      return [entry.id, {
        ...entry,
        embedModel: model,
        issueVector: Float32Array.from(issueVector),
        resolutionVector: Float32Array.from(resolutionVector),
      }];
    }));
    return candidates.map((entry) => refreshed.get(entry.id) ?? entry);
  }

  /** Embeds the search text for hybrid search, or falls back to key terms when Ollama is unavailable. */
  async function embedForSearch(candidates: StoredIssue[], searchText: string) {
    if (!candidates.length || !searchText) return { mode: "KEYWORD_ONLY" as SearchMode, candidates, queryVector: undefined };
    try {
      const model = models.embedModel();
      const current = await withCurrentVectors(candidates, model);
      const [queryVector] = await models.embedTexts([searchText]);
      return { mode: "HYBRID" as SearchMode, candidates: current, queryVector };
    } catch {
      return { mode: "KEYWORD_ONLY" as SearchMode, candidates, queryVector: undefined };
    }
  }

  async function find(issueText: string, service?: string): Promise<FindResult> {
    const services = store.services();
    const prepared = prepareIssue(issueText, services);
    const chosenService = service?.trim() || prepared.mentionedService;
    const { mode, candidates, queryVector } = await embedForSearch(withProblemText(store.active(), services), prepared.searchText);
    const scored = rankForOutcome(checkDetails(scoreCandidates(candidates, {
      queryTerms: contentTerms(prepared.searchText),
      queryVector: mode === "HYBRID" ? queryVector : undefined,
      service: chosenService,
    }), { emirates: findEmirates(issueText), subjects: findSubjects(issueText) }))
      .map((candidate) => ({ ...candidate, createdBy: label(candidate.createdBy), updatedBy: label(candidate.updatedBy) }));
    const threshold = mode === "HYBRID" ? scoring.hybridThreshold : scoring.keywordThreshold;
    const outcome = prepared.searchText ? classifyOutcome(scored, threshold, mode) : "NOT_FOUND";
    const references = scored.slice(0, scoring.maxReferences).map(({ resolutionVector: _, ...reference }) => reference);
    return {
      outcome,
      mode,
      threshold,
      conflictMargin: scoring.conflictMargin,
      maskedIssue: prepared.masked,
      masked: prepared.counts,
      redactions: prepared.redactions,
      sourceCase: prepared.sourceCase,
      incident: prepared.incident,
      applicationIds: prepared.applicationIds,
      plateLookups: prepared.plateQueries.length,
      service: chosenService ?? null,
      suggestion: outcome === "SUGGESTED" ? references[0] : null,
      references,
    };
  }

  /** The record as it would be saved: identifiers masked, service and case filled in. */
  function preview(entry: NewResolvedIssue) {
    const prepared = prepareIssue(entry.issue, store.services());
    return {
      issue: prepared.masked,
      searchText: prepared.searchText,
      resolution: maskIdentifiers(entry.resolution.trim()).masked,
      service: entry.service?.trim() || prepared.mentionedService,
      sourceCase: entry.sourceCase?.trim().toUpperCase() || prepared.sourceCase,
      incident: entry.incident?.trim().toUpperCase() || prepared.incident,
    };
  }

  async function add(entry: NewResolvedIssue, by: string | null = null) {
    const record = { ...preview(entry), createdBy: by };
    const { resolution } = record;
    let vectors: { model: string; issue: number[]; resolution: number[] } | undefined;
    try {
      const model = models.embedModel();
      const [issueVector, resolutionVector] = await models.embedTexts([record.searchText || record.issue, resolution]);
      vectors = { model, issue: issueVector, resolution: resolutionVector };
    } catch {
      // Saved without vectors; the next lookup with Ollama available embeds it.
    }
    return { id: store.add(record, vectors), embedded: Boolean(vectors) };
  }

  /** Lets a support agent correct a stored resolution. The previous text is kept in the edit history. */
  async function editResolution(id: string, text: string, by: string | null = null) {
    const resolution = maskIdentifiers(text.trim()).masked;
    let vector: { model: string; resolution: number[] } | undefined;
    try {
      const model = models.embedModel();
      const active = store.active().find((entry) => entry.id === id);
      // Only store the new vector when the row's issue vector is from the same model.
      if (active?.embedModel === model) [vector] = (await models.embedTexts([resolution])).map((v) => ({ model, resolution: v }));
    } catch {
      // Cleared below; the next lookup with Ollama available re-embeds it.
    }
    const edited = store.editResolution(id, resolution, vector, by);
    return edited && { ...edited, updatedBy: edited.updatedAt ? label(by) : null };
  }

  async function explain(issueText: string, referenceIds: string[]) {
    const references = store.get(referenceIds.slice(0, maxExplainReferences));
    if (!references.length) throw new Error("no-references");
    const summary = await models.summarizeMatch(prepareIssue(issueText).masked, references);
    return { summary: maskIdentifiers(summary).masked, model: models.summaryModel() };
  }

  /**
   * Whether one saved resolution answers the issue, by the local model. Only the masked issue and the stored
   * (masked) case reach it, and the reason is masked again before it is returned.
   */
  async function checkFit(issueText: string, id: string): Promise<FitCheck> {
    const [reference] = store.get([id]);
    if (!reference) throw new Error("no-references");
    const { fits, reason } = await models.checkResolutionFit(prepareIssue(issueText).masked, reference);
    return { id, fits, reason: maskIdentifiers(reason).masked, model: models.summaryModel() };
  }

  /**
   * Suggested wording for a resolution draft: only the masked draft reaches the model, and a suggestion
   * that adds facts the draft doesn't have is refused. Nothing is stored; the agent decides whether to use it.
   */
  async function suggestWording(draft: string) {
    const masked = maskIdentifiers(draft.trim()).masked;
    const suggestion = maskIdentifiers(await models.suggestWording(masked)).masked;
    if (addedFacts(masked, suggestion).length) throw new Error("added-details");
    return { suggestion, model: models.summaryModel(), warnings: checkResolution(suggestion) };
  }

  return {
    find,
    suggestWording,
    add,
    preview,
    explain,
    checkFit,
    list: () => ({ issues: store.list().map(labelled), services: store.services() }),
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
    editResolution,
  };
}
