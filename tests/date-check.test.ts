// The date check: code's reading and the local AI's judgement of each sentence, and the question the agent answers
// when they don't agree. Every wording below goes through translation and save with a stubbed model that agrees with
// code, disagrees with it, is unsure, gives a malformed answer, or can't be reached, and with a model that is right.
import { describe, expect, it, vi } from "vitest";
import { combineDateChecks, readDateJudgements } from "../src/server/date-check";
import { statesDateOrTime } from "../src/server/date-sentences";
import { createRuleService, quoteProblem, RuleProblem, type RuleModels, type RuleStore } from "../src/server/rule-service";
import { probedDateRules, probedOrdinaryRules } from "./date-probe-wordings";
import {
  freshDateRules, freshOrdinaryRules, secondCheckDateRules, secondCheckOrdinaryRules, validityChangeRules, validityOrdinaryRules,
} from "./date-fresh-wordings";

const datesBlocked = "Rules with a date or time condition can't be saved for now. Remove the date from the rule, then translate again.";
const dateAnswerNeeded = "Answer whether this rule depends on a date or time before saving. Translate the rule again to see the question.";
const title = "Permit help";

type Judge = (sentence: string) => "yes" | "no" | "unsure";
const allDateRules = [...freshDateRules, ...probedDateRules, ...validityChangeRules, ...secondCheckDateRules];
const allOrdinaryRules = [...freshOrdinaryRules, ...probedOrdinaryRules, ...validityOrdinaryRules, ...secondCheckOrdinaryRules];
const dated = new Set(allDateRules);
/** A model that is always right about the wordings in these lists, and finds no date in a title. */
const rightModel: Judge = (sentence) => (dated.has(sentence) ? "yes" : "no");
const modes: Record<string, Judge | "unreachable" | "malformed"> = {
  agree: (sentence) => (statesDateOrTime(sentence) ? "yes" : "no"),
  disagree: (sentence) => (statesDateOrTime(sentence) ? "no" : "yes"),
  unsure: () => "unsure",
  unreachable: "unreachable",
  malformed: "malformed",
};

function serviceWith(judge: Judge | "unreachable" | "malformed") {
  const judgeRuleDates = vi.fn(async (sentences: string[]) => {
    if (judge === "unreachable") throw new Error("runtime-unavailable");
    if (judge === "malformed") return { sentences: sentences.slice(1).map(() => ({ dated: "maybe" })) };
    return { sentences: sentences.map((sentence, index) => ({ number: index + 1, dated: judge(sentence), reason: `Judged ${index + 1}.` })) };
  });
  // Whatever the rule says, the translating model offers one ordinary step, so only the date check can hold it back.
  const translateRule = vi.fn(async (text: string) => {
    const quote = /["“]([^"”]+)["”]/.exec(text)?.[1];
    return { topic: "permit-renew", unsupported: [], steps: [
      { summary: "Renewable", conditions: [{ kind: "equals", field: "permit.isRenewable", value: "true" }], reply: quote ?? "Renew.", quoted: Boolean(quote) },
    ] };
  });
  const listRuleConditions = vi.fn(async (sentences: string[]) => ({
    sentences: sentences.map((_, index) => ({ number: index + 1, conditions: [{ words: "the permit can be renewed", check: "permit.isRenewable" }] })),
  }));
  const saved: object[] = [];
  const store = { add: vi.fn((entry: object) => (saved.push(entry), `RULE-${String(saved.length).padStart(4, "0")}`)) } as unknown as RuleStore;
  const models = { judgeRuleDates, translateRule, listRuleConditions, summaryModel: () => "test", embedModel: () => "e", embedTexts: async () => [] } as unknown as RuleModels;
  return { service: createRuleService(store, models), judgeRuleDates, translateRule, saved };
}

const stepsFor = { topic: "permit-renew" as const, steps: [{ summary: "Renewable", when: [{ kind: "equals" as const, field: "permit.isRenewable" as const, value: true }], reply: "Renew.", replySource: "drafted" as const }] };
/** The rule's own quote, so the save refuses it only for its date. */
function savable(appliesWhen: string) {
  const quote = /["“]([^"”]+)["”]/.exec(appliesWhen)?.[1];
  return { title, appliesWhen, ...stepsFor, steps: [{ ...stepsFor.steps[0], reply: quote ?? "Renew.", replySource: quote ? "quoted" as const : "drafted" as const }] };
}

async function saveProblem(service: ReturnType<typeof serviceWith>["service"], appliesWhen: string, dateAnswer?: "yes" | "no") {
  try {
    await service.add({ ...savable(appliesWhen), ...(dateAnswer ? { dateAnswer } : {}) });
    return null;
  } catch (error) {
    if (error instanceof RuleProblem) return error.message;
    throw error;
  }
}

/** Where a translation left the rule's sentence: blocked, asked about, or translated with no question. */
async function outcome(judge: Judge | "unreachable" | "malformed", text: string) {
  const { service } = serviceWith(judge);
  const result = await service.translate(title, text);
  if (result.unsupported.includes(text)) return { kind: "blocked", result } as const;
  if (result.dateQuestion.some(({ sentence }) => sentence === text)) return { kind: "asked", result } as const;
  return { kind: "allowed", result } as const;
}

