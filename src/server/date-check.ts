// Decides whether a rule's sentences depend on a date or time, which rules don't support for now (owner decisions,
// 2026-12-22 and 2026-12-25). Two signals judge each sentence on their own: code reads its words (date-sentences.ts),
// and the local model answers a focused question about it (judgeRuleDates). When both say dated, the sentence is
// blocked; when both say not dated, it is allowed. Anything else, including a model that can't be reached or gives an
// unclear answer, is asked: the agent says whether the rule depends on a date or time, and Save waits for the answer.
import type { DateQuestion } from "../rules.ts";
import { statesDateOrTime } from "./date-sentences.ts";
import { maskIdentifiers } from "./issue-text.ts";

const maxReasonChars = 200;

/** The model's answer for one sentence. */
export interface DateJudgement {
  dated: "yes" | "no" | "unsure";
  reason: string;
}

export interface DateCheck {
  /** Sentences both code and the model say depend on a date or time. */
  blocked: string[];
  /** Sentences the agent is asked about, with why. */
  asked: DateQuestion[];
  /** Whether the model gave a usable answer. When it didn't, every sentence is asked. */
  modelReached: boolean;
}

/**
 * The model's judgements in sentence order, or null when any is missing, repeated or malformed. The model doesn't
 * always answer in order, so each answer is placed by its sentence number.
 */
export function readDateJudgements(raw: unknown, sentences: readonly string[]): DateJudgement[] | null {
  const items = (raw as { sentences?: unknown } | null)?.sentences;
  if (!Array.isArray(items) || items.length !== sentences.length) return null;
  const judgements: (DateJudgement | undefined)[] = sentences.map(() => undefined);
  for (const item of items) {
    const { number, dated, reason } = (item ?? {}) as Record<string, unknown>;
    if ((dated !== "yes" && dated !== "no" && dated !== "unsure") || typeof reason !== "string") return null;
    if (!Number.isInteger(number) || (number as number) < 1 || (number as number) > sentences.length) return null;
    const index = (number as number) - 1;
    if (judgements[index]) return null;
    judgements[index] = { dated, reason: maskIdentifiers(reason.trim()).masked.slice(0, maxReasonChars) };
  }
  return judgements as DateJudgement[];
}

const unreachableReason = "The local AI couldn't check this sentence for dates, so code alone can't decide.";

function question(sentence: string, code: boolean, judgement: DateJudgement | undefined): DateQuestion {
  if (!judgement) return { sentence, reason: unreachableReason };
  const model = judgement.reason ? `The local AI: ${judgement.reason}` : "The local AI gave no reason.";
  if (judgement.dated === "unsure") return { sentence, reason: `The local AI wasn't sure. ${model}` };
  return { sentence, reason: code
    ? `Code found date or time wording, but the local AI disagrees. ${model}`
    : `Code found no date or time wording, but the local AI did. ${model}` };
}

/** Combines code's reading of each sentence with the model's judgements (null when the model gave none). */
export function combineDateChecks(sentences: readonly string[], judgements: readonly DateJudgement[] | null): DateCheck {
  const blocked: string[] = [];
  const asked: DateQuestion[] = [];
  for (const [index, sentence] of sentences.entries()) {
    const code = statesDateOrTime(sentence);
    const judgement = judgements?.[index];
    if (judgement?.dated === "yes" && code) blocked.push(sentence);
    else if (!(judgement?.dated === "no" && !code)) asked.push(question(sentence, code, judgement));
  }
  return { blocked, asked, modelReached: judgements !== null };
}
