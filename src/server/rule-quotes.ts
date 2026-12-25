// Reads the quoted passages of a rule, so a customer's reply comes from the rule's own words and never from the
// local model's copy of them (ADR 0005). Text given to these functions is already masked.
import { fieldByKey } from "../rule-fields.ts";

/** The most quoted characters the model is asked to copy. Longer stretches are hidden from it and put back by code. */
const maxCopiedChars = 100;

interface QuotedSpan {
  /** Offsets of the text between the marks. */
  start: number;
  end: number;
}
interface OpenQuote {
  closing: string;
  start: number;
  depth: number;
}

const closingMarks: Readonly<Record<string, string>> = { '"': '"', "“": "”", "«": "»", "'": "'", "‘": "’" };
const isSpace = (character: string | undefined) => character === undefined || /\s/.test(character);
const isWord = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}]/u.test(character);
const isSingle = (character: string) => /['‘’]/.test(character);
const endsWord = (character: string | undefined) => character !== undefined && /[\p{L}\p{N}.!?…)\]}%]/u.test(character);

/** Whether the mark at `index` closes something, although no quote is open. An apostrophe inside a word doesn't. */
function isStray(text: string, index: number) {
  const [before, mark, after] = [text[index - 1], text[index], text[index + 1]];
  if (mark === "”" || mark === "»") return true;
  if (mark === '"') return endsWord(before) && !isWord(after);
  return /['’]/.test(mark) && endsWord(before) && !isWord(after);
}

function opensAt(text: string, index: number): OpenQuote | null {
  const closing = closingMarks[text[index]];
  if (!closing || (isSingle(text[index]) && (isWord(text[index - 1]) || isSpace(text[index + 1])))) return null;
  return { closing, start: index + 1, depth: 1 };
}

/** The change in depth at `index` inside a quote: 1 for a nested opening mark, -1 for a closing one. */
function depthChange(text: string, index: number, open: OpenQuote): number {
  const mark = text[index];
  if (isSingle(open.closing)) return /['’]/.test(mark) && !isSpace(text[index - 1]) && !isWord(text[index + 1]) ? -1 : 0;
  if (open.closing === '"') {
    if (mark !== '"') return 0;
    return /[\s(]/.test(text[index - 1]) && index > open.start && !isSpace(text[index + 1]) ? 1 : -1;
  }
  return mark === open.closing ? -1 : closingMarks[mark] === open.closing ? 1 : 0;
}

/** The outermost quoted spans, and whether a mark without a partner leaves it unclear where one ends. */
export function readQuotes(text: string): { spans: QuotedSpan[]; isUnclear: boolean } {
  const spans: QuotedSpan[] = [];
  let open = null as OpenQuote | null;
  let hasSingleQuote = false;
  let hasStrayMark = false;
  for (let index = 0; index < text.length; index++) {
    if (open) {
      const depth = open.depth + depthChange(text, index, open);
      if (depth === 0) {
        spans.push({ start: open.start, end: index });
        hasSingleQuote ||= isSingle(open.closing);
      }
      open = depth ? { ...open, depth } : null;
    } else if (isStray(text, index)) {
      // "customers' centre" is an apostrophe, unless it follows a single-quoted passage it may have cut short.
      hasStrayMark ||= !isSingle(text[index]) || hasSingleQuote;
    } else open = opensAt(text, index);
  }
  if (open) spans.push({ start: open.start, end: text.length });
  return { spans, isUnclear: hasStrayMark || open !== null };
}

export const hasUnclearQuotes = (text: string) => readQuotes(text).isUnclear;

const passageOf = (text: string, { start, end }: QuotedSpan) => text.slice(start, end).trim();

/** The text inside each outermost pair of quotation marks. */
export const quotedPassages = (text: string): string[] =>
  readQuotes(text).spans.map((span) => passageOf(text, span)).filter(Boolean);

const placeholder = /(\{[^}]*\}|\[[^\]]*\])/;
const maskToken = /^\[(?:EMAIL|EMIRATES_ID|PHONE|PLATE)\]$/;
const catalogueKey = (token: string) => fieldByKey(/^\{(.+)\}$/.exec(token)?.[1] ?? "")?.key;

/** Text compared without regard to quote style, spacing or capitals. */
export const comparable = (text: string) => text
  .replace(/[‘’]/g, "'").replace(/[“”«»]/g, '"')
  .replace(/\s+/g, " ").replace(/ +([,.!?;:])/g, "$1").trim().toLowerCase();

/** Whether the reply may have `actual` where the rule has `written`: the same token, or a field for a named one. */
const isFilledBy = (written: string, actual: string) => written === actual ||
  (!maskToken.test(written) && !catalogueKey(written) && catalogueKey(actual) !== undefined);

function wordsFrom(passage: string, reply: string): string | null {
  // Splitting on a captured pattern puts the placeholders at the odd positions.
  const [written, actual] = [passage.split(placeholder), reply.split(placeholder)];
  const isSame = written.length === actual.length && written.every((part, index) =>
    index % 2 ? isFilledBy(part, actual[index]) : comparable(part) === comparable(actual[index]));
  return isSame ? written.map((part, index) => (index % 2 ? actual[index] : part)).join("") : null;
}

/**
 * The passage that `reply` copies in full, in the rule's own words with the reply's placeholders, or null.
 * The model sometimes ends a copy with a full stop the rule doesn't have, so that alone isn't a difference.
 */
export function ownWords(reply: string, passages: readonly string[]): string | null {
  const copies = passages.map((passage) => wordsFrom(passage, reply) ?? wordsFrom(passage, reply.replace(/\.$/, ""))).filter((words) => words !== null);
  return copies.includes(reply) ? reply : copies[0] ?? null;
}

/** Whether a passage is too long for the model to copy. */
export const isLongQuote = (passage: string) => passage.split(placeholder).some((part, index) => index % 2 === 0 && part.trim().length > maxCopiedChars);

export interface HiddenQuotes {
  text: string;
  isHidden: boolean;
  /** Puts the hidden words back. */
  restore(text: string): string;
}

const hiddenToken = /\[QUOTED TEXT (\d+)\]/g;

/** Replaces hidden words in a step's short summary, where the full text would not fit. */
export const summarizeHidden = (text: string) => text.replace(hiddenToken, "the quoted reply");

/** The rule text with each long stretch of quoted words replaced by a numbered token. Placeholders stay visible. */
export function hideLongQuotes(text: string): HiddenQuotes {
  const hidden: string[] = [];
  const hide = (part: string) => {
    const words = part.trim();
    if (words.length <= maxCopiedChars) return part;
    hidden.push(words);
    return part.replace(words, () => `[QUOTED TEXT ${hidden.length}]`);
  };
  let shortened = "";
  let position = 0;
  for (const { start, end } of readQuotes(text).spans) {
    const passage = text.slice(start, end).split(placeholder).map((part, index) => (index % 2 ? part : hide(part))).join("");
    shortened += text.slice(position, start) + passage;
    position = end;
  }
  return {
    text: shortened + text.slice(position),
    isHidden: hidden.length > 0,
    restore: (value) => value.replace(hiddenToken, (token, number) => hidden[Number(number) - 1] ?? token),
  };
}

export const hiddenQuoteNote = "Each [QUOTED TEXT n] stands for words of the customer's reply that are left out here. " +
  "Write the token in the reply exactly where the rule has it, keep the quoted words and placeholders around it, and set quoted=true.";