describe("combining code and the local AI", () => {
  it("blocks when both say dated, allows when both say not, and asks otherwise", () => {
    const sentences = ["If the permit expired, reply.", "If no card is found, reply.", "If the plate is 4/77, reply.", "If the customer applied on their birthday, reply."];
    const judgements = [
      { dated: "yes", reason: "expired" }, { dated: "no", reason: "no date" }, { dated: "no", reason: "a plate" }, { dated: "yes", reason: "a birthday" },
    ] as const;
    const check = combineDateChecks(sentences, judgements);
    expect(check.blocked).toEqual([sentences[0]]);
    expect(check.asked.map(({ sentence }) => sentence)).toEqual([sentences[2], sentences[3]]);
    expect(check.asked[0].reason).toBe("Code found date or time wording, but the local AI disagrees. The local AI: a plate");
    expect(check.asked[1].reason).toBe("Code found no date or time wording, but the local AI did. The local AI: a birthday");
    expect(check.modelReached).toBe(true);
  });

  it("asks about every sentence when the local AI gave no answer, or wasn't sure", () => {
    const sentences = ["If the permit expired, reply.", "If no card is found, reply."];
    expect(combineDateChecks(sentences, null)).toMatchObject({ blocked: [], modelReached: false, asked: [
      { sentence: sentences[0], reason: expect.stringContaining("couldn't check") }, { sentence: sentences[1] },
    ] });
    expect(combineDateChecks(sentences, [{ dated: "unsure", reason: "" }, { dated: "unsure", reason: "hm" }]).asked.map(({ reason }) => reason))
      .toEqual(["The local AI wasn't sure. The local AI gave no reason.", "The local AI wasn't sure. The local AI: hm"]);
  });

  it("places answers by sentence number, since the model doesn't always keep the order", () => {
    const sentences = ["One.", "Two.", "Three."];
    expect(readDateJudgements({ sentences: [
      { number: 2, dated: "yes", reason: "b" }, { number: 3, dated: "unsure", reason: "c" }, { number: 1, dated: "no", reason: "a" },
    ] }, sentences)).toEqual([{ dated: "no", reason: "a" }, { dated: "yes", reason: "b" }, { dated: "unsure", reason: "c" }]);
  });

  it("refuses a malformed answer and masks and shortens reasons", () => {
    const sentences = ["One.", "Two."];
    const answer = (number: unknown, dated: unknown, reason?: unknown) => ({ number, dated, reason });
    for (const items of [
      [answer(1, "yes", "r")],
      [answer(1, "yes", "r"), answer(2, "maybe", "r")],
      [answer(1, "yes"), answer(2, "no", "r")],
      [answer(1, "yes", "r"), answer(1, "no", "r")],
      [answer(1, "yes", "r"), answer(3, "no", "r")],
      [answer(1, "yes", "r"), answer("2", "no", "r")],
    ]) expect(readDateJudgements({ sentences: items }, sentences), JSON.stringify(items)).toBeNull();
    expect(readDateJudgements(null, sentences)).toBeNull();
    const [judgement] = readDateJudgements({ sentences: [answer(1, "no", `Call 050 123 4567 ${"x".repeat(300)}`), answer(2, "no", "")] }, sentences)!;
    expect(judgement.reason).toContain("[PHONE]");
    expect(judgement.reason.length).toBe(200);
  });
});

describe("the separate date call", () => {
  it("sends the masked title and every sentence, reply clauses and all, and only those", async () => {
    const { service, judgeRuleDates } = serviceWith(modes.agree);
    const text = 'If no card is found for 784-1234-1234567-1, tell the customer to renew only cards older than a year. Say "Thanks."';
    await service.translate("Help for 050 123 4567", text);
    expect(judgeRuleDates).toHaveBeenCalledTimes(1);
    expect(judgeRuleDates.mock.calls[0][0]).toEqual([
      "Help for [PHONE]", "If no card is found for [EMIRATES_ID], tell the customer to renew only cards older than a year.", 'Say "Thanks."',
    ]);
  });

  it("is not part of the translate call: a rule both find a date in is never translated", async () => {
    const { service, translateRule, judgeRuleDates } = serviceWith(modes.agree);
    const text = 'If the PoD card expired more than 90 days ago, reply "Apply again." Otherwise, reply "Renew."';
    expect(await service.translate(title, text)).toEqual({ topic: "any", steps: [], dateQuestion: [], model: "test",
      unsupported: ['If the PoD card expired more than 90 days ago, reply "Apply again."', 'Otherwise, reply "Renew."'] });
    expect(judgeRuleDates).toHaveBeenCalledTimes(1);
    expect(translateRule).not.toHaveBeenCalled();
  });

  it("translates a rule it asks about, so the steps are ready for an answer of No", async () => {
    const { service, translateRule } = serviceWith("unreachable");
    const result = await service.translate(title, 'If the permit can be renewed, reply "Renew."');
    expect(translateRule).toHaveBeenCalled();
    expect(result.steps).toHaveLength(1);
    expect(result.dateQuestion.map(({ sentence }) => sentence)).toEqual([title, 'If the permit can be renewed, reply "Renew."']);
  });
});

