// Style check for customer-facing text (Resolutions and Rule messages), based on the TAMM CRM Case
// Resolution Writing Guidelines (docs/resolution-writing-guidelines.md). Plain pattern checks, no model:
// English only. A warning carries a `fix` only when there is exactly one correct replacement.
// Shared by the browser (live warnings, Fix buttons) and the server (warnings on Suggested wording).

export type StyleRule =
  | "greeting" | "signOff" | "formalPhrase" | "usSpelling" | "dateFormat" | "timeFormat" | "currencyFormat"
  | "phoneFormat" | "allCaps" | "sentenceStart" | "lowercaseI" | "passiveVoice" | "thirdPerson" | "channelRedirect";

export interface StyleWarning {
  rule: StyleRule;
  /** Fixed, user-facing explanation of what the guideline expects. */
  message: string;
  /** The span of the text the warning is about. */
  start: number;
  end: number;
  /** The text at that span when it was checked. */
  found: string;
  /** Replacement for the span, when there is exactly one correct answer. */
  fix?: string;
}

const monthNames = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthPattern = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
// Two-digit years are read as 20xx.
const centuryOffset = 2000;
const thousand = 1_000;
const million = 1_000_000;
// Above this share of Arabic letters, the text is treated as Arabic and not checked.
const arabicShare = 0.5;
// Runs of this many capitalised words in a row count as ALL CAPS (single acronyms like TAMM are fine).
const minCapsWords = 3;

const ukStems: Record<string, string> = {
  organiz: "organis", customiz: "customis", recogniz: "recognis", realiz: "realis", apologiz: "apologis",
  authoriz: "authoris", prioritiz: "prioritis", finaliz: "finalis", utiliz: "utilis", minimiz: "minimis",
  maximiz: "maximis", categoriz: "categoris", summariz: "summaris", emphasiz: "emphasis", specializ: "specialis",
  digitiz: "digitis", familiariz: "familiaris", normaliz: "normalis", optimiz: "optimis", standardiz: "standardis",
};
const izeEndings = ["e", "ed", "es", "ing", "ation", "ations"];
const usToUk: Record<string, string> = {
  ...Object.fromEntries(Object.entries(ukStems).flatMap(([us, uk]) => izeEndings.map((ending) => [us + ending, uk + ending]))),
  analyze: "analyse", analyzed: "analysed", analyzes: "analyses", analyzing: "analysing",
  license: "licence", licenses: "licences", center: "centre", centers: "centres", color: "colour", colors: "colours",
  program: "programme", programs: "programmes", favor: "favour", favorite: "favourite", honor: "honour",
  behavior: "behaviour", neighborhood: "neighbourhood", catalog: "catalogue", canceled: "cancelled", canceling: "cancelling",
  enroll: "enrol", enrollment: "enrolment", fulfill: "fulfil", fulfillment: "fulfilment", defense: "defence",
  offense: "offence", gray: "grey", traveled: "travelled", traveling: "travelling", labeled: "labelled",
};
const usSpellingPattern = new RegExp(String.raw`\b(?:${Object.keys(usToUk).sort((a, b) => b.length - a.length).join("|")})\b`, "gi");

const messages = {
  greeting: "Leave out greetings and thanks for contacting us; the automated email already has them.",
  signOff: "Leave out sign-offs and closing phrases; end on the outcome or next step.",
  dateFormat: "Write dates as day month year, for example 15 April 2025.",
  timeFormat: "Write times on the 12-hour clock with AM or PM, for example 10:30 AM, Midnight or Noon.",
  timeNeedsMeridiem: "Add AM or PM to the time, for example 10:30 AM.",
  currencyFormat: "Write amounts as AED with commas, for example AED 35,000 or AED 120.50.",
  phoneFormat: "Write phone numbers with the country code and spaces, for example +971 50 1234 567.",
  allCaps: "Use sentence case rather than capital letters.",
  sentenceStart: "Start each sentence with a capital letter.",
  lowercaseI: 'Write "I" as a capital letter.',
  passiveVoice: 'Use the active voice and say who does it, for example "Submit the documents online."',
  thirdPerson: 'Address the customer directly: "We contacted you", not "The customer was contacted".',
  channelRedirect: "Only send the customer to phone or email when a published Knowledge Article says so.",
} as const;

