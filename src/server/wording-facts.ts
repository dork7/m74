// The checkable facts in a piece of resolution text: links, masking tokens, references, dates, times,
// amounts and other numbers, each normalised so a reworded fact ("15/04/2025" → "15 April 2025") still
// matches. Suggested wording may only use facts that are already in the agent's draft.
import { formatAmount, formatDate, formatTime, parseAmount } from "../resolution-style.ts";

const monthPattern = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;
const months = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const centuryOffset = 2000;

type Extractor = [RegExp, (match: RegExpMatchArray) => string];

const monthNumber = (name: string) => months.indexOf(name.slice(0, 3).toLowerCase()) + 1;
const dateFact = (year: number, month: number, day: number, written: string) =>
  `date:${formatDate(year, month, day) ?? written.toLowerCase()}`;

// Order matters: each extractor blanks what it matched, so later ones (plain numbers) don't see it again.
const extractors: Extractor[] = [
  [/\bhttps?:\/\/[^\s]+|\bwww\.[^\s]+/gi, ([link]) => `link:${link.replace(/[.,;:!?)\]]+$/, "").replace(/^https?:\/\//i, "").toLowerCase()}`],
  [/\[[A-Z_]+\]/g, ([token]) => `token:${token}`],
  [/\bAED\s*(\d[\d,]*(?:\.\d+)?)\s*([km])?(?![\p{L}\p{N}])/giu, (m) => `amount:${amountKey(m[1], m[2])}`],
  [/(?<![\p{L}\p{N}.,])(\d[\d,]*(?:\.\d+)?)\s*([km])?\s*(?:AED|dirhams?|dhs?)\b/giu, (m) => `amount:${amountKey(m[1], m[2])}`],
  [/\b[A-Z]{2,8}-?\d{4,}\b/gi, ([reference]) => `reference:${reference.toUpperCase().replace("-", "")}`],
  [/(?<![\p{N}/.-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\p{N}/-])/gu,
    (m) => dateFact(m[3].length === 2 ? centuryOffset + Number(m[3]) : Number(m[3]), Number(m[2]), Number(m[1]), m[0])],
  [/(?<![\p{N}/.-])(\d{4})-(\d{1,2})-(\d{1,2})(?![\p{N}/-])/gu, (m) => dateFact(Number(m[1]), Number(m[2]), Number(m[3]), m[0])],
  [new RegExp(String.raw`\b(${monthPattern})\.?\s+(\d{1,2})(?:st|nd|rd|th)?,?\s+(\d{4})\b`, "gi"), (m) => dateFact(Number(m[3]), monthNumber(m[1]), Number(m[2]), m[0])],
  [new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(${monthPattern})\.?,?\s+(\d{4})\b`, "gi"), (m) => dateFact(Number(m[3]), monthNumber(m[2]), Number(m[1]), m[0])],
  [/(?<![\p{N}:.])(\d{1,2}):([0-5]\d)(?:\s?(am|pm|a\.m\.|p\.m\.))?(?![\p{N}:])/giu, (m) => `time:${clockTime(m[1], m[2], m[3])}`],
  [/\b(?:midnight|noon)\b/gi, ([word]) => `time:${word.toLowerCase() === "noon" ? "12:00" : "00:00"}`],
  [/\d[\d,]*(?:\.\d+)?/g, ([number]) => `number:${number.replace(/,/g, "")}`],
];

/** A time as 24-hour "HH:MM" when it's known, else as written without AM/PM ("10:30" stays ambiguous). */
function clockTime(hour: string, minutes: string, meridiem?: string) {
  const twelveHour = formatTime(hour, minutes, meridiem);
  const pad = (value: number) => String(value).padStart(2, "0");
  if (!twelveHour) return `${pad(Number(hour))}:${minutes}`;
  if (twelveHour === "Midnight" || twelveHour === "Noon") return twelveHour === "Noon" ? "12:00" : "00:00";
  const [clock, half] = twelveHour.split(" ");
  const [h, m] = clock.split(":").map(Number);
  return `${pad((h % 12) + (half === "PM" ? 12 : 0))}:${pad(m)}`;
}

const amountKey = (digits: string, scale?: string) => {
  const value = parseAmount(digits, scale);
  return value === null ? digits : formatAmount(value);
};

/** Every checkable fact in `text`, normalised. */
export function wordingFacts(text: string) {
  const facts = new Set<string>();
  let remaining = text.normalize("NFC");
  for (const [pattern, fact] of extractors) {
    remaining = remaining.replace(pattern, (...args) => {
      facts.add(fact(args.slice(0, -2) as unknown as RegExpMatchArray));
      return " ";
    });
  }
  return facts;
}

/** Facts in `suggestion` that `draft` doesn't have: details a model added. */
export function addedFacts(draft: string, suggestion: string) {
  const known = wordingFacts(draft);
  return [...wordingFacts(suggestion)].filter((fact) => !known.has(fact));
}
