// Finds rule sentences with a date or time condition. Such conditions are blocked for now (owner decision, 2026-12-22):
// every way of reading their wording into steps was found to get some days wrong. Code decides this from the rule's own
// words, whatever the local model returns, and the sentence is listed for the agent instead of being translated. This
// is one of three layers: steps that compare a time field or a date-like value are refused (isDateCondition), and
// anything the model lists stays listed.
//
// Only a sentence's condition is read, not its reply: in "If no card is found, tell the customer to apply now", "now" is
// part of what to say. Words are matched whole (Arabic with its attached prefixes and pronoun endings), and a bare
// number counts only in a date or time shape, so a fee of ١٥٠٫٥٠ or a service ID of 2020 is not a date.
import { readQuotes } from "./rule-quotes.ts";

// ---- Normalising ---------------------------------------------------------------------------

// Short vowels, the shadda and the tatweel don't change a word.
const arabicMarks = /[ً-ٰٟـ]/g;
// Arabic-Indic and Persian digits read as ASCII. Both ranges start at a code point ending in 0, so the low four bits
// are the digit.
const easternDigits = /[٠-٩۰-۹]/g;
const westernDigit = (digit: string) => String(digit.charCodeAt(0) & 0xF);

/**
 * Text with ASCII digits, the Arabic decimal point as ".", and Arabic letters in one spelling: no marks, every alef as
 * ا, ى as ي and ة as ه, because writers use these forms interchangeably.
 */
function normalise(text: string): string {
  return text.replace(arabicMarks, "").replace(easternDigits, westernDigit).replace(/٫/g, ".").replace(/٬/g, ",")
    .replace(/؍/g, "/").replace(/[’‘]/g, "'").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
}

// ---- Condition and reply -------------------------------------------------------------------

const englishReplyVerb = /^\s*(?:(?:please|then|and|just|politely|kindly|also)\s+)*(?:tell|reply|respond|say|answer|ask|explain|advise|inform|direct|refer|send|write|apologi[sz]e|escalate|offer|suggest|guide|remind|let|show|give|provide)\b/i;
const arabicReplyVerbs = new Set([
  "قل", "قولي", "قولوا", "رد", "ردي", "ردوا", "اجب", "اجيبي", "اكتب", "اكتبي", "ارسل", "ارسلي", "اخبر", "اخبري", "ابلغ",
  "ابلغي", "بلغ", "اطلب", "اطلبي", "وجه", "وجهي", "اشرح", "اشرحي", "انصح", "انصحي", "اعتذر", "اعتذري", "ذكر", "اعط", "اعطي",
  "اقترح", "ساعد", "اعلم", "ارشد", "ارشدي",
]);
// A reply that sets a condition of its own ("tell them to renew if it expired") is read as part of the condition.
const conditionWords = /\b(?:if|when|whenever|unless|once|provided|in case|as long as)\b|(?<!\p{L})[وف]?(?:اذا|عندما|لو|حين|حينما|طالما|متي|ما لم)(?!\p{L})/iu;
const clauseBreak = /[,،;:]|\bthen\b/giu;

function startsWithArabicReplyVerb(text: string): boolean {
  const first = text.trim().split(/[^\p{L}]+/u)[0] ?? "";
  return [first, first.replace(/^[وف]/u, "")].some((word) =>
    arabicReplyVerbs.has(word) || pronounEndings.some((ending) => word.endsWith(ending) && arabicReplyVerbs.has(word.slice(0, -ending.length))));
}

/** The part of a sentence that states when, before a clause that starts with a reply verb. The whole sentence otherwise. */
export function conditionPart(sentence: string): string {
  const text = normalise(sentence);
  for (const match of text.matchAll(clauseBreak)) {
    const reply = text.slice(match.index + match[0].length);
    if (englishReplyVerb.test(reply) || startsWithArabicReplyVerb(reply)) return conditionWords.test(reply) ? text : text.slice(0, match.index);
  }
  return text;
}

// ---- English words -------------------------------------------------------------------------

