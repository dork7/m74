// Prepares pasted support issues for the resolution finder: masks personal
// identifiers, keeps case numbers, and strips ticket boilerplate before search.

import type { MaskedCounts, Redaction } from "../resolution-finder.ts";

export interface PreparedIssue {
  /** Full text with personal identifiers masked. Case numbers are kept. */
  masked: string;
  /** Masked text with boilerplate, case numbers and mask tokens removed: what gets embedded and keyword-scored. */
  searchText: string;
  /** `searchText` without the ticket's framing sentence ("… technical issue while applying for <service>"). */
  problemText: string;
  counts: MaskedCounts;
  /** Each distinct masked value, in order of appearance. */
  redactions: Redaction[];
  sourceCase: string | null;
  /** Incident number written in the issue, e.g. INC33234 (kept as written, like case numbers). */
  incident: string | null;
  /** Permit application IDs written in the issue (e.g. PSMCD-123456789), upper-cased, unique. */
  applicationIds: string[];
  mentionedService: string | null;
}

const emirate = String.raw`(?:dubai|dxb|abu\s?dhabi|auh|ad|sharjah|shj|ajman|ajm|umm\s?al\s?quwain|uaq|ras\s?al\s?khaimah|rak|fujairah|fuj)`;
const plateCode = String.raw`(?:[a-z]{1,2}|\d{1,2})`;
const sep = String.raw`\s*[-/\s]\s*`;

