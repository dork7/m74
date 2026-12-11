import { contentTerms, maskIdentifiers, prepareIssue } from "./issue-text.ts";
import { scoreTexts } from "./text-scoring.ts";
import type { SourceFields } from "./resolution-import.ts";

const maxIdentifyCandidates = 4;

interface SourceEntry {
  id: string;
  text: string;
  fields: SourceFields | null;
  vector: Float32Array | null;
  embedModel: string | null;
}
interface SourceStore {
  active(): SourceEntry[];
  get(id: string): SourceEntry | null;
  setVector(id: string, model: string, vector: number[]): void;
}
interface IdentifyModels {
  embedModel(): string;
  embedTexts(texts: string[]): Promise<number[][]>;
  summaryModel(): string;
  checkSourceResolutionFit(issue: string, text: string): Promise<{ fits: "yes" | "no" | "unclear"; reason: string }>;
}

export function createIdentifyService(store: SourceStore, models: IdentifyModels) {
  async function vectors(entries: SourceEntry[], searchText: string) {
    try {
      const model = models.embedModel();
      const stale = entries.filter((entry) => entry.embedModel !== model || !entry.vector);
      if (stale.length) {
        const embedded = await models.embedTexts(stale.map((entry) => entry.text));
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
    const scores = scoreTexts(entries.map((entry) => ({ searchText: entry.text, vector: mode === "HYBRID" ? entry.vector : null, service: null })),
      { queryTerms: contentTerms(prepared.searchText), queryVector, service: null });
    const candidates = entries.map((entry, index) => ({ id: entry.id, text: entry.text, fields: entry.fields, ...scores[index] }))
      .sort((a, b) => b.score - a.score || a.id.localeCompare(b.id)).slice(0, maxIdentifyCandidates);
    return { mode, candidates };
  }

  async function checkFit(issue: string, id: string) {
    const entry = store.get(id);
    if (!entry) throw new Error("no-resolution");
    const { fits, reason } = await models.checkSourceResolutionFit(prepareIssue(issue).masked, entry.text);
    return { id, fits, reason: maskIdentifiers(reason).masked, model: models.summaryModel() };
  }
  return { find, checkFit };
}
