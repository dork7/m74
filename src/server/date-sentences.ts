// Finds rule sentences with a date or time condition. Such conditions are blocked for now (owner decision, 2026-12-22):
// every way of reading their wording into steps was found to get some days wrong. Code decides this from the rule's own
// words, whatever the local model returns, and the sentence is listed for the agent instead of being translated. This
// is one of three layers: steps that compare a time field or a date-like value are refused (isDateCondition), and
// anything the model lists stays listed.
//
// A closed list of words can't tell "the permit has finished" (a date) from "the PoD status is Finished" (a status), or
// "before 1 May" from "paid before submitting". So each word is judged by the part it plays in its clause:
//   - Calendar and clock points (Thursday, Rajab, the holidays, 23:59, at dawn), lengths of time (3 weeks, أسبوعاً, a
//     good while back), and expiry or validity (expired, in force, ساري المفعول) are time conditions on their own.
//   - Words that only test a date when they describe a permit, card or request — ended, started, valid, old, current,
//     no longer, عمر, قديم — count only when that record is their subject or noun, not a status, plate, name or vehicle.
//   - Order and comparison words (before, after, next, last, previous, قبل, بعد, حتى, سابق) and names are never time on
//     their own: "before 1 May" is caught by "1 May", not by "before".
// Words are matched whole (Arabic with its attached prefixes and pronoun endings), and a bare number counts only in a
// date or time shape, so a fee of ١٥٠٫٥٠ or a service ID of 2020 is not a date. Quoted replies are never read; an
// unquoted reply is read too ("tell them to renew only cards older than a year"), except for words that say when to act
// ("tell the customer to apply now").
import { readQuotes } from "./rule-quotes.ts";

// ---- Normalising ---------------------------------------------------------------------------

