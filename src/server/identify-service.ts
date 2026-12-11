import { contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts } from "./text-scoring.ts";
import type { SourceFields } from "./resolution-import.ts";
import type { IssueLookupResponse } from "../permits.ts";
import { checkDataText, checkRecords, findingConfirmed, uaeToday, type CheckRecord } from "./check-data.ts";

const maxIdentifyCandidates = 4;

type Fit = "yes" | "no" | "unclear";
/** A per-card verdict the browser sends back for the analysis; only its fit and reason are taken from it. */
export interface CandidateVerdict { id: string; fits: Fit | "unavailable"; reason: string; data?: { verdict: DataVerdict; summary: string } }
type DataVerdict = "supports" | "contradicts" | "cannot-check" | "no-data";
interface AnalysisCandidate { id: string; text: string; matchText: string | null; fits: string; reason: string; data?: { verdict: DataVerdict; summary: string } }

interface SourceEntry {
  id: string;
  text: string;
  matchText: string | null;
  fields: SourceFields | null;
  vector: Float32Array | null;
  embedModel: string | null;
}
interface SourceStore {
  active(): SourceEntry[];
  get(id: string): SourceEntry | null;
  setVector(id: string, model: string, vector: number[]): void;
  setMatchText(id: string, matchText: string): boolean;
}
interface IdentifyModels {
  embedModel(): string;
  embedTexts(texts: string[]): Promise<number[][]>;
  summaryModel(): string;
  checkSourceResolutionFit(issue: string, text: string, matchText: string | null): Promise<{ fits: Fit; reason: string }>;
  analyzeIdentification(issue: string, candidates: AnalysisCandidate[]): Promise<{ issueProblem: string; bestId: string | null; analysis: string; needed: string }>;
  simplifySourceResolution(maskedText: string): Promise<{ matchText: string }>;
  checkResolutionWithData(issue: string, text: string, matchText: string | null, dataText: string): Promise<DataCheck>;
}
interface DataFinding { record: string; field: string; value: string; meaning: string }
interface DataCheck { claim: string; claimAbout: "permit" | "pod" | "vehicle"; verdict: "supports" | "contradicts" | "cannot-check"; findings: DataFinding[]; summary: string }

/** Replaces the model's record references (R1) with the records' labels, which only the agent sees. */
const nameRecords = (text: string, records: readonly CheckRecord[]) =>
  text.replace(/\bR(\d+)\b/g, (ref) => records.find((record) => record.ref === ref)?.label ?? ref);

/** The text a Source resolution is embedded from: its simplified problem when it has one, else its own words. */
const embedText = (entry: SourceEntry) => entry.matchText ?? entry.text;
/** Key terms come from both, so a word in either the problem or the resolution still counts. */
const keywordText = (entry: SourceEntry) => (entry.matchText ? `${entry.matchText}\n${entry.text}` : entry.text);

