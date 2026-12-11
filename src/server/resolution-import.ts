import { boilerplatePhrases, contentTerms, maskIdentifiers } from "./issue-text.ts";

export interface SourceFields { issueType: string; when: string; check: string; outcome: string; explanation: string }
export interface ImportEntry { index: number; text: string; fields: SourceFields | null; status: "save" | "merged" | "skipped"; reason: string; mergedInto: number | null; flags: string[] }
export interface ImportPreview { entries: ImportEntry[]; counts: { toSave: number; merged: number; skipped: number; flagged: number } }
const blockStart = /^\s*Issue type\s*:/i;
const listStart = /^\s*(?:\d+[.)]|[-•])\s+/;
const divider = /^\s*(?:---+|\*\*\*+)\s*$/;
const minMeaningfulLetters = 12;
const nearDuplicateOverlap = 0.8;
const greetingOnly = /^(?:(?:good\s+(?:morning|afternoon|evening)|hello|hi|dear\s+\w+|thank\s+you|thanks|regards|please\s+(?:help|assist|advise|investigate))\b[\s,.!:-]*)+$/i;

export function splitResolutions(input: string): string[] {
  const lines = input.replace(/\r\n?/g, "\n").split("\n");
  if (lines.some((line) => blockStart.test(line))) return splitStarts(lines, blockStart);
  if (lines.some((line) => listStart.test(line))) return splitStarts(lines, listStart, true);
  return input.replace(/\r\n?/g, "\n").split(/\n\s*(?:---+|\*\*\*+)\s*\n|\n\s*\n+/).map((part) => part.trim()).filter(Boolean);
}

function splitStarts(lines: string[], start: RegExp, list = false): string[] {
  const entries: string[] = [];
  let current: string[] = [];
  const flush = () => { if (current.length) entries.push(current.join(list ? " " : "\n").trim()); current = []; };
  for (const line of lines) {
    if (divider.test(line)) { flush(); continue; }
    if (start.test(line)) flush();
    const value = list ? line.replace(listStart, "").trim() : line.trim();
    if (value) current.push(value);
  }
  flush();
  return entries.filter(Boolean);
}

function stripBoilerplate(text: string): string {
  let clean = text;
  for (const phrase of boilerplatePhrases) clean = clean.replace(phrase, "");
  return clean.split("\n").map((line) => line.trim()).filter(Boolean).join("\n").trim();
}

function readFields(text: string): SourceFields | null {
  if (!blockStart.test(text)) return null;
  const values: Record<string, string> = {};
  let active = "";
  for (const line of text.split("\n")) {
    const match = /^\s*(Issue type|When|Check|Outcome|Explanation)\s*:\s*(.*)$/i.exec(line);
    if (match) { active = match[1].toLowerCase(); values[active] = match[2]; }
    else if (active && line.trim()) values[active] += "\n" + line.trim();
  }
  return { issueType: values["issue type"] ?? "", when: values.when ?? "", check: values.check ?? "", outcome: values.outcome ?? "", explanation: values.explanation ?? "" };
}

function flagsFor(text: string, masked: boolean): string[] {
  const flags: string[] = [];
  if (masked) flags.push("Identifiers masked; review the text.");
  if (/\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{1,2}\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{4})\b/i.test(text)) flags.push("Specific date; consider a placeholder.");
  if (/\b(?:CD|CS|RITM|REQ|SR)\d{6,}\b|\bINC\d{4,12}\b|\b[A-Z]{3,6}-\d{9}\b/i.test(text)) flags.push("Reference number; consider a placeholder.");
  if (/\b\d+\s+(?:days?|weeks?|months?|years?|requests?|permits?|cards?|documents?|times?)\b/i.test(text)) flags.push("Specific count; consider a placeholder.");
  return flags;
}

function overlap(a: string, b: string): number {
  const left = contentTerms(a), right = contentTerms(b);
  if (left.size < 3 || right.size < 3) return 0;
  return [...left].filter((term) => right.has(term)).length / Math.max(left.size, right.size);
}

export function previewResolutions(input: string, saved: readonly string[] = []): ImportPreview {
  const known = new Set(saved.map((text) => text.trim().toLocaleLowerCase()));
  const kept: ImportEntry[] = [];
  const entries = splitResolutions(input).map((raw, index): ImportEntry => {
    const { masked, redactions } = maskIdentifiers(raw);
    const text = stripBoilerplate(masked);
    const fields = readFields(text);
    const flags = flagsFor(text, redactions.length > 0);
    const base = { index, text, fields, flags, mergedInto: null };
    const content = fields ? [fields.when, fields.check, fields.outcome, fields.explanation].join(" ") : text;
    if ((content.match(/\p{L}/gu) ?? []).length < minMeaningfulLetters || greetingOnly.test(content.trim()))
      return { ...base, status: "skipped", reason: "Empty, too short, or only a greeting after ticket boilerplate was removed." };
    if (known.has(text.toLocaleLowerCase()))
      return { ...base, status: "skipped", reason: "Exact duplicate of a saved or earlier resolution." };
    const near = kept.find((entry) => overlap(entry.text, text) >= nearDuplicateOverlap);
    if (near) return { ...base, status: "merged", reason: "Near duplicate of entry " + (near.index + 1) + ".", mergedInto: near.index };
    known.add(text.toLocaleLowerCase());
    const entry: ImportEntry = { ...base, status: "save", reason: "Ready to save." };
    kept.push(entry);
    return entry;
  });
  return { entries, counts: {
    toSave: entries.filter((entry) => entry.status === "save").length,
    merged: entries.filter((entry) => entry.status === "merged").length,
    skipped: entries.filter((entry) => entry.status === "skipped").length,
    flagged: entries.filter((entry) => entry.flags.length > 0).length,
  } };
}
