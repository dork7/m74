import type { RuleMatches } from "./rules";
import type { WordingApi } from "./wording-assist";
export interface ResolvedIssue {
  id: string;
  issue: string;
  resolution: string;
  service: string | null;
  sourceCase: string | null;
  /** Incident number such as INC33234, or null. */
  incident: string | null;
  createdAt: string;
  /** When a support agent last edited the resolution, or null if never edited. */
  updatedAt: string | null;
  active: boolean;
  /** Who saved, last edited, and deactivated the entry, as "Display Name (username)". Null before sign-in existed. */
  createdBy: string | null;
  updatedBy: string | null;
  deactivatedBy: string | null;
  deactivatedAt: string | null;
}

export interface MaskedCounts {
  emiratesIds: number;
  plates: number;
  phones: number;
  emails: number;
}

/** One value masked out of a pasted issue, as it was written, and the token that replaced it. */
export interface Redaction {
  kind: keyof MaskedCounts;
  value: string;
  token: string;
  /** How many times this exact value appeared. */
  count: number;
}

export interface ResolutionReference {
  id: string;
  issue: string;
  resolution: string;
  service: string | null;
  sourceCase: string | null;
  /** Incident number such as INC33234, or null. */
  incident: string | null;
  createdAt: string;
  updatedAt: string | null;
  createdBy: string | null;
  updatedBy: string | null;
  /** Combined match score, 0–1. */
  score: number;
  /** Raw embedding cosine similarity, or null in keyword-only mode. */
  semantic: number | null;
  /** Whether the meaning similarity came from the saved issue or its resolution text. */
  semanticVia?: "issue" | "resolution" | null;
  /** Share of the pasted issue's weighted key terms found in this issue, 0–1. */
  keyword: number;
  sharedTerms: string[];
  serviceMatch: boolean;
  /** Whether a problem-specific term is shared; without one the issue is never suggested, whatever its score. */
  hasProblemOverlap?: boolean;
  /** Emirates named in the saved case (issue and resolution) and in the pasted issue; see `detailFit`. */
  emirates?: DetailCheck;
  /** What the saved case and the pasted issue are about (vehicle details, contact details…); see `detailFit`. */
  subjects?: DetailCheck;
}

/** One kind of detail (emirates, subjects) as named in the saved case and in the pasted issue. */
export interface DetailCheck {
  saved: string[];
  pasted: string[];
}

/**
 * How a saved case's details fit the pasted issue. "conflict": the pasted issue names only other ones, so the
 * case can't be the suggestion. "unconfirmed": the pasted issue names none, so the agent should check.
 * "match": they share one. "none": the saved case names none.
 */
export function detailFit(check: DetailCheck | undefined): "none" | "match" | "unconfirmed" | "conflict" {
  if (!check?.saved.length) return "none";
  if (check.saved.some((emirate) => check.pasted.includes(emirate))) return "match";
  return check.pasted.length ? "conflict" : "unconfirmed";
}

export type FindOutcome = "SUGGESTED" | "CONFLICTING" | "NOT_FOUND";
export type SearchMode = "HYBRID" | "KEYWORD_ONLY";

export interface FindResult {
  outcome: FindOutcome;
  mode: SearchMode;
  threshold: number;
  /** A runner-up over the threshold conflicts only within this margin of the best match. */
  conflictMargin?: number;
  maskedIssue: string;
  masked: MaskedCounts;
  /** The values that were masked, returned only to the agent who pasted them; never stored. */
  redactions: Redaction[];
  sourceCase: string | null;
  /** Incident number such as INC33234, or null. */
  incident: string | null;
  /** Vehicle plate combinations written in the issue; each triggers an AD Police lookup. */
  plateLookups?: number;
  /** Permit application IDs in the issue; each triggers a permit lookup. Kept as written. */
  applicationIds: string[];
  service: string | null;
  /** The best reference when outcome is SUGGESTED; its resolution is shown word for word. */
  suggestion: ResolutionReference | null;
  /** Up to three best candidates, best first. */
  references: ResolutionReference[];
  /** Rules matched to the issue text, and AI-only rules to check against permit data; null if rules are unavailable. */
  rules?: RuleMatches | null;
}

/** The local model's view of whether one saved resolution answers the pasted issue. */
export interface FitCheck {
  id: string;
  fits: "yes" | "no" | "unclear";
  reason: string;
  model: string;
}

export interface NewResolvedIssue {
  issue: string;
  resolution: string;
  service?: string;
  sourceCase?: string;
  incident?: string;
}

/** Suggested wording (`suggestWording`) goes through the resolutions API too, for resolutions and rule messages. */
export interface ResolutionApi extends WordingApi {
  list(): Promise<{ issues: ResolvedIssue[]; services: string[] }>;
  find(issue: string, service?: string): Promise<FindResult>;
  add(entry: NewResolvedIssue): Promise<{ id: string }>;
  deactivate(id: string): Promise<void>;
  editResolution(id: string, resolution: string): Promise<{ id: string; resolution: string; updatedAt: string | null; updatedBy: string | null }>;
  explain(issue: string, referenceIds: string[]): Promise<{ summary: string; model: string }>;
  /** Optional so a finder without a local model still works; the browser skips the check without it. */
  checkFit?(issue: string, id: string): Promise<FitCheck>;
}

/**
 * A case that names another emirate, or is about a subject (vehicle details, contact details…) the pasted issue
 * doesn't mention: listed, but never suggested. An emirate the issue doesn't name is only flagged, since many
 * issues don't say; a subject is what the problem is, so a case about one the issue never mentions doesn't fit.
 */
export const isSetAside = (reference: Pick<ResolutionReference, "emirates" | "subjects">) => {
  const subjects = detailFit(reference.subjects);
  return detailFit(reference.emirates) === "conflict" || subjects === "conflict" || subjects === "unconfirmed";
};

/** A case that shares a problem term with the pasted issue and isn't set aside: the only kind that can be suggested. */
export const canBeSuggested = (reference: Pick<ResolutionReference, "emirates" | "subjects" | "hasProblemOverlap">) =>
  reference.hasProblemOverlap !== false && !isSetAside(reference);