// Short vowels, the shadda and the tatweel don't change a word.
const arabicMarks = /[\u064B-\u065F\u0670\u0640]/g;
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
    .replace(/؍/g, "/").replace(/[’‘`´]/g, "'").replace(/[أإآٱ]/g, "ا").replace(/ى/g, "ي").replace(/ة/g, "ه");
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
// Pronoun endings, such as مدته (its period) from مدة.
const pronounEndings = ["هما", "هم", "هن", "ها", "كما", "كم", "كن", "نا", "ه", "ك", "ي"];

function startsWithArabicReplyVerb(text: string): boolean {
  const first = text.trim().split(/[^\p{L}]+/u)[0] ?? "";
  return [first, first.replace(/^[وف]/u, "")].some((word) =>
    arabicReplyVerbs.has(word) || pronounEndings.some((ending) => word.endsWith(ending) && arabicReplyVerbs.has(word.slice(0, -ending.length))));
}

/** Where the reply of a sentence starts: the first clause that starts with a reply verb. The end when there is none. */
function replyStart(text: string): number {
  for (const match of text.matchAll(clauseBreak)) {
    const reply = text.slice(match.index + match[0].length);
    if (englishReplyVerb.test(reply) || startsWithArabicReplyVerb(reply)) return conditionWords.test(reply) ? text.length : match.index;
  }
  return text.length;
}

/** The part of a sentence that states when, before a clause that starts with a reply verb. The whole sentence otherwise. */
export function conditionPart(sentence: string): string {
  const text = normalise(sentence);
  return text.slice(0, replyStart(text));
}

/** The reply clauses after the condition part, normalised. Empty when the whole sentence is read as a condition. */
function replyPart(sentence: string): string {
  const text = normalise(sentence);
  return text.slice(replyStart(text));
}

// ---- Words that are time on their own: English ---------------------------------------------

const englishTimeList = [
  // Expiry and validity.
  String.raw`expir\w*|exp|laps(?:e|es|ed|ing)|elaps\w*|outdated|(?:pre|post|ante)dat(?:e|es|ed|ing)|stale|overdue|deadlines?|dated?|dates|sell-by|validity`,
  String.raw`(?:ran|run|runs|running) out|run(?:s|ning)? its course|ran its course|in (?:force|effect)|cut-?offs?|window`,
  String.raw`upcoming|anniversary|cycles?|forever|ago|yesteryear|bygone|olden`,
  // Lengths of time.
  String.raw`(?:minute|hour|day|night|week|fortnight|month|quarter|year|decade|century|period|season|sunset|sunrise)s?`,
  String.raw`hrs?|mins?|secs|wks?|mos|yrs?|years?-old|time ?(?:limit|frame|window|period)s?|timeframes?`,
  String.raw`(?:a|long|some|good|short|little) (?:while|time|spell)|awhile|for (?:ages|long|some time)|in ages`,
  String.raw`(?:waiting|waited|wait|pending|open|taken|taking|been|lasted|lasting) (?:for )?(?:too |so |very |that |this )?long`,
  String.raw`how long|too long|long ago|while back|way back|on time|in time|final stretch|last (?:leg|stretch|days?)`,
  String.raw`past (?:its|their) (?:prime|best)|in the past|the past|nowadays|these days|those days|at the time|of late`,
  // Calendar and clock points.
  String.raw`daily|weekly|monthly|quarterly|yearly|annual(?:ly)?|q[1-4]|h[12]|fy\s*'?\d{2,4}|eod|eow|eom|ytd|mtd`,
  String.raw`(?:today|tonight|tomorrow|yesterday|morning|afternoon|evening|noon|midday|midnight|dawn|dusk|daybreak|nightfall)s?`,
  String.raw`overnight|weekends?|weekdays?|winter|summer|spring|autumn|fall season|holidays?|vacations?|new year'?s?|national day`,
  String.raw`christmas|easter|diwali|hajj|umrah|ramadan|hijri|muharram|safar|rajab|sha'?ban|shawwal|jumada|dhu(?:l)?[\s-]?(?:hijjah|hijja|qa'?dah|qadah)`,
  String.raw`january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec`,
  String.raw`monday|tuesday|wednesday|thursday|friday|saturday|sunday|mon|tues?|wed|thu(?:rs?)?|fri`,
  String.raw`nineties|eighties|seventies|sixties|noughties|twenties|thirties|\d0'?s`,
  String.raw`(?:this|tomorrow|today|in the)\s+(?:am|pm)|(?:nineteen|twenty)[\s-]+(?:hundred|oh|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)`,
  // Timing, recency and age that don't need a subject.
  String.raw`recent(?:ly)?|newly|lately|soon(?:-ish|ish)?|late|later|early|earlier|earliest|delay(?:s|ed)?`,
];
const englishTime = new RegExp(String.raw`(?<![\p{L}\d'])(?:${englishTimeList.join("|")})(?![\p{L}\d])|\bdue\b(?!\s+to\b)`, "iu");
// "may" is also a verb ("the customer may ask"), so it is a month only next to a number. "Eid" is the holiday, "EID"
// the Emirates ID.
const mayMonth = /\d\s*may\b|\bmay\s*\d/i;
const eidHoliday = /\b(?:Eid|eid)\b/;
// When a reply says to act ("tell them to renew now"), that is not a condition.
const whenToAct = /\b(?:right )?now\b|\bright away\b|\bimmediately\b|\bsoon\b|\blater\b|\btoday\b|(?<!\p{L})(?:الان|فورا|قريبا|لاحقا|اليوم)(?!\p{L})/giu;

// ---- Numbers -------------------------------------------------------------------------------

const yearContext = String.raw`(?:\b(?:in|from|since|before|after|until|till|by|of|during|year|on|pre|post|back|circa|around)[\s-]+|(?<!\p{L})(?:عام|سنه|منذ|قبل|بعد|في|من|حتي|موديل|طراز)\s+)`;
const numberShapes = new RegExp([
  String.raw`\b\d{1,2}:\d{2}\b`, // a time, 23:59
  String.raw`\b\d{4}-\d{1,2}-\d{1,2}`, // 2026-03-05
  String.raw`\b\d{1,2}\s*/\s*\d{1,2}(?:\s*/\s*\d{2,4})?\b|\b\d{1,2}[-.]\d{1,2}[-.]\d{2,4}\b`, // 5/3, 05/03/2026, 05.03.2026
  String.raw`\d\s*-?\s*(?:d|h|w|m|y|yo|hr|hrs|min|mins|wk|wks|mo|mos|yr|yrs|am|pm|a\.m\.|p\.m\.)(?![\p{L}])`, // 48h, 30d, 9am
  String.raw`\d\s*س(?!\p{L})`, // ٤٨ س, 48 hours
  String.raw`\b\d{1,2}(?:st|nd|rd|th)\b`, // the 5th
  String.raw`(?:19|20|1[34])\d{2}\s*(?:ه|ah|h|ad|ce)(?!\p{L})`, // 1447هـ, 1447 AH
  String.raw`${yearContext}(?:19|20|14)\d{2}\b`, // in 2019, from 2019, pre-2020, عام 2025
  String.raw`\b(?:19|20)\d{2}\s+(?:model|make|edition|vintage|registration|plates?)\b|(?<!\p{L})(?:موديل|طراز)\s*(?:19|20)\d{2}`, // a 2015 model
  String.raw`\b(?:a|an|the)\s+(?:19|20)\d{2}\s+(?:one|permit|card|licen[cs]e|vehicle|car|issue)\b`, // a 2019 permit
  String.raw`(?<![\p{L}\d])'\d{2}\b`, // back in '19
].join("|"), "iu");
// A card or permit "past thirty" or "تجاوزت ثلاثين", with no counted noun, is its age.
const numberWords = String.raw`\d+|ten|twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred|عشر\S*|عشرين|ثلاثين|اربعين|خمسين|ستين|سبعين|ثمانين|تسعين|مائه|مئه|مائتين`;
const bareAge = new RegExp(String.raw`(?:exceed\w*|over|passed|past|surpass\w*|تجاوز\S*|تعدي\S*|تعدت|فاق\S*)(?:\s+\S+){0,2}?\s+(?:${numberWords})(?=\s*(?:[^\s\p{L}\d]|$))`, "iu");
const counted = /\b(?:number|count|times)\b|(?<!\p{L})(?:عدد|مرات)(?!\p{L})/iu;

// ---- Words that are time on their own: Arabic ----------------------------------------------

const arabicTimeList = [
  // Expiry, validity and running out.
  "انتهى", "انتهت", "انتهاء", "ينتهي", "تنتهي", "منتهي", "منتهية", "نهاية", "انقضى", "انقضت", "انقضاء", "ينقضي", "تنقضي",
  "منقضي", "منقضية", "صلاحية", "ساري", "سارية", "سريان", "مفعول", "خلص", "خلصت", "نفد", "نفدت", "نفاد", "ينفد", "فات",
  "فوات", "يفوت", "بائت", "بائتة", "بالي", "بالية",
  // Units of time, with duals and plurals.
  "يوم", "أيام", "يومين", "يومان", "أسبوع", "أسابيع", "أسبوعين", "أسبوعان", "شهر", "أشهر", "شهور", "شهرين", "شهران", "سنة",
  "سنتين", "سنتان", "سنوات", "سنين", "عام", "أعوام", "عامين", "عامان", "ساعة", "ساعات", "ساعتين", "ساعتان", "دقيقة", "دقائق",
  "دقيقتين", "دقيقتان", "ربع", "قرن",
  // Points and timing.
  "غد", "غدا", "أمس", "صباح", "مساء", "ليل", "ليلة", "ليال", "فجر", "غروب", "شروق", "ضحى", "عشية", "قبيل",
  "منذ", "مؤخرا", "حديثا", "قريبا", "لاحقا", "مبكر", "مبكرة", "متأخر", "متأخرة", "تأخر", "تأخرت", "تأخير", "يتأخر",
  "تتأخر",
  // Dates, periods and the calendar.
  "تاريخ", "موعد", "مدة", "فترة", "مهلة", "وقت", "زمن", "أوان", "عيد", "أعياد", "رمضان", "شتاء", "صيف", "ربيع", "خريف",
  "هجري", "هجرية", "ميلادي", "ميلادية", "إجازة", "إجازات", "عطلة", "عطل", "ويكند", "يناير", "فبراير", "مارس", "أبريل",
  "مايو", "يونيو", "يوليو", "أغسطس", "سبتمبر", "أكتوبر", "نوفمبر", "ديسمبر", "كانون", "شباط", "آذار", "نيسان", "أيار",
  "حزيران", "تموز", "أيلول", "تشرين", "محرم", "رجب", "شعبان", "شوال", "جمادى",
];
const arabicTimeWords = new Set(arabicTimeList.map(normalise));
// Weekdays only with the article: أحد is also "someone", and الاثنين the number two.
const arabicWeekdays = new Set(["الاحد", "الاثنين", "الثلاثاء", "الاربعاء", "الخميس", "الجمعه", "السبت"]);
const arabicTimePhrases = /(?<!\p{L})(?:في الماضي|ذو الحجه|ذي الحجه|ذو القعده|ذي القعده|ربيع الاول|ربيع الثاني)(?!\p{L})/u;
// Words that only look like time words with a prefix or ending: far, public, by means of, for the sake of.
const arabicNotTime = new Set(["بعيد", "بعيدا", "بعيده", "عامه", "العامه", "لاجل"]);
const arabicNotTimePhrases = /(?<!\p{L})(?:من خلال|من اجل|عقد العمل|عقد الايجار)(?!\p{L})/gu;

/** A word without the conjunctions و and ف, the prepositions ب ل and ك, and the article ال, in every combination. */
function withoutPrefixes(word: string): string[] {
  const forms = new Set([word]);
  for (const form of [...forms]) if (/^[وف]../u.test(form)) forms.add(form.slice(1));
  for (const form of [...forms]) if (/^[بلك]../u.test(form)) forms.add(form.slice(1));
  for (const form of [...forms]) if (/^(?:ال|لل)../u.test(form)) forms.add(form.slice(2));
  return [...forms];
}

/** A form and its stem without the alef of tanween (شهراً, منتهياً, قديماً). */
const withoutTanween = (form: string): string[] => (form.length > 3 && form.endsWith("ا") ? [form, form.slice(0, -1)] : [form]);

/** Whether a form is in a word set, also with a pronoun ending (مدته, its period, from مدة) or tanween. */
function inWordSet(form: string, words: ReadonlySet<string>): boolean {
  if (withoutTanween(form).some((stem) => words.has(stem))) return true;
  return pronounEndings.some((ending) => {
    if (!form.endsWith(ending)) return false;
    const stem = form.slice(0, -ending.length);
    return words.has(stem) || (stem.endsWith("ت") && words.has(`${stem.slice(0, -1)}ه`));
  });
}

/** Whether a whole Arabic word is a time word on its own, prefixes and endings included. "أجل" counts only as الأجل or أجله. */
function isArabicTimeWord(word: string): boolean {
  if (arabicNotTime.has(word)) return false;
  if (withoutPrefixes(word).some((form) => arabicWeekdays.has(form))) return true;
  return withoutPrefixes(word).some((form) => inWordSet(form, arabicTimeWords) || (form === "اجل" && /(?:ال|لل)اجل$/u.test(word)) ||
    /^اجل(?:ه|ها)$/u.test(form));
}

// ---- Words that test a date only when they describe a record -------------------------------

// The records with dates: a permit, a card, a request. Their status, number, plate or owner is a field, not a date.
const englishRecords = /^(?:permits?|cards?|licen[cs]es?|registrations?|renewals?|requests?|applications?|documents?|certificates?|stickers?|pod|it|its|terms?|cycles?)$/;
const englishFields = /^(?:status(?:es)?|number|numbers|name|names|type|types|plates?|fees?|id|ids|owner|email|address|vehicles?|cars?|customers?|citizens?|holders?|approvers?|employees?|staff|supervisors?|agents?|steps?|region|phone|value|count|reason|result|amount|disability|code|service|services)$/;
// Verbs tested on their subject before them; adjectives and states on the record either side.
const englishRecordVerbs = /^(?:end|ends|ended|ending|finish|finishes|finished|finishing|terminat\w*|conclud\w*|start|starts|started|starting|begin|begins|began|begun|beginning|nearing|approaching|dies|died|dead)$/;
const englishRecordStates = /^(?:valid|invalid|current|old|older|oldest|aged?|fresh|anymore|longer|term|now|active)$/;
// Words between a record and its state that keep them together: "the permit has not been valid".
const englishLinks = /^(?:the|a|an|is|are|was|were|be|been|being|has|have|had|not|no|isn't|wasn't|hasn't|haven't|hadn't|aren't|doesn't|didn't|won't|still|already|yet|any|its|their|this|that|pod|getting|got|become|became|seems?|looks?|very|too|so|quite|good|so-called|already|now|of|for|to|in|on|at|really|fully|almost|nearly|just|never|ever|longer|more|less|than|active|considered|marked|deemed|regarded|as|about|going|set|soon)$/;

const arabicRecordList = ["تصريح", "تصاريح", "بطاقة", "بطاقات", "رخصة", "رخص", "طلب", "طلبات", "تجديد", "وثيقة", "تسجيل", "مستند", "ملصق", "شهادة"];
const arabicRecords = new Set(arabicRecordList.map(normalise));
const arabicFieldList = ["حالة", "رقم", "اسم", "نوع", "لوحة", "رسوم", "رسم", "مركبة", "سيارة", "عميل", "موظف", "مشرف", "هوية", "بريد", "عنوان", "مبلغ", "منطقة", "خطوة", "خدمة", "مالك"];
const arabicFields = new Set(arabicFieldList.map(normalise));
// Age, validity and start, which are dates only for a record: قديمة البطاقة is, الاسم عمر is not.
const arabicRecordWordList = ["صالح", "صالحة", "قديم", "قديمة", "أقدم", "حديث", "حديثة", "عمر", "بدأ", "بدأت", "يبدأ", "تبدأ", "بداية", "مضى", "مضت", "مضي", "يمضي", "تمضي", "مر", "مرت", "يمر", "تمر"];
const arabicRecordWords = new Set(arabicRecordWordList.map(normalise));
const recordWindow = 4;

const englishTokens = (clause: string): string[] => clause.toLowerCase().match(/[a-z0-9]+(?:['-][a-z0-9]+)*/g) ?? [];

function isEnglishRecordWord(tokens: readonly string[], index: number): boolean {
  const word = tokens[index];
  const next = tokens[index + 1];
  if (englishRecordVerbs.test(word)) return next !== "with" && hasRecord(tokens, index, -1, englishRecords, englishFields, englishLinks);
  if (!englishRecordStates.test(word)) return false;
  // "current" and "now" are times only as the state itself: "is no longer current", not "the current status"; "not
  // active now", not "is now cancelled". "longer" counts only in "no longer" and "any longer".
  if ((word === "current" || word === "now") && next !== undefined && !/^(?:and|or|but|anymore)$/.test(next)) return false;
  if (word === "longer" && !/^(?:no|any)$/.test(tokens[index - 1] ?? "")) return false;
  if (word === "active" && next !== "now") return false;
  return hasRecord(tokens, index, -1, englishRecords, englishFields, englishLinks) ||
    (!/^(?:now|anymore|longer|current)$/.test(word) && hasRecord(tokens, index, 1, englishRecords, englishFields, englishLinks));
}

/** Whether a record is the nearest noun from a word in one direction, with only linking words between. */
function hasRecord(tokens: readonly string[], index: number, step: 1 | -1, records: RegExp, fields: RegExp, links: RegExp): boolean {
  for (let at = index + step, seen = 0; at >= 0 && at < tokens.length && seen < recordWindow; at += step, seen++) {
    const word = tokens[at].replace(/'s$/, "");
    // "the permit holder" and "the permit number" are a person and a field, not the permit.
    if (records.test(word)) return !fields.test(tokens[at + 1] ?? "");
    if (fields.test(word) || !links.test(word)) return false;
  }
  return false;
}

const arabicForms = (word: string): string[] => withoutPrefixes(word).flatMap(withoutTanween);
const isArabicIn = (word: string, words: ReadonlySet<string>) => arabicForms(word).some((form) => inWordSet(form, words));
const arabicLinks = new Set(["كان", "كانت", "يكون", "تكون", "اصبح", "اصبحت", "صار", "صارت", "ما", "لا", "لم", "غير", "هو", "هي", "على", "من", "جدا", "قد"].map(normalise));

/** Whether a record is the nearest noun either side of an Arabic word, with only linking words between. */
function hasArabicRecord(tokens: readonly string[], index: number): boolean {
  // عمره, عمرها: the age of the record the sentence is about.
  if (withoutPrefixes(tokens[index]).some((form) => /^عمر(?:ه|ها|هما|هم)$/u.test(form))) return true;
  return ([-1, 1] as const).some((step) => {
    for (let at = index + step, seen = 0; at >= 0 && at < tokens.length && seen < recordWindow; at += step, seen++) {
      if (isArabicIn(tokens[at], arabicRecords)) return true;
      if (isArabicIn(tokens[at], arabicFields) || !arabicLinks.has(tokens[at])) return false;
    }
    return false;
  });
}

// ---- A change in validity -------------------------------------------------------------------

// Whether something is valid, active or in force at some point is a time condition whatever the subject: "ceased to be
// valid", "stopped being active", "lost its validity", "became invalid", "no longer valid", "remains valid", "valid
// until", "takes effect". A record isn't needed before the word, unlike "valid" on its own.
const validityStates = String.raw`valid|validated|active|activated|effective|in (?:force|effect)|operative|usable|good|current|live`;
const englishValidityChange = new RegExp([
  String.raw`\b(?:ceas(?:e|es|ed|ing)|stop(?:s|ped|ping)?|quit(?:s|ting)?|end(?:s|ed|ing)?)\s+(?:to\s+be|being|be)\s+(?:${validityStates})\b`,
  String.raw`\blos(?:e|es|ing|t)\s+(?:its\s+|their\s+|the\s+|all\s+)?(?:validity|force|effect|active status|valid status)\b`,
  String.raw`\b(?:bec(?:ame|ome|omes|oming)|went|go(?:es|ne|ing)?|turn(?:s|ed|ing)?|fell|fall(?:s|ing|en)?|rendered)\s+(?:(?:null and )?void|invalid|inactive|ineffective|unusable|dormant|defunct|obsolete|effective|valid|active|operative)\b`,
  String.raw`\b(?:take|takes|took|taken|taking)\s+effect\b|\b(?:come|comes|came|coming)\s+into\s+(?:force|effect)\b`,
  String.raw`\bno\s+longer\s+(?:be\s+|being\s+)?(?:${validityStates}|invalid|used|accepted|honou?red)\b`,
  String.raw`\b(?:${validityStates})\s+(?:any\s?more|any\s+longer|no\s+more|now)\b|\bno\s+more\s+(?:${validityStates})\b|\b(?:${validityStates})\s+yet\b|\bnot\s+yet\s+(?:be\s+)?(?:${validityStates})\b`,
  String.raw`\b(?:remain(?:s|ed|ing)?|stay(?:s|ed|ing)?|still|yet)\s+(?:be\s+)?(?:${validityStates})\b`,
  String.raw`\bused\s+to\s+be\s+(?:${validityStates})\b`,
  String.raw`\b(?:valid|active|effective|in force|good)\s+(?:until|till|thru|through|up\s+to|as\s+of|since)\b`,
].join("|"), "iu");

// The same in Arabic, on normalised text: لم تعد صالحة, لا تزال فعالة, أصبحت غير صالحة, صار لاغيا, توقفت عن السريان.
const arabicStates = "معمول به|معمولا به|صالح|صالحه|صالحا|ساري|ساريه|ساريا|فعال|فعاله|فعالا|نافذ|نافذه|نافذا|مفعل|مفعله|مفعلا|معتمد|معتمده|معتمدا|صحيح|صحيحه|صحيحا|قابل(?:ه|ا)? للاستخدام";
const arabicVoid = "لاغ\\S*|ملغ\\S*|باطل\\S*|منتهي\\S*";
const arabicValidityChanges = [
  new RegExp(`(?<!\\p{L})[وف]?(?:لم|لن|ما)\\s+(?:تعد|يعد|تعود|يعود|تبق|يبق|تبقي|يبقي|تظل|يظل|تصبح|يصبح|تزل|يزل)((?:\\s+\\S+){0,2}?)\\s+(?:غير\\s+)?(?:${arabicStates})(?!\\p{L})`, "gu"),
  new RegExp(`(?<!\\p{L})[وف]?(?:لا|ما)\\s+(?:تزال|يزال|زالت|زال|تبرح|يبرح)((?:\\s+\\S+){0,2}?)\\s+(?:${arabicStates})(?!\\p{L})`, "gu"),
  new RegExp(`(?<!\\p{L})[وف]?(?:اصبح|اصبحت|صار|صارت|بات|باتت|يصبح|تصبح|يصير|تصير)((?:\\s+\\S+){0,2}?)\\s+(?:غير\\s+(?:${arabicStates})|${arabicVoid})(?!\\p{L})`, "gu"),
  new RegExp(`(?<!\\p{L})[وف]?(?:ظل|ظلت|بقي|بقيت|استمر|استمرت|عاد|عادت|تظل|يظل|تبقي|يبقي|تستمر|يستمر|تعود|يعود)((?:\\s+\\S+){0,2}?)\\s+(?:${arabicStates})(?!\\p{L})`, "gu"),
  new RegExp(`(?<!\\p{L})[وف]?(?:توقف|توقفت|يتوقف|تتوقف)((?:\\s+\\S+){0,2}?)\\s+عن\\s+(?:العمل|السريان|النفاذ|الصلاحيه)(?!\\p{L})`, "gu"),
  new RegExp(`(?<!\\p{L})[وف]?(?:بطل|بطلت|يبطل|تبطل|الغي|الغيت)(\\s*)\\s+(?:ال)?(?:${arabicRecordList.map(normalise).join("|")})(?!\\p{L})`, "gu"),
];

/** Whether a sentence says something became, stopped being or stays valid, active or in force, for a record or with no subject named. */
function statesValidityChange(text: string): boolean {
  if (englishValidityChange.test(text)) return true;
  // "توقف العميل عن العمل" is the customer stopping work: a person or a field between is not a record's validity.
  return arabicValidityChanges.some((pattern) => [...text.matchAll(pattern)].some(([, between = ""]) =>
    !(between.match(/\p{L}+/gu) ?? []).some((word) => isArabicIn(word, arabicFields))));
}

// ---- Reading a clause ----------------------------------------------------------------------

// "انتهى الموظف من المراجعة" is finishing a task, not an expiry: the verb followed by من, with no record between.
const finishedDoing = /(?<!\p{L})[وف]?(?:انتهي|انتهت|ينتهي|تنتهي|خلص|خلصت)((?:\s+\p{L}+){0,2}?)\s+من(?!\p{L})/gu;
const withoutFinishedDoing = (text: string): string =>
  text.replace(finishedDoing, (phrase: string, between: string) =>
    (between.match(/\p{L}+/gu) ?? []).some((word) => isArabicIn(word, arabicRecords)) ? phrase : ` ${between} `);

// A name is not a date: "the customer's name is June", "اسم العميل عمر".
const englishNames = /\b(?:named|called|name\s+(?:is|was))\s+[\p{L}'-]+/giu;
const arabicNames = /(?<!\p{L})(?:[وف]?اسم\S*)(?:\s+\S*عميل\S*)?(?:\s+(?:هو|هي))?\s+\p{L}+/gu;
const clauseSplit = /[,،;:!?؟]|\.(?!\d)|\b(?:and|or|but)\b|(?<!\p{L})(?:و|او)(?=\s)/iu;

function clauseStatesTime(clause: string): boolean {
  const english = englishTokens(clause);
  if (english.some((_, index) => isEnglishRecordWord(english, index))) return true;
  const arabic = clause.match(/\p{Script=Arabic}+/gu) ?? [];
  return arabic.some((word, index) => isArabicIn(word, arabicRecordWords) && hasArabicRecord(arabic, index));
}

/** Whether words state a date or time, in English or Arabic, with any digits. All the words are read, replies too. */
export function wordsStateTime(words: string): boolean {
  const text = withoutFinishedDoing(normalise(words).replace(englishNames, " ").replace(arabicNames, " ").replace(arabicNotTimePhrases, " "));
  const english = text.replace(/\bmay\b/gi, (word) => (mayMonth.test(text) ? word : " "));
  return englishTime.test(english) || statesValidityChange(text) || mayMonth.test(text) || eidHoliday.test(text) || numberShapes.test(text) ||
    (bareAge.test(text) && !counted.test(text)) || arabicTimePhrases.test(text) ||
    (text.match(/\p{Script=Arabic}+/gu) ?? []).some(isArabicTimeWord) || text.split(clauseSplit).some(clauseStatesTime);
}

// ---- Sentences -----------------------------------------------------------------------------

/** A sentence without its quoted replies, whose words are what to say rather than when. Unpaired quotes hide nothing. */
export function unquoted(text: string): string {
  const { spans, isUnclear } = readQuotes(text);
  return isUnclear ? text : spans.reduceRight((rest, { start, end }) => rest.slice(0, start) + rest.slice(end), text);
}

/** Whether a sentence, outside its quoted replies, states a date or time: in its condition, or as a filter in its reply. */
export function statesDateOrTime(sentence: string): boolean {
  const text = unquoted(sentence);
  return wordsStateTime(conditionPart(text)) || wordsStateTime(replyPart(text).replace(whenToAct, " "));
}

/** The sentences with a date or time condition, in order. */
export const dateSentences = (sentences: readonly string[]): string[] => [...new Set(sentences.filter(statesDateOrTime))];