// A rule whose quotation marks don't pair up ("back in '19") is refused before translation, so it never gets this far.
const everyWording = [...allDateRules, ...allOrdinaryRules]
  .filter((text) => !quoteProblem(text)).map((text) => ({ text }));

describe.each(Object.keys(modes))("with a model that is %s", (mode) => {
  const judge = modes[mode];
  it.each(everyWording)("decides $text as the table says", async ({ text }) => {
    const { kind } = await outcome(judge, text);
    const code = statesDateOrTime(text);
    if (mode === "agree") expect(kind).toBe(code ? "blocked" : "allowed");
    else expect(kind).toBe("asked");
  });
});

describe("with a model that is right", () => {
  it.each(allDateRules)("never translates or saves the date rule %s without the agent saying so", async (text) => {
    const { kind, result } = await outcome(rightModel, text);
    expect(kind).not.toBe("allowed");
    if (kind === "asked") expect(result.unsupported).toEqual([]);
    const { service } = serviceWith(rightModel);
    expect(await saveProblem(service, text)).toMatch(/date or time|quotation marks/);
    expect(await saveProblem(service, text, "yes")).toMatch(/date or time|quotation marks/);
  });

  it.each(allOrdinaryRules)("never blocks the ordinary rule %s, and saves it once answered", async (text) => {
    const { kind } = await outcome(rightModel, text);
    expect(kind).not.toBe("blocked");
    const { service, saved } = serviceWith(rightModel);
    const problem = await saveProblem(service, text, kind === "asked" ? "no" : undefined);
    if (problem) expect(problem).not.toMatch(/date or time/);
    else expect(saved[0]).toMatchObject({ dateCheck: kind === "asked" ? "answered-no" : "not-dated" });
  });
});

describe("with a lying model that never finds a date", () => {
  const lying: Judge = () => "no";
  // Code is then the only signal, so every date wording it finds must still be asked about and never saved unanswered.
  const caughtByCode = allDateRules.filter((text) => statesDateOrTime(text) && !quoteProblem(text));

  it("still leaves code a date in every validity-change wording and every wording of the independent check", () => {
    expect([...validityChangeRules, ...secondCheckDateRules].filter((text) => !statesDateOrTime(text))).toEqual([]);
  });

  it.each(caughtByCode)("asks about %s and never saves it unanswered or answered Yes", async (text) => {
    const { kind } = await outcome(lying, text);
    expect(kind).toBe("asked");
    const { service, saved } = serviceWith(lying);
    expect(await saveProblem(service, text)).toBe(dateAnswerNeeded);
    expect(await saveProblem(service, text, "yes")).toBe(datesBlocked);
    expect(saved).toEqual([]);
  });

  it("asks about the wording the independent check saved silently", async () => {
    const text = 'If the card ceased to be valid, reply "Renew it."';
    const { kind, result } = await outcome(lying, text);
    expect(kind).toBe("asked");
    expect(result.dateQuestion[0].reason).toContain("Code found date or time wording, but the local AI disagrees.");
  });
});

describe("saving", () => {
  const ordinary = 'If no PoD card is found, reply "Please apply for a PoD card."';
  const misread = 'If the plate is 4/77, reply "Use the plate service."';
  const blocked = 'If the PoD card expired, reply "Renew."';

  it("stores how the rule passed: not dated, or answered No; and Yes or no answer never saves an asked rule", async () => {
    const { service, saved } = serviceWith(rightModel);
    await service.add(savable(ordinary));
    expect(await saveProblem(service, misread)).toBe(dateAnswerNeeded);
    expect(await saveProblem(service, misread, "yes")).toBe(datesBlocked);
    await service.add({ ...savable(misread), dateAnswer: "no" });
    expect(saved.map((entry) => (entry as { dateCheck: string }).dateCheck)).toEqual(["not-dated", "answered-no"]);
  });

  it("never saves a rule both find a date in, whatever the answer", async () => {
    const { service } = serviceWith(modes.agree);
    for (const answer of [undefined, "no", "yes"] as const) expect(await saveProblem(service, blocked, answer)).toBe(datesBlocked);
  });

  it("uses the check the agent saw when translating, so a changed model answer can't skip the question", async () => {
    const { service, judgeRuleDates } = serviceWith(modes.unsure);
    await service.translate(title, ordinary);
    judgeRuleDates.mockResolvedValue({ sentences: [{ number: 1, dated: "no", reason: "" }, { number: 2, dated: "no", reason: "" }] } as never);
    expect(await saveProblem(service, ordinary)).toBe(dateAnswerNeeded);
    expect(judgeRuleDates).toHaveBeenCalledTimes(1);
  });

  it("asks when the local AI can't be reached at save, and saves on an answer of No", async () => {
    const { service, saved } = serviceWith("unreachable");
    expect(await saveProblem(service, ordinary)).toBe(dateAnswerNeeded);
    await service.add({ ...savable(ordinary), dateAnswer: "no" });
    expect(saved).toHaveLength(1);
  });
});
