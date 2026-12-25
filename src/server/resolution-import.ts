// Source resolution import: splits pasted or file text into entries, masks identifiers, strips ticket
// boilerplate, merges near-duplicates and flags details that should be placeholders. Pure: nothing is stored here.
import { inputLimits } from "../limits.ts";
import { contentTerms, maskApplicationIds, maskIdentifiers, stripBoilerplate } from "./issue-text.ts";

export interface SourceFields { issueType: string; when: string; check: string; outcome: string; explanation: string }
export type ImportStatus = "save" | "merged" | "skipped";
export interface ImportEntry {
  /** Position in the input, from 0. Shown to people as `index + 1`. */
  index: number;
  /** Masked, boilerplate-free text, stored word for word. */
  text: string;
  fields: SourceFields | null;
  status: ImportStatus;
  reason: string;
  mergedInto: number | null;
  flags: string[];
}
export interface ImportPreview { entries: ImportEntry[]; counts: { toSave: number; merged: number; skipped: number; flagged: number } }

/** Two entries sharing at least this share of their content terms are the same resolution, so the later one is merged. */
export const nearDuplicateOverlap = 0.8;
/** Fewer letters than this (after boilerplate removal) can't be a resolution. */
const minMeaningfulLetters = 12;
/** Entries with fewer content terms than this are never treated as near-duplicates: overlap means little on so few. */
const minOverlapTerms = 3;

const blockStart = /^\s*Issue type\s*:/i;
const listStart = /^\s*(?:\d+[.)]|[-•*])\s+/;
const divider = /^\s*(?:---+|\*\*\*+)\s*$/;
const fieldLine = /^\s*(Issue type|When|Check|Outcome|Explanation)\s*:\s*(.*)$/i;
const greetingOnly = /^(?:(?:good\s+(?:morning|afternoon|evening)|hello|hi|dear\s+\w+|thank\s+you|thanks|regards|please\s+(?:help|assist|advise|investigate))\b[\s,.!:-]*)+$/i;
const monthName = "Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?";
const datePattern = new RegExp(String.raw`\b(?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}|\d{1,2}\s+(?:${monthName})\s+\d{4}|(?:${monthName})\s+\d{1,2},?\s+\d{4})\b`, "i");
const referencePattern = /\b(?:CD|CS|RITM|REQ|SR)\d{6,}\b|\bINC\d{4,12}\b/i;
const countPattern = /\b\d+\s+(?:days?|weeks?|months?|years?|requests?|permits?|cards?|documents?|times?|vehicles?|replacements?)\b/i;

export const importReasons = {
  save: "Ready to save.",
  empty: "Skipped: empty, too short, or only a greeting once ticket boilerplate was removed.",
  tooLong: `Skipped: longer than ${inputLimits.sourceResolution} characters.`,
  duplicate: "Skipped: exact duplicate of a saved or earlier resolution.",
  nearSaved: "Skipped: near duplicate of a saved resolution.",
  merged: (into: number) => `Merged into entry ${into + 1} (near duplicate).`,
} as const;

export const importFlags = {
  masked: "Identifiers masked; review the text.",
  date: "Specific date; consider a placeholder.",
  reference: "Reference number; consider a placeholder.",
  count: "Specific count; consider a placeholder.",
} as const;

/** Splits text into entries: spec blocks, a numbered or bulleted list, or paragraphs, divided by `---` or blank lines. */
export function splitResolutions(input: string): string[] {
  const normalized = input.replace(/\r\n?/g, "\n");
  const lines = normalized.split("\n");
  if (lines.some((line) => blockStart.test(line))) return splitAtStarts(lines, blockStart, "\n");
  if (lines.some((line) => listStart.test(line))) return splitAtStarts(lines, listStart, " ");
  return normalized.split(/\n\s*(?:---+|\*\*\*+)\s*\n|\n\s*\n+/).map((part) => part.trim()).filter(Boolean);
}

/** Starts a new entry at each line matching `start`, and after a divider or blank line; list markers are removed. */
function splitAtStarts(lines: readonly string[], start: RegExp, joiner: string): string[] {
  const entries: string[] = [];
  let current: string[] = [];
  const flush = () => { if (current.length) entries.push(current.join(joiner).trim()); current = []; };
  for (const line of lines) {
    if (divider.test(line) || !line.trim()) { flush(); continue; }
    if (start.test(line)) flush();
    const value = start === listStart ? line.replace(listStart, "").trim() : line.trim();
    if (value) current.push(value);
  }
  flush();
  return entries.filter(Boolean);
}