const englishWordList = [
  // Expiry, validity and ends.
  String.raw`expir\w*|exp|valid\w*|invalid\w*|laps(?:e|es|ed|ing)|elaps\w*|outdated|stale|overdue|deadlines?|dated?|dates`,
  String.raw`(?:ran|run|runs|running) out|finish(?:ed|es)?|terminat\w*|conclud\w*|cut-?offs?|window|term|nearing|approaching`,
  String.raw`end|ends|ended|start|starts|started|starting|begin|begins|began|begun|beginning|issued|reissued|issuance|renewed on`,
  String.raw`current|currently|ongoing|now|anymore|no longer|any longer|forever|cycle|age|aged|ages|sell-by`,
  // Units of time and calendar words.
  String.raw`(?:minute|hour|day|night|week|fortnight|month|quarter|year|decade|period|season)s?|time|hrs?|mins?|secs?|wks?|mos?|yrs?`,
  String.raw`daily|weekly|monthly|quarterly|yearly|annual(?:ly)?|q[1-4]|h[12]|fy\s*'?\d{2,4}|eod|eow|eom`,
  String.raw`(?:today|tonight|tomorrow|yesterday|morning|afternoon|evening|noon|midnight|weekend|weekday)s?|winter|summer|spring|autumn`,
  String.raw`recent(?:ly)?|newly|brand new|fresh|(?:a|long) while|awhile|long time|soon|late|lately|later|latest|early|earlier|earliest`,
  String.raw`past|upcoming|coming|next|last|previous|former|old|older|ago|since|until|till|before|after|within|prior|anniversary`,
  String.raw`january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec`,
  String.raw`monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri|ramadan|hijri|muharram|shawwal`,
  String.raw`(?:this|tomorrow|today|in the)\s+(?:am|pm)|(?:nineteen|twenty)[\s-]+(?:hundred|oh|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)`,
];
const englishWords = new RegExp(String.raw`\b(?:${englishWordList.join("|")})\b|\bdue\b(?!\s+to\b)`, "i");
// "may" is also a verb ("the customer may ask"), so it is a month only next to a number. "Eid" is the holiday, "EID"
// the Emirates ID.
const mayMonth = /\d\s*may\b|\bmay\s*\d/i;
const eidHoliday = /\b(?:Eid|eid)\b/;

// ---- Numbers -------------------------------------------------------------------------------

const yearContext = String.raw`(?:\b(?:in|from|since|before|after|until|till|by|of|during|year|on|pre|post)[\s-]+|(?<!\p{L})(?:عام|سنه|منذ|قبل|بعد|في|من|حتي)\s+)`;
const numberShapes = new RegExp([
  String.raw`\b\d{1,2}:\d{2}\b`, // a time, 23:59
  String.raw`\b\d{4}-\d{1,2}-\d{1,2}`, // 2026-03-05
  String.raw`\b\d{1,2}\s*/\s*\d{1,2}(?:\s*/\s*\d{2,4})?\b|\b\d{1,2}[-.]\d{1,2}[-.]\d{2,4}\b`, // 5/3, 05/03/2026, 05.03.2026
  String.raw`\d\s*-?\s*(?:d|h|w|m|y|yo|hr|hrs|min|mins|wk|wks|mo|mos|yr|yrs|am|pm|a\.m\.|p\.m\.)(?![\p{L}])`, // 48h, 30d, 9am
  String.raw`\d\s*س(?!\p{L})`, // ٤٨ س, 48 hours
  String.raw`\b\d{1,2}(?:st|nd|rd|th)\b`, // the 5th
  String.raw`(?:19|20|1[34])\d{2}\s*(?:ه|ah|h|ad|ce)(?!\p{L})`, // 1447هـ, 1447 AH
  String.raw`${yearContext}(?:19|20|14)\d{2}\b`, // in 2019, from 2019, pre-2020, عام 2025
].join("|"), "iu");
// A card or permit "past thirty" or "تجاوزت ثلاثين", with no counted noun, is its age.
const numberWords = String.raw`\d+|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|عشر\S*|عشرين|ثلاثين|اربعين|خمسين|ستين|سبعين|ثمانين|تسعين|مائه|مئه|مائتين`;
const bareAge = new RegExp(String.raw`(?:exceed\w*|over|passed|past|surpass\w*|تجاوز\S*|تعدي\S*|تعدت|فاق\S*)(?:\s+\S+){0,2}?\s+(?:${numberWords})(?=\s*(?:[^\s\p{L}\d]|$))`, "iu");
const counted = /\b(?:number|count|times)\b|(?<!\p{L})(?:عدد|مرات)(?!\p{L})/iu;

// ---- Arabic words --------------------------------------------------------------------------

