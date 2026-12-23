// Finds rule sentences with a date or time condition. Such conditions are blocked for now (owner decision, 2026-12-22):
// every way of reading their wording into steps was found to get some days wrong. Code decides this from the rule's own
// words, whatever the local model returns, and the sentence is listed for the agent instead of being translated. This
// is one of three layers: steps on a time field are refused (isTimeField), and anything the model lists stays listed.
import { readQuotes } from "./rule-quotes.ts";

// Words about expiry, validity, a start or an end, and units of time.
const englishTime = new RegExp([
  String.raw`\b(?:expir\w*|exp|valid\w*|invalid\w*|laps(?:e|es|ed|ing)|elaps\w*|outdated|stale|aged?|overdue|deadlines?|dated?|dates)\b|\bdue\b(?!\s+to\b)`,
  String.raw`\b(?:ran|run|runs|running) out\b|\b(?:end|ends|ended|start|starts|started|starting|begin|begins|began|begun|beginning)\b`,
  String.raw`\b(?:issued|reissued|issuance|renewed on|active|inactive|current|currently|ongoing|now|anymore|no longer|any longer|still|yet|already)\b`,
  String.raw`\b(?:minute|hour|day|night|week|fortnight|month|quarter|year|decade|period)s?\b|\btime\b|\b(?:hrs?|mins?|secs?|wks?|mos?|yrs?)\b`,
  String.raw`\b(?:daily|weekly|monthly|quarterly|yearly|annual(?:ly)?|q[1-4]|h[12])\b`,
  String.raw`\b(?:today|tonight|tomorrow|yesterday|morning|afternoon|evening|noon|midnight|weekend|weekday)s?\b`,
  String.raw`\b(?:recent(?:ly)?|newly|brand new|fresh|a while|awhile|long time|soon|late|lately|later|latest|early|earlier|earliest|past|upcoming|coming|next|last|previous|former|old|older|ago|since|until|till|before|after|within|prior|anniversary)\b`,
  String.raw`\b(?:january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b`,
  String.raw`\b(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|ramadan|eid|hijri|muharram|shawwal)\b`,
  // A number with a unit (48h, 30d, 2wks), a day and month (5/3, 05.03, 2026-03-05), an ordinal (1st) or a year.
  String.raw`\d\s*(?:d|h|w|m|y|yo|hr|hrs|min|mins|wk|wks|mo|mos|yr|yrs)\b|\d{1,4}\s*[-/.]\s*\d{1,2}\b|\b\d{1,2}(?:st|nd|rd|th)\b|\b(?:19|20)\d{2}\b`,
].join("|"), "i");
// "may" is also a verb ("the customer may ask"), so it counts as a month only next to a number.
const mayAsVerb = /(?<!\d\s*)\bmay\b(?!\s*\d)/gi;

// Arabic, at the start of a word or after و ف ب ل ك and ال: expiry and validity, a start or end, units of time (with
// duals such as سنتان and ساعتان), today, tomorrow and yesterday, past and coming, now and current, before, after,
// within, since and until, morning and evening, late and early, passed (مضى), recent, months and Ramadan, date,
// appointment, period and issue.
const arabicStems = [
  "انته", "ينته", "تنته", "منته", "نهاي", "انقض", "ينقض", "تنقض", "منقض", "صلاحي", "صالح", "ساري", "سريان", "فعال", "نشط",
  "بدأ", "يبدأ", "تبدأ", "بداي", "صدر", "إصدار", "اصدار", "يوم", "أيام", "ايام", "أسبوع", "اسبوع", "أسابيع", "اسابيع",
  "شهر", "أشهر", "اشهر", "شهور", "سنة", "سنه", "سنت", "سنين", "سنوات", "عام", "أعوام", "اعوام", "ساعة", "ساعت", "ساعات",
  "دقيقة", "دقيقت", "دقائق", "ربع", "غدا", "أمس", "امس", "الآن", "الان", "حالي", "حاليا", "ماض", "سابق", "قادم",
  "مقبل", "لاحق", "قبل", "بعد", "خلال", "منذ", "حتى", "صباح", "مساء", "ليل", "متأخر", "متاخر", "تأخر", "مبكر", "قديم",
  "مضى", "مضت", "مضي", "يمضي", "تمضي", "حديث", "رمضان", "يناير", "فبراير", "مارس", "أبريل", "ابريل", "مايو", "يونيو",
  "يوليو", "أغسطس", "اغسطس", "سبتمبر", "أكتوبر", "اكتوبر", "نوفمبر", "ديسمبر", "محرم", "شعبان", "شوال", "هجري", "تاريخ", "موعد", "مدة", "مده", "فترة", "فتره", "مهلة", "مهله", "وقت", "زمن", "مؤخر", "قريبا", "لا يزال", "ما زال", "مازال",
];
const arabicTime = new RegExp(`(?<!\\p{L})(?:[وفبلك]?(?:ال)?|لل)?(?:${arabicStems.join("|")})`, "u");
// Short vowels and the shadda don't change a word.
const arabicMarks = /[ً-ٰٟ]/g;
// Arabic-Indic and Persian digits, and the Arabic date separator, read as ASCII so "٠٥/٠٣/٢٠٢٦" is a date.
const easternDigits = /[٠-٩۰-۹]/g;
// Both ranges start at a code point ending in 0, so the low four bits are the digit.
const westernDigit = (digit: string) => String(digit.charCodeAt(0) & 0xF);

/** A sentence without its quoted replies, whose words are what to say rather than when. Unpaired quotes hide nothing. */
export function unquoted(text: string): string {
  const { spans, isUnclear } = readQuotes(text);
  return isUnclear ? text : spans.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text);
}

/** Whether words state a date or time, in English or Arabic, with any digits. Quoted replies are not left out here. */
export function wordsStateTime(words: string): boolean {
  const plain = words.replace(arabicMarks, "").replace(easternDigits, westernDigit).replace(/[٫؍]/g, "/").replace(/[’‘]/g, "'");
  return englishTime.test(plain.replace(mayAsVerb, " ")) || arabicTime.test(plain);
}

/** Whether the words outside a sentence's quoted replies state a date or time. */
export const statesDateOrTime = (sentence: string): boolean => wordsStateTime(unquoted(sentence));

/** The sentences with a date or time condition, in order. */
export const dateSentences = (sentences: readonly string[]): string[] => [...new Set(sentences.filter(statesDateOrTime))];
