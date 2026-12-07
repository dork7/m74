import type {
  FindResult,
  NewResolvedIssue,
  ResolutionReference,
  ResolvedIssue,
  SearchMode,
} from "../resolution-finder.ts";
import { maxExplainReferences } from "../limits.ts";
import { contentTerms, maskIdentifiers, normalizeService, prepareIssue } from "./issue-text.ts";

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
    entry: { issue: string; searchText: string; resolution: string; service: string | null; sourceCase: string | null; createdBy?: string | null },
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
}

/**
 * Provisional thresholds, calibrated with bge-m3 on a handful of pairs: unrelated issues
 * score cosine ≈0.54, same service but a different problem ≈0.60, and the same problem
 * reworded (English or Arabic) ≈0.70+. Retune once a real sample set is available.
 */
export const scoring = {
  semanticFloor: 0.5,
  semanticSpan: 0.35,
  semanticWeight: 0.8,
  keywordWeight: 0.2,
  serviceBonus: 0.05,
  hybridThreshold: 0.45,
  keywordThreshold: 0.5,
  /** Two resolutions whose embeddings are at least this similar count as the same advice. */
  sameResolution: 0.9,
  maxReferences: 3,
} as const;

function cosine(a: ArrayLike<number>, b: ArrayLike<number>) {
  let dot = 0, normA = 0, normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  return normA && normB ? dot / Math.sqrt(normA * normB) : 0;
}

const clamp = (value: number) => Math.min(1, Math.max(0, value));
const round = (value: number) => Math.round(value * 1000) / 1000;
const sameText = (a: string, b: string) => a.replace(/\s+/g, " ").trim().toLowerCase() === b.replace(/\s+/g, " ").trim().toLowerCase();

type ScoredCandidate = ResolutionReference & { resolutionVector: Float32Array | null };

/** IDF weight of each term across the candidates: rare terms count more than common ones. */
function termWeights(candidateTerms: Set<string>[]) {
  const documentFrequency = new Map<string, number>();
  for (const terms of candidateTerms) {
    for (const term of terms) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  }
  const total = candidateTerms.length;
  return (term: string) => Math.log(1 + (total + 1) / ((documentFrequency.get(term) ?? 0) + 1));
}

/** Scores every candidate against the query (meaning, key terms, service), best first. */
function scoreCandidates(
  candidates: StoredIssue[],
  query: { queryTerms: Set<string>; queryVector: number[] | undefined; service: string | null | undefined },
): ScoredCandidate[] {
  const candidateTerms = candidates.map((entry) => contentTerms(entry.searchText));
  const weight = termWeights(candidateTerms);
  const queryTerms = [...query.queryTerms];
  const queryWeight = queryTerms.reduce((sum, term) => sum + weight(term), 0);

  const scored = candidates.map((entry, index): ScoredCandidate => {
    const shared = queryTerms.filter((term) => candidateTerms[index].has(term));
    const keyword = queryWeight ? shared.reduce((sum, term) => sum + weight(term), 0) / queryWeight : 0;
    const semantic = query.queryVector && entry.issueVector ? cosine(query.queryVector, entry.issueVector) : null;
    const serviceMatch = Boolean(query.service && entry.service &&
      normalizeService(query.service) === normalizeService(entry.service));
    const base = semantic === null
      ? keyword
      : scoring.semanticWeight * clamp((semantic - scoring.semanticFloor) / scoring.semanticSpan) + scoring.keywordWeight * keyword;
    return {
      id: entry.id,
      issue: entry.issue,
      resolution: entry.resolution,
      service: entry.service,
      sourceCase: entry.sourceCase,
      createdAt: entry.createdAt,
      updatedAt: entry.updatedAt,
      createdBy: entry.createdBy,
      updatedBy: entry.updatedBy,
      score: round(clamp(base + (serviceMatch ? scoring.serviceBonus : 0))),
      semantic: semantic === null ? null : round(semantic),
      keyword: round(keyword),
      sharedTerms: [...shared].sort((a, b) => weight(b) - weight(a)),
      serviceMatch,
      resolutionVector: entry.resolutionVector,
    };
  });
  return [...scored].sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/** SUGGESTED when the best match clears the threshold, CONFLICTING when the runner-up also does but disagrees. */
function classifyOutcome(scored: ScoredCandidate[], threshold: number, mode: SearchMode): FindResult["outcome"] {
  const [best, second] = scored;
  if (!best || best.score < threshold) return "NOT_FOUND";
  if (!second || second.score < threshold || sameText(best.resolution, second.resolution)) return "SUGGESTED";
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
    const prepared = prepareIssue(issueText, store.services());
    const chosenService = service?.trim() || prepared.mentionedService;
    const { mode, candidates, queryVector } = await embedForSearch(store.active(), prepared.searchText);
    const scored = scoreCandidates(candidates, {
      queryTerms: contentTerms(prepared.searchText),
      queryVector: mode === "HYBRID" ? queryVector : undefined,
      service: chosenService,
    }).map((candidate) => ({ ...candidate, createdBy: label(candidate.createdBy), updatedBy: label(candidate.updatedBy) }));
    const threshold = mode === "HYBRID" ? scoring.hybridThreshold : scoring.keywordThreshold;
    const outcome = prepared.searchText ? classifyOutcome(scored, threshold, mode) : "NOT_FOUND";
    const references = scored.slice(0, scoring.maxReferences).map(({ resolutionVector: _, ...reference }) => reference);
    return {
      outcome,
      mode,
      threshold,
      maskedIssue: prepared.masked,
      masked: prepared.counts,
      redactions: prepared.redactions,
      sourceCase: prepared.sourceCase,
      applicationIds: prepared.applicationIds,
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

  return {
    find,
    add,
    preview,
    explain,
    list: () => ({ issues: store.list().map(labelled), services: store.services() }),
    deactivate: (id: string, by: string | null = null) => store.deactivate(id, by),
    editResolution,
  };
}