/** Masks identifiers (application IDs too, since a Source resolution is generic) and removes ticket boilerplate. */
function cleanEntry(raw: string) {
  // Application IDs first, so the phone and plate patterns can't take part of one.
  const { masked: withoutIds, count } = maskApplicationIds(raw);
  const { masked: generic, redactions } = maskIdentifiers(withoutIds);
  const text = stripBoilerplate(generic).split("\n")
    .map((line) => line.replace(/\s+/g, " ").replace(/^[\s,.;:!-]+(?=\S)/, "").trim())
    .filter(Boolean).join("\n").trim();
  return { text, maskedAny: redactions.length > 0 || count > 0 };
}

function readFields(text: string): SourceFields | null {
  if (!blockStart.test(text)) return null;
  const values: Record<string, string> = {};
  let active = "";
  for (const line of text.split("\n")) {
    const match = fieldLine.exec(line);
    if (match) { active = match[1].toLowerCase(); values[active] = match[2].trim(); }
    else if (active && line.trim()) values[active] += "\n" + line.trim();
  }
  return { issueType: values["issue type"] ?? "", when: values.when ?? "", check: values.check ?? "", outcome: values.outcome ?? "", explanation: values.explanation ?? "" };
}

function flagsFor(text: string, maskedAny: boolean): string[] {
  const checks: [boolean, string][] = [
    [maskedAny, importFlags.masked],
    [datePattern.test(text), importFlags.date],
    [referencePattern.test(text), importFlags.reference],
    [countPattern.test(text), importFlags.count],
  ];
  return checks.filter(([hit]) => hit).map(([, flag]) => flag);
}

/** Share of content terms two texts have in common, against the larger set; 0 when either is too short to judge. */
function overlap(a: string, b: string): number {
  const left = contentTerms(a), right = contentTerms(b);
  if (left.size < minOverlapTerms || right.size < minOverlapTerms) return 0;
  return [...left].filter((term) => right.has(term)).length / Math.max(left.size, right.size);
}

function isTooThin(text: string, fields: SourceFields | null) {
  const content = (fields ? [fields.when, fields.check, fields.outcome, fields.explanation].join(" ") : text).trim();
  return (content.match(/\p{L}/gu) ?? []).length < minMeaningfulLetters || greetingOnly.test(content);
}

const keyOf = (text: string) => text.trim().toLocaleLowerCase();

/**
 * What an import would do with `input`, given the texts already stored (`saved`). Each entry is masked and
 * cleaned, then skipped, merged into an earlier entry, or marked to save; flags never stop an entry being saved.
 */
export function previewResolutions(input: string, saved: readonly string[] = []): ImportPreview {
  const known = new Set(saved.map(keyOf));
  const kept: ImportEntry[] = [];
  const entries = splitResolutions(input).map((raw, index): ImportEntry => {
    const { text, maskedAny } = cleanEntry(raw);
    const fields = readFields(text);
    const base = { index, text, fields, flags: flagsFor(text, maskedAny), mergedInto: null };
    if (isTooThin(text, fields)) return { ...base, status: "skipped", reason: importReasons.empty };
    if (text.length > inputLimits.sourceResolution) return { ...base, status: "skipped", reason: importReasons.tooLong };
    if (known.has(keyOf(text))) return { ...base, status: "skipped", reason: importReasons.duplicate };
    if (saved.some((stored) => overlap(stored, text) >= nearDuplicateOverlap)) return { ...base, status: "skipped", reason: importReasons.nearSaved };
    const near = kept.find((entry) => overlap(entry.text, text) >= nearDuplicateOverlap);
    if (near) return { ...base, status: "merged", reason: importReasons.merged(near.index), mergedInto: near.index };
    known.add(keyOf(text));
    const entry: ImportEntry = { ...base, status: "save", reason: importReasons.save };
    kept.push(entry);
    return entry;
  });
  return { entries, counts: countEntries(entries) };
}

function countEntries(entries: readonly ImportEntry[]) {
  const withStatus = (status: ImportStatus) => entries.filter((entry) => entry.status === status).length;
  return { toSave: withStatus("save"), merged: withStatus("merged"), skipped: withStatus("skipped"), flagged: entries.filter((entry) => entry.flags.length > 0).length };
}
