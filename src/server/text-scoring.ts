// Hybrid scoring shared by resolutions and rules: meaning (local embeddings) plus IDF-weighted key terms,
// with a small bonus when the service matches.
import { contentTerms, expandForSearch, genericTerms, normalizeService, stripBoilerplate } from "./issue-text.ts";

/**
 * The older 0.45 threshold accepted same-template, different-problem tickets at cosine
 * 0.73–0.77. Template stripping and the problem-term gate remove that false evidence;
 * 0.55 requires a stronger meaning match while retaining reworded problem matches.
 * Rules keep their own, lower threshold: a rule describes a situation in general terms, so a
 * relevant rule scores lower against a specific ticket than a duplicate resolution does.
 */
export const scoring = {
  semanticFloor: 0.5,
  semanticSpan: 0.35,
  semanticWeight: 0.8,
  keywordWeight: 0.2,
  serviceBonus: 0.05,
  hybridThreshold: 0.55,
  /** Hybrid threshold for rule descriptions, kept at the earlier 0.45. */
  ruleThreshold: 0.45,
  /**
   * Similarity to a saved resolution's text counts, less this discount, when it beats similarity to the
   * saved issue: customers describe the same problem differently, and resolutions are more generic.
   * Calibrated on real pairs: the right resolution ≈0.77, the closest wrong one ≈0.66.
   */
  resolutionDiscount: 0.05,
  /**
   * A search with this few key terms ("address issue") carries little meaning for the embedding model,
   * so key terms and meaning count equally. Longer searches use semanticWeight / keywordWeight.
   */
  shortQuery: { maxTerms: 3, semanticWeight: 0.5, keywordWeight: 0.5, ignoreUnknownUpTo: 2 },
  keywordThreshold: 0.5,
  /**
   * Two matches over the threshold conflict only when the runner-up is within this margin of the best. Further
   * behind, the best is suggested on its own (an exact match at 1.00 doesn't conflict with a related case at 0.46).
   * Calibrated pairs put the right resolution ≈0.25 ahead of the closest wrong one, so 0.15 leaves room for noise.
   */
  conflictMargin: 0.15,
  /** Two resolutions whose embeddings are at least this similar count as the same advice. */
  sameResolution: 0.9,
  maxReferences: 3,
} as const;

/** Bump when search text normalization changes so saved vectors are refreshed. */
const searchTermsVersion = "terms4";

/**
 * The embedding models as the finder and rules use them: texts are expanded with `expandForSearch`
 * before embedding, and vectors are labelled with the expansion version so older ones count as stale.
 */
