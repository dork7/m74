// Finds rule sentences with a date or time condition. Such conditions are blocked for now (owner decision, 2026-12-22):
// every way of reading their wording into steps was found to get some days wrong. Code decides this from the rule's own
// words, whatever the local model returns, and the sentence is listed for the agent instead of being translated.
import { readQuotes } from "./rule-quotes.ts";

// Expiry and validity, units of time, time words, and words that place one thing before or after another.
const englishTime = new RegExp([
  String.raw`\b(?:expir\w*|valid\w*|invalid\w*|lapse[ds]?|overdue|deadlines?|dated?|dates)\b|\bdue\b(?!\s+to\b)`,
  String.raw`\b(?:minute|hour|day|week|fortnight|month|year|decade)s?\b`,
  String.raw`\b(?:daily|weekly|monthly|yearly|annual(?:ly)?)\b`,
  String.raw`\b(?:today|tonight|tomorrow|yesterday|recent(?:ly)?|soon|lately|ago|since|until|till|before|after|within|prior|earlier|later|period|anniversary)\b`,
  String.raw`\b(?:january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b`,
  String.raw`\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekends?|weekdays?)\b`,
  // A fixed date or a year: 2026-03-05, 05/03/2026, 1st, 2026.
  String.raw`\d{1,4}\s*[-/.]\s*\d{1,2}\s*[-/.]\s*\d{1,4}|\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:19|20)\d{2}\b`,
].join("|"), "i");
// Arabic, at the start of a word or after و ف ب ل ك and ال: expiry and validity, units of time, today, tomorrow and
// yesterday, before, after, within, since and until, date, appointment and period.
const arabicStems = [
  "انته", "ينته", "تنته", "منته", "صلاحي", "صالح", "سريان", "يوم", "أيام", "ايام", "أسبوع", "اسبوع", "أسابيع", "اسابيع",
  "شهر", "أشهر", "اشهر", "شهور", "سنة", "سنه", "سنوات", "عام", "أعوام", "اعوام", "ساعة", "ساعات", "دقيقة", "دقائق",
  "غدا", "أمس", "امس", "قبل", "بعد", "خلال", "منذ", "حتى", "تاريخ", "موعد", "مدة", "مده", "فترة", "فتره", "مؤخر", "قريبا",
];
const arabicTime = new RegExp(`(?<!\\p{L})(?:[وفبلك]?(?:ال)?|لل)?(?:${arabicStems.join("|")})`, "u");
// Short vowels and the shadda don't change a word.
const arabicMarks = /[ً-ٰٟ]/g;

/** A sentence without its quoted replies, whose words are what to say rather than when. Unpaired quotes hide nothing. */
export function unquoted(text: string): string {
  const { spans, isUnclear } = readQuotes(text);
  return isUnclear ? text : spans.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text);
}

/** Whether the words outside a sentence's quoted replies state a date or time, in English or Arabic. */
export function statesDateOrTime(sentence: string): boolean {
  const words = unquoted(sentence);
  return englishTime.test(words) || arabicTime.test(words.replace(arabicMarks, ""));
}

/** The sentences with a date or time condition, in order. */
export const dateSentences = (sentences: readonly string[]): string[] => [...new Set(sentences.filter(statesDateOrTime))];
