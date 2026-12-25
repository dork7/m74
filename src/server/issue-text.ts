// Prepares pasted support issues for the resolution finder: masks personal
// identifiers, keeps case numbers, and strips ticket boilerplate before search.

import type { MaskedCounts, Redaction } from "../resolution-finder.ts";

export interface PreparedIssue {
  /** Full text with personal identifiers masked. Case numbers are kept. */
  masked: string;
  /**
   * The problem as written: masked text without boilerplate, the ticket's framing sentence ("… technical
   * issue while applying for <service>"), case numbers and mask tokens. What gets embedded and keyword-scored.
   */
  searchText: string;
  counts: MaskedCounts;
  /** Each distinct masked value, in order of appearance. */
  redactions: Redaction[];
  sourceCase: string | null;
  /** Incident number written in the issue, e.g. INC33234 (kept as written, like case numbers). */
  incident: string | null;
  /** Vehicle plate combinations written in the issue (plateNumber with colour, source and kind codes). */
  plateQueries: PlateQuery[];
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
  // Plate and traffic numbers written as fields, e.g. "plateNumber": "67072" or trafficNumber: 1000000667.
  ["plates", /(?<=\bplate_?number["']?\s*[:=]\s*["']?)\d{1,8}(?!\p{N})/giu, "[PLATE]"],
  ["plates", /(?<=\btraffic_?(?:number|no\.?)["']?\s*[:=]?\s*["']?)\d{6,12}(?!\p{N})/giu, "[TRAFFIC_NUMBER]"],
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
const tokenPattern = /\[(?:EMAIL|EMIRATES_ID|PHONE|PLATE|TRAFFIC_NUMBER)\]/g;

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
 * the clause. It describes the ticket, not the problem, so it is left out of the search text.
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

/**
 * The seven emirates as an issue may name them, in English or Arabic. Abbreviations such as "AD" are left out:
 * they also stand for other things ("AD Police" is the police service, not the vehicle's emirate).
 */
const emirateNames: readonly [string, RegExp][] = [
  ["Abu Dhabi", /(?<![\p{L}\p{N}])(?:abu\s?dhabi|auh|أبو\s?ظبي|ابو\s?ظبي)(?![\p{L}\p{N}])/iu],
  ["Dubai", /(?<![\p{L}\p{N}])(?:dubai|dxb|دبي)(?![\p{L}\p{N}])/iu],
  ["Sharjah", /(?<![\p{L}\p{N}])(?:sharjah|shj|الشارقة)(?![\p{L}\p{N}])/iu],
  ["Ajman", /(?<![\p{L}\p{N}])(?:ajman|عجمان)(?![\p{L}\p{N}])/iu],
  ["Umm Al Quwain", /(?<![\p{L}\p{N}])(?:umm\s?al\s?quwain|[أا]م\s?القيوين)(?![\p{L}\p{N}])/iu],
  ["Ras Al Khaimah", /(?<![\p{L}\p{N}])(?:ras\s?al\s?khaimah|ر[أا]س\s?الخيمة)(?![\p{L}\p{N}])/iu],
  ["Fujairah", /(?<![\p{L}\p{N}])(?:fujairah|الفجيرة)(?![\p{L}\p{N}])/iu],
];
const linkPattern = /\b(?:https?:\/\/|www\.)\S+/gi;

/** The emirates named in the text (links ignored, since hostnames name the portal, not the customer), in a fixed order. */
export function findEmirates(text: string) {
  const prose = text.normalize("NFC").replace(linkPattern, " ");
  return emirateNames.filter(([, pattern]) => pattern.test(prose)).map(([name]) => name);
}

/**
 * What an issue is about, by the words it uses: two issues on the same service read alike to the embedding model
 * even when one is about a vehicle and the other about contact details. Arabic words match with prefixes and
 * suffixes (سيارتي, بالبريد). Add words here as agents report misses.
 */
const subjectWords: readonly [string, RegExp][] = [
  ["vehicle details", /\b(?:vehicles?|cars?|plates?|(?:ad|abu\s?dhabi)\s?police|traffic\s?(?:number|file)|chassis)\b|مركب|سيار|لوح/iu],
  ["contact details", /\b(?:e-?mails?|phones?|mobiles?|contact\s(?:details|information|number)|otp)\b|بريد|هاتف|جوال/iu],
  ["the address", /\b(?<!e-?mail\s)(?:address(?:es)?|locations?|makani)\b|عنوان|موقع/iu],
  ["payment", /\b(?:payments?|pay|paid|fees?|refunds?|charged)\b|دفع|رسوم|استرداد/iu],
  ["downloading the permit", /\b(?:download(?:s|ing|ed)?|blank\s(?:white\s)?page|print(?:ing)?\s(?:the\s)?permit)\b|تنزيل/iu],
  ["documents", /\b(?:uploads?|uploading|attachments?|documents?|medical\sreports?)\b|مرفق|تحميل/iu],
];

/** The subjects the text is about (links ignored), in a fixed order. */
export function findSubjects(text: string) {
  const prose = text.normalize("NFC").replace(linkPattern, " ");
  return subjectWords.filter(([, pattern]) => pattern.test(prose)).map(([name]) => name);
}

/** Permit application IDs written in the text, upper-cased and unique, in order. */
export function findApplicationIds(text: string) {
  return [...new Set([...text.normalize("NFC").matchAll(applicationIdPattern)].map(([value]) => value.toUpperCase()))];
}

// An application ID as people actually write it: a three- to six-letter service code in any case, a separator
// (any run of spaces or tabs, up to three of hyphen or dash, underscore, dot, slash, colon, #, an opening parenthesis,
// and at most one line break), then nine digits, written together or grouped 3-3-3 ("000 000 011", "000-000-011",
// "000,000,011"). A listed ordinary word set off by spaces or one line break alone is still kept. Fullwidth
// letters and digits and Arabic-Indic digits are matched as written, so the rest of the text stays as typed.
const idLetter = String.raw`[A-Za-z\uFF21-\uFF3A\uFF41-\uFF5A]`;
const idDigit = String.raw`[0-9\uFF10-\uFF19\u0660-\u0669\u06F0-\u06F9]`;
const lineSpace = String.raw`[^\S\r\n\u2028\u2029]`;
const idPunctuation = String.raw`[_./\\:#(\-\u2010-\u2015\uFF0D\uFF0E\uFF0F\uFF3F\uFF1A\uFF03\uFF08]`;
// Any run of spaces, up to three punctuation marks, and at most one line break (an ID wrapped onto the next line).
const idSeparator = String.raw`${lineSpace}*(?:${idPunctuation}${lineSpace}*){0,3}(?:\r?\n${lineSpace}*)?`;
const idDigitGroup = String.raw`(?:${lineSpace}+|[.,\-\u2010-\u2015\uFF0C\uFF0D\uFF0E])`;
const idDigits = String.raw`${idDigit}{9}|${idDigit}{3}${idDigitGroup}${idDigit}{3}${idDigitGroup}${idDigit}{3}`;
const writtenApplicationIdPattern = new RegExp(String.raw`(?<![\p{L}\p{N}])(${idLetter}{3,6})(${idSeparator})` +
  String.raw`(?:${idDigits})(?![\p{L}\p{N}])`, "gu");
// Invisible characters someone may paste inside an ID (soft hyphen, zero-width space and joiners, word joiner, BOM).
const invisibleJoiners = /[\u00AD\u200B-\u200D\u2060\uFEFF]/g;
/**
 * Words and abbreviations that come before a number in ordinary text ("sent 000000001", "AED 125 000 000",
 * "PERMIT 000000014"). Only when separated by spaces (or one line break) alone are they read as words, never as a service code;
 * joined to the digits in any other way ("sent-000000001", "aed000000001") they are masked, since privacy wins.
 */
const wordsBeforeNumbers: ReadonlySet<string> = new Set(`about above account after aed amount and app approx around
batch before below call card case code cost customer date dirham dirhams due eur fee fees file for from gbp group
here item items line mobile more near note number only order over page paid permit phone pin plate price ref
request row sent since step sum tel than the then ticket total traffic uae under until upto usd user value vat
vehicle was were with within year`.split(/\s+/));

/** Whether the code before the digits is a service code: never a case or incident prefix, nor a word set off by spaces. */
function isServiceCode(letters: string, separator: string) {
  const code = letters.normalize("NFKC").toLowerCase();
  if (casePrefixes.has(code.toUpperCase())) return false;
  const spacedOnly = /^\s+$/.test(separator);
  return !(spacedOnly && (wordsBeforeNumbers.has(code) || stopWords.has(code)));
}

/**
 * Application IDs replaced with `[APPLICATION_ID]`, for text that must stay generic (Source resolutions).
 * Issues keep them as written, since they drive the permit lookup. Matches the hyphenated form and the forms people
 * type instead (run together, other separators, 3-3-3 groups, fullwidth or Arabic-Indic digits, invisible joiners,
 * which are removed). Case and incident prefixes (REQ, INC…) are kept as written in every form, and an ordinary word
 * set off by spaces ("sent 000000001", "VAT 100 200 300") is not taken for a service code.
 */
export function maskApplicationIds(text: string) {
  let count = 0;
  const visible = text.normalize("NFC").replace(invisibleJoiners, "");
  const masked = visible.replace(writtenApplicationIdPattern, (value, letters: string, separator: string) => {
    if (!isServiceCode(letters, separator)) return value;
    count++;
    return "[APPLICATION_ID]";
  });
  return { masked, count };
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

/** An AD Police plate-combination query, as written in an issue. */
export interface PlateQuery {
  plateNumber: string;
  plateColorCode: string;
  plateSourceCode: string;
  plateKindCode: string;
  trafficNumber: string | null;
}

const plateFieldNames: Record<string, keyof PlateQuery> = {
  platenumber: "plateNumber", platecolorcode: "plateColorCode", platecolor: "plateColorCode", platecolourcode: "plateColorCode",
  platesourcecode: "plateSourceCode", platesource: "plateSourceCode", platekindcode: "plateKindCode", platekind: "plateKindCode",
  trafficnumber: "trafficNumber", trafficno: "trafficNumber",
};
const plateFieldPattern = /["']?\b([A-Za-z_]{5,20})["']?\s*[:=]\s*["']?(\d{1,12})(?!\p{N})/gu;
const plateValuePatterns: Record<keyof PlateQuery, RegExp> = {
  plateNumber: /^\d{1,8}$/, plateColorCode: /^\d{1,4}$/, plateSourceCode: /^\d{1,4}$/, plateKindCode: /^\d{1,4}$/, trafficNumber: /^\d{6,12}$/,
};
const maxPlateQueries = 3;

/**
 * Plate combinations written as fields in the issue, as JSON or "key: value" text: plateNumber with
 * plateColorCode, plateSourceCode and plateKindCode (and optionally trafficNumber). A field repeating
 * starts the next vehicle. Read from the raw text, before masking.
 */
export function findPlateQueries(text: string): PlateQuery[] {
  const groups: Partial<Record<keyof PlateQuery, string>>[] = [{}];
  for (const [, name, value] of text.normalize("NFC").matchAll(plateFieldPattern)) {
    const key = plateFieldNames[name.toLowerCase().replace(/_/g, "")];
    if (!key || !plateValuePatterns[key].test(value)) continue;
    if (groups[groups.length - 1][key] !== undefined) groups.push({});
    groups[groups.length - 1][key] = value;
  }
  const complete = groups.filter((group) => group.plateNumber && group.plateColorCode && group.plateSourceCode && group.plateKindCode);
  const unique = new Map(complete.map((group) => [
    [group.plateNumber, group.plateColorCode, group.plateSourceCode, group.plateKindCode].join("|"),
    { plateNumber: group.plateNumber!, plateColorCode: group.plateColorCode!, plateSourceCode: group.plateSourceCode!,
      plateKindCode: group.plateKindCode!, trafficNumber: group.trafficNumber ?? null },
  ]));
  return [...unique.values()].slice(0, maxPlateQueries);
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
    searchText: searchableText(masked.replace(framingPattern, " ")),
    counts,
    redactions,
    sourceCase: findSourceCase(masked),
    incident: findIncident(masked),
    plateQueries: findPlateQueries(text),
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

/**
 * Words that appear in almost every issue for these services, so on their own they don't say which
 * problem it is. Short searches ("card issue") don't match on these alone. Stemmed like content terms.
 */
export const genericTerms: ReadonlySet<string> = new Set(
  "card cards permit permits application applications apply applying applied park parking service services people determination pod number problem request error customer user"
    .split(" ").map((word) => stem(word)),
);

/** Content terms used for keyword scoring and the "shared terms" evidence. */
export function contentTerms(text: string) {
  return new Set(words(expandForSearch(text)).filter((word) => word.length > 1 && !stopWords.has(word) && !/^\d+$/.test(word)).map(stem));
}