export function createIdentifyService(store: SourceStore, models: IdentifyModels) {
  async function vectors(entries: SourceEntry[], searchText: string) {
    try {
      const model = models.embedModel();
      const stale = entries.filter((entry) => entry.embedModel !== model || !entry.vector);
      if (stale.length) {
        const embedded = await models.embedTexts(stale.map(embedText));
        stale.forEach((entry, index) => store.setVector(entry.id, model, embedded[index]));
        const refreshed = new Map(stale.map((entry, index) => [entry.id, Float32Array.from(embedded[index])]));
        entries = entries.map((entry) => refreshed.has(entry.id) ? { ...entry, vector: refreshed.get(entry.id)!, embedModel: model } : entry);
      }
      const [queryVector] = await models.embedTexts([searchText]);
      return { mode: "HYBRID" as const, entries, queryVector };
    } catch {
      return { mode: "KEYWORD_ONLY" as const, entries, queryVector: undefined };
    }
  }

  async function find(issue: string) {
    const prepared = prepareIssue(issue);
    const all = store.active();
    const { mode, entries, queryVector } = prepared.searchText && all.length
      ? await vectors(all, prepared.searchText)
      : { mode: "KEYWORD_ONLY" as const, entries: all, queryVector: undefined };
    const scores = scoreTexts(entries.map((entry) => ({ searchText: keywordText(entry), vector: mode === "HYBRID" ? entry.vector : null, service: null })),
      { queryTerms: contentTerms(prepared.searchText), queryVector, service: null });
    const candidates = entries.map((entry, index) => ({ id: entry.id, text: entry.text, matchText: entry.matchText, fields: entry.fields, ...scores[index] }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, maxIdentifyCandidates);
    return { mode, candidates };
  }

  async function checkFit(issue: string, id: string) {
    const entry = store.get(id);
    if (!entry) throw new Error("no-resolution");
    const { fits, reason } = await models.checkSourceResolutionFit(prepareIssue(issue).masked, entry.text, entry.matchText);
    return { id, fits, reason: maskIdentifiers(reason).masked, model: models.summaryModel() };
  }

  /**
   * Reasons over the identified candidates together. The model's pick is kept only when it is one of the
   * candidates and its own card check didn't reject it; otherwise the analysis reports no confident match.
   */
  async function analyze(issue: string, verdicts: readonly CandidateVerdict[]) {
    const candidates = verdicts.map((verdict) => {
      const entry = store.get(verdict.id);
      if (!entry) throw new Error("no-resolution");
      return { id: entry.id, text: entry.text, matchText: entry.matchText, fits: verdict.fits, reason: maskIdentifiers(verdict.reason).masked,
        ...(verdict.data ? { data: { verdict: verdict.data.verdict, summary: maskIdentifiers(verdict.data.summary).masked } } : {}) };
    });
    const result = await models.analyzeIdentification(prepareIssue(issue).masked, candidates);
    const picked = candidates.find((candidate) => candidate.id === result.bestId);
    // Confirmed customer data outweighs a text-only rejection; data that contradicts a resolution rules it out.
    const allowed = picked && picked.data?.verdict !== "contradicts" && (picked.fits !== "no" || picked.data?.verdict === "supports");
    const bestId = allowed ? picked.id : null;
    const mask = (text: string) => maskIdentifiers(text).masked;
    return {
      issueProblem: mask(result.issueProblem), bestId, analysis: mask(result.analysis),
      needed: bestId ? "" : mask(result.needed), overruled: Boolean(result.bestId && !bestId), model: models.summaryModel(),
    };
  }

  /** The customer problem a resolution answers, in plain words. Text is masked before and after the model. */
  async function simplify(text: string) {
    const { matchText } = await models.simplifySourceResolution(maskIdentifiers(text).masked);
    return { matchText: maskIdentifiers(matchText).masked, model: models.summaryModel() };
  }

  /** Writes and stores the simplified problem for a saved resolution; its own text is never changed. */
  async function simplifySaved(id: string) {
    const entry = store.get(id);
    if (!entry) throw new Error("no-resolution");
    const result = await simplify(entry.text);
    if (!store.setMatchText(id, result.matchText)) throw new Error("no-resolution");
    return { id, ...result };
  }

  /**
   * Checks a resolution's claim against the customer's looked-up records (ADR 0007). Every finding the model
   * cites is confirmed against the records it was shown; a verdict with no confirmed finding can't stand.
   */
  async function checkWithData(issue: string, id: string, lookup: IssueLookupResponse, today = uaeToday()) {
    const entry = store.get(id);
    if (!entry) throw new Error("no-resolution");
    const records = checkRecords(lookup, today);
    const lookups = records.map(({ label, source, status, code }) => ({ label, source, status, ...(code ? { code } : {}) }));
    if (!records.length) return { id, verdict: "no-data" as const, claim: "", summary: "", findings: [], lookups, overruled: false, model: null };
    const result = await models.checkResolutionWithData(prepareIssue(issue).masked, entry.text, entry.matchText, checkDataText(records));
    const findings = result.findings.map((finding) => ({
      label: records.find((record) => record.ref === finding.record)?.label ?? "Unknown record",
      field: finding.field, value: finding.value, meaning: maskIdentifiers(nameRecords(finding.meaning, records)).masked,
      confirmed: findingConfirmed(records, finding, result.claimAbout),
    }));
    const unsupported = result.verdict !== "cannot-check" && !findings.some((finding) => finding.confirmed);
    return {
      id, verdict: unsupported ? "cannot-check" as const : result.verdict, overruled: unsupported,
      claim: maskIdentifiers(result.claim).masked, summary: maskIdentifiers(nameRecords(result.summary, records)).masked,
      findings, lookups, model: models.summaryModel(),
    };
  }

  return { find, checkFit, analyze, simplify, simplifySaved, checkWithData };
}