export function withSearchTerms<Models extends { embedModel(): string; embedTexts(texts: string[]): Promise<number[][]> }>(models: Models): Models {
  return {
    ...models,
    embedModel: () => `${models.embedModel()}+${searchTermsVersion}`,
    embedTexts: (texts: string[]) => models.embedTexts(texts.map((value) => expandForSearch(stripBoilerplate(value)))),
  };
}

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>) {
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

/** IDF weight of each term across the candidates: rare terms count more than common ones. */
function termWeights(candidateTerms: Set<string>[]) {
  const documentFrequency = new Map<string, number>();
  for (const terms of candidateTerms) {
    for (const term of terms) documentFrequency.set(term, (documentFrequency.get(term) ?? 0) + 1);
  }
  const total = candidateTerms.length;
  return (term: string) => Math.log(1 + (total + 1) / ((documentFrequency.get(term) ?? 0) + 1));
}

export interface TextCandidate {
  searchText: string;
  vector: ArrayLike<number> | null;
  /** A saved resolution's vector, compared too (discounted); omitted for rules. */
  resolutionVector?: ArrayLike<number> | null;
  /** A saved resolution's text, whose key terms count alongside the issue's. */
  resolutionText?: string;
  service: string | null;
}

export interface TextQuery {
  queryTerms: Set<string>;
  queryVector: number[] | undefined;
  service: string | null | undefined;
}

export interface TextScore {
  score: number;
  /** The meaning similarity used in the score (resolution similarity already discounted). */
  semantic: number | null;
  /** Which text the meaning similarity came from. */
  semanticVia: "issue" | "resolution" | null;
  keyword: number;
  sharedTerms: string[];
  serviceMatch: boolean;
  /** A shared, discriminating problem term: not service, ticket or common interface wording. */
  hasProblemOverlap: boolean;
}

/**
 * Service, template and ticket words. They still count in the key-term score but never prove two issues share
 * a problem. Separate from `genericTerms`, which only decides how a short search is scored.
 */
const framingTerms = new Set(`tamm platform park parking permit pod people determination application service
  user customer report technical issue attempt prevent display problem unable approval approv
  issu request case ticket team number however`.split(/\s+/));

/**
 * Words that describe almost any interface fault ("the page shows an error"). They still count in the
 * key-term score but are too weak to prove two issues share a problem.
 */
const weakTerms = new Set(`page screen error message display show shown appear load open work system blank
  try still persist time day step`.split(/\s+/));

/**
 * Which query terms count as key terms, and how much key terms weigh against meaning. A short search
 * (1–3 specific terms) is scored on its specific terms only, equally with meaning; with 1–2 of them,
 * terms no candidate contains are ignored, since they carry no evidence either way. A search made only
 * of generic terms, or a longer one, uses every term and the usual weights.
 */
function keywordPlan(allTerms: string[], candidateTerms: Set<string>[]) {
  const specific = allTerms.filter((term) => !genericTerms.has(term));
  const short = scoring.shortQuery;
  if (!specific.length || specific.length > short.maxTerms) return { terms: allTerms, weights: scoring };
  const terms = specific.length <= short.ignoreUnknownUpTo
    ? specific.filter((term) => candidateTerms.some((candidate) => candidate.has(term)))
    : specific;
  return terms.length ? { terms, weights: short } : { terms: allTerms, weights: scoring };
}

/** Scores each candidate against the query, in candidate order. */
export function scoreTexts(candidates: readonly TextCandidate[], query: TextQuery): TextScore[] {
  // The problem as written in each candidate: the only text that can prove a shared problem.
  const problemTerms = candidates.map((entry) => contentTerms(stripBoilerplate(entry.searchText)));
  // Ranking also counts a saved resolution's key terms.
  const candidateTerms = candidates.map((entry, index) =>
    entry.resolutionText ? new Set([...problemTerms[index], ...contentTerms(entry.resolutionText)]) : problemTerms[index]);
  const weight = termWeights(candidateTerms);
  const problemWeight = termWeights(problemTerms);
  const { terms: queryTerms, weights } = keywordPlan([...query.queryTerms], candidateTerms);
  const queryWeight = queryTerms.reduce((sum, term) => sum + weight(term), 0);
  return candidates.map((entry, index) => {
    const shared = queryTerms.filter((term) => candidateTerms[index].has(term));
    const serviceTerms = contentTerms(entry.service ?? "");
    const hasProblemOverlap = [...query.queryTerms].some((term) => problemTerms[index].has(term) &&
      !framingTerms.has(term) && !weakTerms.has(term) && !serviceTerms.has(term) &&
      // With enough candidates, a term shared by every entry provides no evidence.
      (problemTerms.length < 3 || problemWeight(term) > Math.log(2) + 1e-6));
    const keyword = queryWeight ? shared.reduce((sum, term) => sum + weight(term), 0) / queryWeight : 0;
    const issueSemantic = query.queryVector && entry.vector ? cosine(query.queryVector, entry.vector) : null;
    const resolutionSemantic = query.queryVector && entry.resolutionVector
      ? cosine(query.queryVector, entry.resolutionVector) - scoring.resolutionDiscount : null;
    const viaResolution = resolutionSemantic !== null && (issueSemantic === null || resolutionSemantic > issueSemantic);
    const semantic = viaResolution ? resolutionSemantic : issueSemantic;
    const serviceMatch = Boolean(query.service && entry.service &&
      normalizeService(query.service) === normalizeService(entry.service));
    const base = semantic === null
      ? keyword
      : weights.semanticWeight * clamp((semantic - scoring.semanticFloor) / scoring.semanticSpan) + weights.keywordWeight * keyword;
    return {
      score: round(clamp(base + (serviceMatch ? scoring.serviceBonus : 0))),
      semantic: semantic === null ? null : round(semantic),
      semanticVia: semantic === null ? null : viaResolution ? "resolution" : "issue",
      keyword: round(keyword),
      sharedTerms: [...shared].sort((a, b) => weight(b) - weight(a)),
      serviceMatch,
      hasProblemOverlap,
    };
  });
}