const patterns: [keyof MaskedCounts, RegExp, string][] = [
  ["emails", /[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}/giu, "[EMAIL]"],
  ["emiratesIds", /(?<!\p{Decimal_Number})(?:784[-\s]?[0-9]{4}[-\s]?[0-9]{7}[-\s]?[0-9])(?!\p{Decimal_Number})/gu, "[EMIRATES_ID]"],
  ["phones", /(?<![\p{L}\p{N}+])(?<!\p{L}-)(?:\+971|00971|0)[\s-]?(?:5[0-9]|[1-9])[\s-]?[0-9]{3}[\s-]?[0-9]{4}(?!\p{N})/gu, "[PHONE]"],
  ["plates", new RegExp(String.raw`(?<![\p{L}\p{N}])(?:${plateCode}${sep}\d{1,5}${sep}${emirate}|${emirate}${sep}${plateCode}${sep}\d{1,5}|\d{1,5}${sep}${emirate}${sep}${plateCode})(?![\p{L}\p{N}])`, "giu"), "[PLATE]"],
  // A value written straight after the word "plate", e.g. "plate: 12345" or "plate no. AB 123".
  ["plates", /(?<=\bplate(?:\s*(?:no\.?|number|#))?\s*[:#-]?\s*)(?=[\p{L}\p{N}-]*\p{N})[\p{L}\p{N}][\p{L}\p{N}-]*/giu, "[PLATE]"],
];

const casePattern = /\b(?:CD|CS|RITM|REQ|SR)\d{6,}\b/gi;
// Incident numbers such as INC33234: "INC" and 4–12 digits.
const incidentPattern = /\bINC\d{4,12}\b/gi;
// Permit application IDs as the ZHO service issues them: a three- to six-letter service code (PSMCD, PPOD…), a hyphen, nine digits.
// Kept as written (like case numbers): they are references, not personal identifiers.
const applicationIdPattern = /(?<![\p{L}\p{N}-])[A-Z]{3,6}-[0-9]{9}(?![\p{L}\p{N}])/giu;
// Looser shape accepted for IDs the local model finds ("ppod 202600001", "PPOD202600001"); each must also appear in the text.
const looseApplicationIdPattern = /^([A-Z]{2,8})[\s_-]*([0-9]{6,12})$/;
const casePrefixes = new Set(["CD", "CS", "INC", "RITM", "REQ", "SR"]);
const maxConfirmedCandidates = 5;
const tokenPattern = /\[(?:EMAIL|EMIRATES_ID|PHONE|PLATE)\]/g;

/**
 * Ticket phrases that appear in almost every issue and make unrelated issues look alike.
 * Edit this list to tune matching; the full masked text is still stored and shown.
 */
export const boilerplatePhrases: readonly RegExp[] = [
  /\bincident created from case\s*:?\s*\S*\s*-?/gi,
  /\b(?:dear|hello|hi)\s+(?:team|sir|madam|sir\/madam|all|support)\b[,.!]?/gi,
  /\bkindly (?:investigate|check|look into)(?: (?:the|this) (?:issue|matter|case))?(?: and)?(?: (?:assist|help|support|advise)(?: me| us)?)?/gi,
  /\b(?:please|kindly) (?:assist|help|advise|support)(?: me| us)?(?: on this| with this)?\b/gi,
  /\b(?:thank you|thanks)(?: in advance)?\b[,.!]?/gi,
  /\b(?:best |kind |warm )?regards\b[,.]?/gi,
  /\bat your earliest convenience\b/gi,
  /\bthe user (?:would like to report|has reported|reports?) a technical issue(?: on the TAMM platform)?\b/gi,
  /\bwhen attempting to\b/gi,
  /\bpreventing (?:the user|them|him|her) from\b/gi,
  /\bthe user is unable to\b/gi,
  /\b(?:the user|customer) (?:is|was) (?:facing|experiencing) (?:a |an )?(?:technical )?issue(?: on the TAMM platform)?\b/gi,
];

/**
 * The ticket template's framing clause: an opener plus the service being applied for, up to the end of
 * the clause. Its words describe the ticket, not the problem, so they don't count as problem overlap.
 */
const framingPattern = new RegExp(String.raw`\b(?:the user (?:would like to report|has reported|reports?) a technical issue` +
  String.raw`|(?:the user|customer) (?:is|was) (?:facing|experiencing) (?:a |an )?(?:technical )?issue)` +
  String.raw`(?: on the TAMM platform)?(?:,?\s+(?:while|when)\s+(?:applying|trying to apply|attempting to apply)\s+(?:for|to)\b` +
  String.raw`[^.;:,!?\n]*?(?=[.;:,!?\n]|$|\s+(?:where|as|because|since|but|however)\b))?`, "gi");

/** Emirates IDs written in the text (same shapes as masking covers), as unique 15-digit strings in order. */
export function findEmiratesIds(text: string) {
  const pattern = patterns.find(([kind]) => kind === "emiratesIds")![1];
  const ids = [...text.normalize("NFC").matchAll(pattern)].map(([value]) => value.replace(/[-\s]/g, ""));
  return [...new Set(ids)];
}

/** Permit application IDs written in the text, upper-cased and unique, in order. */
export function findApplicationIds(text: string) {
  return [...new Set([...text.normalize("NFC").matchAll(applicationIdPattern)].map(([value]) => value.toUpperCase()))];
}

/**
 * Keeps the model's candidate application IDs that are really written in `text`, in canonical
 * LETTERS-DIGITS form. Drops case numbers and anything the text doesn't contain (hallucinations).
 */
export function confirmApplicationIds(text: string, candidates: readonly unknown[]) {
  const source = text.normalize("NFC");
  const confirmed = new Set<string>();
  for (const candidate of candidates.slice(0, maxConfirmedCandidates)) {
    if (typeof candidate !== "string") continue;
    const match = candidate.trim().toUpperCase().match(looseApplicationIdPattern);
    if (!match || casePrefixes.has(match[1])) continue;
    const [, letters, digits] = match;
    const written = new RegExp(String.raw`(?<![\p{L}\p{N}])${letters}[\s_-]*${digits}(?![\p{L}\p{N}])`, "iu");
    if (written.test(source)) confirmed.add(`${letters}-${digits}`);
  }
  return [...confirmed];
}

export function maskIdentifiers(text: string) {
  const counts: MaskedCounts = { emiratesIds: 0, plates: 0, phones: 0, emails: 0 };
  const redactions: Redaction[] = [];
  let masked = text.normalize("NFC");
  for (const [kind, pattern, token] of patterns) {
    masked = masked.replace(pattern, (value) => {
      counts[kind]++;
      const existing = redactions.find((item) => item.kind === kind && item.value === value);
      if (existing) existing.count++;
      else redactions.push({ kind, value, token, count: 1 });
      return token;
    });
  }
  return { masked, counts, redactions };
}

export function containsPersonalIdentifier(text: string) {
  return maskIdentifiers(text).masked !== text.normalize("NFC");
}

export function findSourceCase(text: string) {
  return text.match(casePattern)?.[0].toUpperCase() ?? null;
}

export function findIncident(text: string) {
  return text.match(incidentPattern)?.[0].toUpperCase() ?? null;
}

/** Service named in the issue, e.g. "using the Issue Parking Permit ... service". */
export function findMentionedService(text: string, knownServices: readonly string[] = []) {
  const normalized = normalizeService(text);
  const known = [...knownServices]
    .sort((a, b) => b.length - a.length)
    .find((service) => normalizeService(service) && normalized.includes(normalizeService(service)));
  if (known) return known;
  const named = text.match(/\busing (?:the )?(.{6,120}?) service\b/i)?.[1].trim();
  return named && !/[[\]]/.test(named) ? named : null;
}

export function normalizeService(text: string) {
  return words(text).join(" ");
}

export function stripBoilerplate(text: string) {
  let stripped = text;
  for (const phrase of boilerplatePhrases) stripped = stripped.replace(phrase, " ");
  return stripped;
}

/** Boilerplate, case numbers, application IDs and mask tokens removed, whitespace collapsed. */
function searchableText(masked: string) {
  return stripBoilerplate(masked)
    .replace(casePattern, " ")
    .replace(incidentPattern, " ")
    .replace(applicationIdPattern, " ")
    .replace(tokenPattern, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "");
}

export function prepareIssue(text: string, knownServices: readonly string[] = []): PreparedIssue {
  const { masked, counts, redactions } = maskIdentifiers(text.trim());
  return {
    masked,
    searchText: searchableText(masked),
    problemText: searchableText(masked.replace(framingPattern, " ")),
    counts,
    redactions,
    sourceCase: findSourceCase(masked),
    incident: findIncident(masked),
    applicationIds: findApplicationIds(masked),
    mentionedService: findMentionedService(masked, knownServices),
  };
}

const stopWords = new Set(`a an and are as at be been but by can could did do does for from had has have i if in into is it its
me my no not of on or our please so that the their them then there these they this to too was we were what when where which
while who will with would you your am kindly also able unable issue issues facing face assist help dear team using use`.split(/\s+/));

export function words(text: string) {
  return text.normalize("NFC").toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu) ?? [];
}

function stem(word: string) {
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed") && !word.endsWith("eed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("ies")) return `${word.slice(0, -3)}y`;
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/**
 * Names written in more than one way, searched as one: "POD", "PoD" and "People of Determination" all
 * become "People of Determination (POD)". Applied to both sides of every comparison (embeddings and key
 * terms); stored and displayed text is unchanged. Add pairs here as agents report misses.
 */
const searchSynonyms: readonly [RegExp, string][] = [
  [/\bpeople\s+of\s+determination(?:\s*\(\s*pod\s*\))?|\bpod\b/gi, "People of Determination (POD)"],
  [/دبي/gu, "Dubai"],
  [/لوحة/gu, "plate"],
];

export function expandForSearch(text: string) {
  return searchSynonyms.reduce((expanded, [pattern, replacement]) => expanded.replace(pattern, replacement), text);
}

/** Content terms used for keyword scoring and the "shared terms" evidence. */
export function contentTerms(text: string) {
  return new Set(words(expandForSearch(text)).filter((word) => word.length > 1 && !stopWords.has(word) && !/^\d+$/.test(word)).map(stem));
}