const greetingPattern = new RegExp(String.raw`^\s*(?:(?:dear\s+(?:valued\s+)?(?:customer|client|sir|madam|sir\/madam)\b[,!:.]?|(?:dear|hello|hi|greetings|good\s+(?:morning|afternoon|evening))(?:\s+[^\s,.!:\n]+){0,3}?\s*[,!:.])\s*)?(?:(?:thank\s+you|thanks)\s+for\s+(?:contacting|reaching\s+out\s+to|getting\s+in\s+touch\s+with|calling)\b[^,.!\n]{0,80}[,.!]?\s*)?`, "i");
const signOffPatterns = [
  /(?:^|(?<=[.!?\n]))\s*(?:(?:best|kind|warm(?:est)?)\s+)?regards\b[,.]?(?:\s*\n[^\n]{0,60}){0,2}\s*$/i,
  /(?:^|(?<=[.!?\n]))\s*(?:sincerely|yours\s+(?:sincerely|faithfully))\b[,.]?(?:\s*\n[^\n]{0,60}){0,2}\s*$/i,
  /(?:^|(?<=[.!?\n]))\s*(?:thank\s+you|thanks)(?:\s+(?:for\s+(?:contacting|reaching\s+out\s+to|your\s+patience|your\s+understanding|using)[^.!\n]{0,80}))?[.!]?\s*$/i,
  /(?:^|(?<=[.!?\n]))\s*(?:please\s+)?(?:do\s+not|don't)\s+hesitate\s+to\s+(?:contact|call|reach)[^.!\n]{0,80}[.!]?\s*$/i,
  /(?:^|(?<=[.!?\n]))\s*(?:we\s+)?hope\s+(?:this|that)\s+(?:helps|clarifies|answers)[^.!\n]{0,40}[.!]?\s*$/i,
  /(?:^|(?<=[.!?\n]))\s*have\s+a\s+(?:nice|great|good|wonderful)\s+day[.!]?\s*$/i,
];
const formalPattern = /\b(?:kindly|please\s+be\s+(?:informed|advised|noted)|be\s+advised|please\s+note(?:\s+that)?|we\s+would\s+like\s+to\s+(?:inform|advise|notify)\s+you|we\s+wish\s+to\s+inform\s+you|we\s+regret\s+to\s+inform\s+you|it\s+is\s+required\s+that|in\s+order\s+to|hereby|herewith|as\s+per|at\s+your\s+earliest\s+convenience)\b/gi;
const passivePatterns = [
  /\b(?:should|must|shall|has\s+to|have\s+to|needs?\s+to|is\s+to|are\s+to)\s+be\s+[a-z]+(?:ed|en)\b/gi,
  /\byou\s+(?:were|have\s+been|had\s+been|will\s+be)\s+(?:informed|advised|contacted|notified|told|called|guided|asked)\b/gi,
];
const thirdPersonPattern = /\b(?:the|this|our)\s+(?:customer|client|applicant|caller)\b/gi;
const redirectPattern = /\b(?:call|phone|ring)\s+(?:us|our|the\s+(?:call|contact)\s+cent(?:re|er)|800\s?\d+)\b|\b(?:send|write)\s+(?:us\s+)?an?\s+e-?mail\b|\be-?mail\s+us\b|\bcontact\s+us\s+(?:by|via|on|at|through)\s+(?:phone|telephone|e-?mail)\b/gi;
const capsPattern = new RegExp(String.raw`\b[A-Z][A-Z']+(?:[\s,]+[A-Z][A-Z']+){${minCapsWords - 1},}\b`, "g");
const sentenceStartPattern = /(?:^|[.!?]\s+|\n\s*)(?<!\b(?:e\.g|i\.e|etc|approx|no)\.\s+)([a-z])/g;
const lowercaseIPattern = /(?<![\p{L}\p{N}./\-'’])i(?![\p{L}\p{N}-]|\.\p{L})/gu;

const slashDatePattern = /(?<![\p{L}\p{N}/.\-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\p{N}/-])/gu;
const isoDatePattern = /(?<![\p{L}\p{N}/.\-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\p{N}/-])/gu;
const monthFirstPattern = new RegExp(String.raw`\b(${monthPattern})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, "gi");
const dayFirstPattern = new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${monthPattern})\.?,?\s+(\d{4})\b`, "gi");
const timePattern = /(?<![\p{N}:.])(\d{1,2}):([0-5]\d)(?:\s?(am|pm|a\.m\.|p\.m\.))?(?![\p{N}:])(?!\s?(?:am|pm|a\.m\.|p\.m\.)\b)/giu;
const amountBeforePattern = /\bAED\s*(\d[\d,]*(?:\.\d+)?)\s*([km])?(?![\p{L}\p{N}])/giu;
const amountAfterPattern = /(?<![\p{L}\p{N}.,])(\d[\d,]*(?:\.\d+)?)\s*([km])?\s*(?:AED|dirhams?|dhs?)\b/giu;
const phonePattern = /(?<![\p{N}+])(?:\+971|00971|0)[\s-]?(5\d|[2-9])[\s-]?(\d{3})[\s-]?(\d{4})(?!\p{N})/gu;
const linkPattern = /\bhttps?:\/\/\S+|\bwww\.\S+/gi;
const tokenPattern = /\[[A-Z_]+\]/g;

const warning = (rule: StyleRule, message: string, start: number, found: string, fix?: string): StyleWarning =>
  ({ rule, message, start, end: start + found.length, found, ...(fix === undefined ? {} : { fix }) });

/** One warning per regex match; `build` returns the fix (or undefined), or null to skip the match. */
function eachMatch(text: string, pattern: RegExp, rule: StyleRule, build: (match: RegExpMatchArray) => { message: string; fix?: string } | null) {
  const found: StyleWarning[] = [];
  for (const match of text.matchAll(pattern)) {
    const result = build(match);
    if (result) found.push(warning(rule, result.message, match.index!, match[0], result.fix));
  }
  return found;
}

const sameCase = (original: string, replacement: string) => {
  if (original === original.toUpperCase()) return replacement.toUpperCase();
  return original[0] === original[0].toUpperCase() ? replacement[0].toUpperCase() + replacement.slice(1) : replacement;
};

function monthNumber(name: string) {
  return monthNames.findIndex((month) => month.toLowerCase().startsWith(name.toLowerCase().slice(0, 3))) + 1;
}

/** "15 April 2025", or null when the day, month or year can't be a real date. */
export function formatDate(year: number, month: number, day: number) {
  if (month < 1 || month > 12 || day < 1) return null;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day > daysInMonth ? null : `${day} ${monthNames[month - 1]} ${year}`;
}

const fullYear = (year: string) => (year.length === 2 ? centuryOffset + Number(year) : Number(year));

function dateWarnings(text: string) {
  const fixDate = (match: RegExpMatchArray, year: number, month: number, day: number) => {
    const fix = formatDate(year, month, day);
    return fix === match[0] ? null : { message: messages.dateFormat, ...(fix ? { fix } : {}) };
  };
  return [
    ...eachMatch(text, slashDatePattern, "dateFormat", (m) => fixDate(m, fullYear(m[3]), Number(m[2]), Number(m[1]))),
    ...eachMatch(text, isoDatePattern, "dateFormat", (m) => fixDate(m, Number(m[1]), Number(m[2]), Number(m[3]))),
    ...eachMatch(text, monthFirstPattern, "dateFormat", (m) => fixDate(m, Number(m[3]), monthNumber(m[1]), Number(m[2]))),
    ...eachMatch(text, dayFirstPattern, "dateFormat", (m) => fixDate(m, Number(m[3]), monthNumber(m[2]), Number(m[1]))),
  ];
}

/** The 12-hour form of a time; null when it needs AM or PM and has none. */
export function formatTime(hourText: string, minutes: string, meridiem?: string) {
  const hour = Number(hourText);
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    const pm = meridiem.toLowerCase().startsWith("p");
    if (hour === 12 && minutes === "00") return pm ? "Noon" : "Midnight";
    return `${hour}:${minutes} ${pm ? "PM" : "AM"}`;
  }
  if (hour > 23) return null;
  if (minutes === "00" && (hour === 0 || hour === 12)) return hour === 0 ? "Midnight" : "Noon";
  if (hour === 0) return `12:${minutes} AM`;
  if (hour > 12) return `${hour - 12}:${minutes} PM`;
  // A leading zero (09:30) means the 24-hour clock, so it's morning.
  if (hourText.length === 2 && hourText.startsWith("0")) return `${hour}:${minutes} AM`;
  return null;
}

function timeWarnings(text: string) {
  return eachMatch(text, timePattern, "timeFormat", (m) => {
    if (Number(m[1]) > 23) return null;
    const fix = formatTime(m[1], m[2], m[3]);
    if (fix === m[0]) return null;
    return fix ? { message: messages.timeFormat, fix } : { message: messages.timeNeedsMeridiem };
  });
}

/** The amount in AED, or null when the digits aren't a number. */
export function parseAmount(digits: string, scale?: string) {
  const value = Number(digits.replace(/,/g, ""));
  if (!Number.isFinite(value)) return null;
  const multiplier = scale?.toLowerCase() === "k" ? thousand : scale?.toLowerCase() === "m" ? million : 1;
  return Math.round(value * multiplier * 100) / 100;
}

export function formatAmount(value: number) {
  const decimals = Number.isInteger(value) ? 0 : 2;
  return `AED ${value.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals })}`;
}

function currencyWarnings(text: string) {
  const build = (m: RegExpMatchArray) => {
    const value = parseAmount(m[1], m[2]);
    if (value === null) return null;
    const fix = formatAmount(value);
    return fix === m[0] ? null : { message: messages.currencyFormat, fix };
  };
  return [...eachMatch(text, amountBeforePattern, "currencyFormat", build), ...eachMatch(text, amountAfterPattern, "currencyFormat", build)];
}

function phoneWarnings(text: string) {
  return eachMatch(text, phonePattern, "phoneFormat", ([, area, first, last]) => ({
    message: messages.phoneFormat,
    fix: area.length === 2 ? `+971 ${area} ${first}${last[0]} ${last.slice(1)}` : `+971 ${area} ${first} ${last}`,
  }));
}

function spellingWarnings(text: string) {
  return eachMatch(text, usSpellingPattern, "usSpelling", ([word]) => {
    const fix = sameCase(word, usToUk[word.toLowerCase()]);
    return { message: `"${word}" → "${fix}": write in British English.`, fix };
  });
}

/** An opening greeting or "thank you for contacting…": removed, and the next letter capitalised. */
function greetingWarnings(text: string) {
  const match = text.match(greetingPattern);
  if (!match || !/\p{L}/u.test(match[0])) return [];
  const next = text.slice(match[0].length, match[0].length + 1);
  return [warning("greeting", messages.greeting, 0, match[0] + next, next.toUpperCase())];
}

function signOffWarnings(text: string) {
  for (const pattern of signOffPatterns) {
    const match = text.match(pattern);
    if (match && match.index! > 0) return [warning("signOff", messages.signOff, match.index!, match[0], "")];
  }
  return [];
}

function toneWarnings(text: string) {
  return [
    ...eachMatch(text, formalPattern, "formalPhrase", ([phrase]) => ({ message: `"${phrase}" is formal. Use simple, direct wording.` })),
    ...passivePatterns.flatMap((pattern) => eachMatch(text, pattern, "passiveVoice", () => ({ message: messages.passiveVoice }))),
    ...eachMatch(text, thirdPersonPattern, "thirdPerson", () => ({ message: messages.thirdPerson })),
    ...eachMatch(text, redirectPattern, "channelRedirect", () => ({ message: messages.channelRedirect })),
    ...eachMatch(text, capsPattern, "allCaps", () => ({ message: messages.allCaps })),
  ];
}

function capitalWarnings(text: string) {
  const starts = [...text.matchAll(sentenceStartPattern)].map((match) => {
    const start = match.index! + match[0].length - 1;
    return warning("sentenceStart", messages.sentenceStart, start, match[1], match[1].toUpperCase());
  });
  return [...starts, ...eachMatch(text, lowercaseIPattern, "lowercaseI", () => ({ message: messages.lowercaseI, fix: "I" }))];
}

function isMostlyArabic(text: string) {
  const arabic = text.match(/\p{Script=Arabic}/gu)?.length ?? 0;
  const latin = text.match(/[A-Za-z]/g)?.length ?? 0;
  return arabic > 0 && arabic / (arabic + latin) > arabicShare;
}

/** Spans no rule looks inside: links and masking tokens such as [PHONE]. */
function protectedSpans(text: string) {
  return [...text.matchAll(linkPattern), ...text.matchAll(tokenPattern)].map((match) => [match.index!, match.index! + match[0].length]);
}

/** Every guideline breach found in `text`, in order. Arabic text gets none. */
export function checkResolution(text: string): StyleWarning[] {
  if (!text.trim() || isMostlyArabic(text)) return [];
  const skip = protectedSpans(text);
  const found = [
    ...greetingWarnings(text), ...signOffWarnings(text), ...toneWarnings(text), ...spellingWarnings(text),
    ...dateWarnings(text), ...timeWarnings(text), ...currencyWarnings(text), ...phoneWarnings(text), ...capitalWarnings(text),
  ];
  return found
    .filter(({ start, end }) => !skip.some(([from, to]) => start < to && end > from))
    .sort((a, b) => a.start - b.start || a.rule.localeCompare(b.rule));
}

/** `text` with one warning's fix applied; unchanged when there's no fix or the text no longer holds what was found. */
export function applyStyleFix(text: string, found: StyleWarning) {
  if (found.fix === undefined || text.slice(found.start, found.end) !== found.found) return text;
  return text.slice(0, found.start) + found.fix + text.slice(found.end);
}
