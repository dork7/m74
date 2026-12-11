import { contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts } from "./text-scoring.ts";
import type { SourceFields } from "./resolution-import.ts";

const maxIdentifyCandidates = 4;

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
  checkSourceResolutionFit(issue: string, text: string): Promise<{ fits: "yes" | "no" | "unclear"; reason: string }>;
  simplifySourceResolution(maskedText: string): Promise<{ matchText: string }>;
}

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
    const { fits, reason } = await models.checkSourceResolutionFit(prepareIssue(issue).masked, entry.text);
    return { id, fits, reason: maskIdentifiers(reason).masked, model: models.summaryModel() };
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

  return { find, checkFit, simplify, simplifySaved };
}