// Pronoun endings, such as مدته (its period) from مدة.
const pronounEndings = ["هما", "هم", "هن", "ها", "كما", "كم", "كن", "نا", "ه", "ك", "ي"];
const arabicWordList = [
  // Expiry, validity, ending, running out, issue and start.
  "انتهى", "انتهت", "انتهاء", "ينتهي", "تنتهي", "منتهي", "منتهية", "نهاية", "انقضى", "انقضت", "انقضاء", "ينقضي", "تنقضي",
  "منقضي", "منقضية", "صلاحية", "صالح", "صالحة", "ساري", "سارية", "سريان", "خلص", "خلصت", "نفد", "نفدت", "نفاد", "ينفد",
  "فات", "فوات", "يفوت", "بائت", "بائتة", "بائتا", "بالي", "بالية", "بدأ", "بدأت", "يبدأ", "تبدأ", "بداية", "صدر", "صدرت",
  "يصدر", "تصدر", "إصدار", "عمر", "مضى", "مضت", "مضي", "يمضي", "تمضي",
  // Units of time, with duals and plurals.
  "يوم", "يوما", "أيام", "يومين", "يومان", "أسبوع", "أسابيع", "أسبوعين", "أسبوعان", "شهر", "أشهر", "شهور", "شهرين", "شهران",
  "سنة", "سنتين", "سنتان", "سنوات", "سنين", "عام", "أعوام", "عامين", "عامان", "ساعة", "ساعات", "ساعتين", "ساعتان", "دقيقة",
  "دقائق", "دقيقتين", "دقيقتان", "ربع",
  // Relative time.
  "غدا", "أمس", "الآن", "حاليا", "حالي", "حالية", "ماض", "ماضي", "ماضية", "سابق", "سابقة", "سابقا", "قادم", "قادمة", "مقبل",
  "مقبلة", "لاحق", "لاحقا", "قبل", "قبيل", "بعد", "خلال", "منذ", "حتى", "صباح", "صباحا", "مساء", "ليل", "ليلا", "ليلة",
  "متأخر", "متأخرة", "تأخر", "تأخير", "مبكر", "مبكرا", "قديم", "قديمة", "أقدم", "حديث", "حديثة", "مؤخرا", "مؤخر", "قريبا",
  "عشية",
  // Dates, periods and the calendar.
  "تاريخ", "موعد", "مدة", "فترة", "مهلة", "وقت", "زمن", "أوان", "عيد", "رمضان", "شتاء", "صيف", "ربيع", "خريف", "هجري",
  "هجرية", "يناير", "فبراير", "مارس", "أبريل", "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر",
  "محرم", "شعبان", "شوال",
];
const arabicWords = new Set(arabicWordList.map(normalise));
// Words that only look like time words with a prefix or ending: for the benefit of, far, public, by means of, for.
const arabicNotTime = new Set(["لصالح", "بعيد", "بعيدا", "بعيده", "عامه", "العامه", "لاجل"]);
const arabicNotTimePhrases = /(?<!\p{L})(?:من خلال|من اجل)(?!\p{L})/gu;
const arabicPhrases = /(?<!\p{L})(?:لا يزال|لا تزال|ما زال|ما زالت|مازال|مازالت|لم يعد|لم تعد|علي وشك|قارب علي|مر علي|مرت علي)(?!\p{L})/u;

/** A word without the conjunctions و and ف, the prepositions ب ل and ك, and the article ال, in every combination. */
function withoutPrefixes(word: string): string[] {
  const forms = new Set([word]);
  for (const form of [...forms]) if (/^[وف]../u.test(form)) forms.add(form.slice(1));
  for (const form of [...forms]) if (/^[بلك]../u.test(form)) forms.add(form.slice(1));
  for (const form of [...forms]) if (/^(?:ال|لل)../u.test(form)) forms.add(form.slice(2));
  return [...forms];
}

/** Whether a form is a time word, or one with a pronoun ending (مدته, its period, from مدة). */
function isTimeForm(form: string): boolean {
  if (arabicWords.has(form)) return true;
  return pronounEndings.some((ending) => {
    if (!form.endsWith(ending)) return false;
    const stem = form.slice(0, -ending.length);
    return arabicWords.has(stem) || (stem.endsWith("ت") && arabicWords.has(`${stem.slice(0, -1)}ه`)) || stem === "اجل";
  });
}

/** Whether a whole Arabic word is a time word, prefixes and endings included. "أجل" counts only as الأجل or أجله. */
function isArabicTimeWord(word: string): boolean {
  if (arabicNotTime.has(word)) return false;
  return withoutPrefixes(word).some((form) => isTimeForm(form) || (form === "اجل" && /(?:ال|لل)اجل$/u.test(word)));
}

function statesArabicTime(text: string): boolean {
  const words = text.replace(arabicNotTimePhrases, " ");
  return arabicPhrases.test(words) || (words.match(/\p{Script=Arabic}+/gu) ?? []).some(isArabicTimeWord);
}

// ---- Sentences -----------------------------------------------------------------------------

/** A sentence without its quoted replies, whose words are what to say rather than when. Unpaired quotes hide nothing. */
export function unquoted(text: string): string {
  const { spans, isUnclear } = readQuotes(text);
  return isUnclear ? text : spans.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text);
}

/** Whether words state a date or time, in English or Arabic, with any digits. All the words are read, replies too. */
export function wordsStateTime(words: string): boolean {
  const text = normalise(words);
  const english = text.replace(/\bmay\b/gi, (word) => (mayMonth.test(text) ? word : " "));
  return englishWords.test(english) || eidHoliday.test(text) || numberShapes.test(text) ||
    (bareAge.test(text) && !counted.test(text)) || statesArabicTime(text);
}

/** Whether the condition of a sentence, outside its quoted replies, states a date or time. */
export const statesDateOrTime = (sentence: string): boolean => wordsStateTime(conditionPart(unquoted(sentence)));

/** The sentences with a date or time condition, in order. */
export const dateSentences = (sentences: readonly string[]): string[] => [...new Set(sentences.filter(statesDateOrTime))];
