import { expect, it, vi } from "vitest";
import {
  conditionNotes, exactDays, mismatchedSentences, notTestable, readSentenceConditions, ruleSentences, untestableSentences, type CheckedSentence,
} from "../src/server/rule-conditions";
import { createRuleService, type RuleModels, type RuleStore } from "../src/server/rule-service";
import type { Condition, RuleStep } from "../src/rule-steps";

const expired: Condition = { kind: "beforeToday", field: "pod.expiryDate" };
const step = (...when: Condition[]): RuleStep => ({ summary: "Step", when, reply: "Reply.", replySource: "drafted" });
const sentence = (text: string, ...checks: string[]): CheckedSentence => ({ text, conditions: checks.map((check) => ({ words: text, check })) });
const read = (text: string, ...conditions: object[]) => readSentenceConditions({ sentences: [{ number: 1, conditions }] }, [text]);

it("splits a rule into sentences and keeps quoted replies with the sentence that introduces them", () => {
  expect(ruleSentences('If no card is found, say "Sorry. Please apply." If it expired, say “Renew the "PoD" card. Then wait.” Otherwise, tell them to wait')).toEqual([
    'If no card is found, say "Sorry. Please apply."',
    'If it expired, say “Renew the "PoD" card. Then wait.”',
    "Otherwise, tell them to wait",
  ]);
  expect(ruleSentences("The card has expired\n\nReply “Renew it.”")).toEqual(["The card has expired", "Reply “Renew it.”"]);
  expect(ruleSentences('If the version is 2.5, say "Unclosed. Quote')).toEqual(['If the version is 2.5, say "Unclosed. Quote']);
});

it("refuses labels that are malformed, unknown or missing a sentence", () => {
  expect(read("If x.", { words: "x", check: "permit.colour" })).toBeNull();
  expect(read("If x.", { words: 1, check: notTestable })).toBeNull();
  for (const raw of [null, {}, { sentences: [] }, { sentences: [null] }, { sentences: [{ number: 1 }] }]) {
    expect(readSentenceConditions(raw, ["If x."])).toBeNull();
  }
});

it("treats a date period other than days or weeks from today as untestable, whichever field the model chose", () => {
  for (const words of ["the card expires within 3 months", "the card expired last month", "the card expired before 2020",
    "the card expired 30 days after 1 May", "the card expired recently"]) {
    expect(read(`If ${words}, say so.`, { words, check: "pod.expiryDate" })![0].conditions[0].check).toBe(notTestable);
  }
  expect(read("If the card has expired, say so.", { words: "the card has expired", check: "pod.expiryDate" })![0].conditions[0].check).toBe("pod.expiryDate");
  const edits = "it was edited more than 4 times this year";
  expect(read(`If ${edits}, say so.`, { words: edits, check: "permit.editCount" })![0].conditions[0].check).toBe("permit.editCount");
});

const podRule = 'If the PoD card expired more than 90 days ago, reply "Apply for a new card instead of renewing."';
const podWords = "the PoD card expired more than 90 days ago";
const daysAgo = (days: number, kind: "beforeToday" | "onOrAfterToday" = "beforeToday"): Condition => ({ kind, field: "pod.expiryDate", days });

it("reads a count of days or weeks from today as a date check, with its direction and whether the day itself counts", () => {
  const days = (words: string) => read(`If ${words}, say so.`, { words, check: "pod.expiryDate" })![0].conditions[0];
  expect(read(podRule, { words: podWords, check: "pod.expiryDate" })![0].conditions)
    .toEqual([{ words: podWords, check: "pod.expiryDate", days: { count: 90, sign: -1, includesDay: false } }]);
  expect(days("the card expired at least 2 weeks ago").days).toEqual({ count: 14, sign: -1, includesDay: true });
  expect(days("the card expires within 30 days").days).toEqual({ count: 30, sign: 1, includesDay: true });
  expect(days("the card expires more than 30 days from today").days).toEqual({ count: 30, sign: 1, includesDay: false });
  expect(days("the card expired 90 days ago").days).toEqual({ count: 90, sign: -1 });
});

it("matches a day count only with a step that checks the same day, so neither the count nor the step is made up", () => {
  const counted = { text: podRule, conditions: [{ words: podWords, check: "pod.expiryDate", days: { count: 90, sign: -1 as const, includesDay: false } }] };
  expect(mismatchedSentences([counted], [step(daysAgo(-90))])).toEqual([]);
  expect(mismatchedSentences([counted], [step(daysAgo(-91))])).toEqual([]);
  for (const wrong of [expired, daysAgo(-30), daysAgo(90)]) expect(mismatchedSentences([counted], [step(wrong)])).toEqual([podRule]);
  expect(mismatchedSentences([sentence("If the card has expired, reply.", "pod.expiryDate")], [step(daysAgo(-90))]))
    .toEqual(["If the card has expired, reply."]);
});

it("sets each day count from the rule's words when the model is a day out", () => {
  const checked = (words: string, kind?: "beforeToday" | "onOrAfterToday") => (model: number) => {
    const sentences = read(`If ${words}, say so.`, { words, check: "pod.expiryDate" })!;
    return exactDays(sentences, [step(daysAgo(model, kind))])[0].when[0];
  };
  expect(checked(podWords)(-91)).toEqual(daysAgo(-90));
  expect(checked("the card expired at least 2 weeks ago")(-14)).toEqual(daysAgo(-13));
  expect(checked("the card expired less than 10 days ago", "onOrAfterToday")(-10)).toEqual(daysAgo(-9, "onOrAfterToday"));
  expect(checked("the card expires within 30 days")(30)).toEqual(daysAgo(31));
  expect(checked("the card expired 90 days ago")(-91)).toEqual(daysAgo(-91));
  expect(checked("the card expired at least 1 day ago")(-1)).toEqual(expired);
});

it("translates a PoD card that expired more than 90 days ago into a check of that day, keeping the quoted reply", async () => {
  const { service } = serviceWith([{ steps: [{ summary: "Expired over 90 days", reply: "Apply for a new card instead of renewing.",
    conditions: [{ kind: "beforeToday", field: "pod.expiryDate", days: "-91" }], quoted: true }] }], () => [label(podWords, "pod.expiryDate")]);
  expect(await service.translate("PoD card renewal blocked", podRule)).toEqual({
    topic: "pod-renew", unsupported: [], model: "test",
    steps: [{ summary: "Expired over 90 days", when: [daysAgo(-90)], reply: "Apply for a new card instead of renewing.", replySource: "quoted" }],
  });
});

it("lists the PoD sentence when its day count can't be checked, and shows no steps", async () => {
  const months = podRule.replace("90 days", "3 months");
  const { service } = serviceWith([{ steps: [cardStep] }], () => [label(podWords.replace("90 days", "3 months"), "pod.expiryDate")]);
  expect(await service.translate("PoD card renewal blocked", months)).toMatchObject({ topic: "pod-renew", steps: [], unsupported: [months] });
});

it("ignores joining words, instructions and words that are only in the quoted reply", () => {
  const text = 'If the card has expired, say "If you are upset, call us."';
  const conditions = read(text, { words: "the card has expired", check: "pod.expiryDate" }, { words: "or", check: notTestable },
    { words: "say", check: notTestable }, { words: "you are upset", check: notTestable })![0].conditions;
  expect(conditions).toEqual([{ words: "the card has expired", check: "pod.expiryDate" }]);
});

it("doesn't read a title that only names a kind of request as a condition", () => {
  for (const title of ["PoD card renewal", "Renew permit"]) expect(read(title, { words: title, check: notTestable })![0].conditions).toEqual([]);
  for (const title of ["Expired permit", "Permit for a rental car"]) expect(read(title, { words: title, check: notTestable })![0].conditions).toHaveLength(1);
});

it("sends a masked title when the title has to say when the rule applies", async () => {
  const { service, listRuleConditions } = serviceWith([{ steps: [alwaysStep] }], () => []);
  await service.translate("Plate 12345 Dubai A", "Say sorry.");
  expect(listRuleConditions.mock.calls.map(([sentences]) => sentences)).toEqual([["Say sorry."], ["Plate [PLATE]"]]);
});

it("lists a sentence when any of its joined conditions is untestable", () => {
  const mixed = sentence("If the card has expired and the customer is angry, apologise.", "pod.expiryDate", notTestable);
  expect(untestableSentences([sentence("If the card has expired.", "pod.expiryDate"), mixed])).toEqual([mixed.text]);
});

it("finds conditions the steps dropped, invented or left out entirely", () => {
  const rule = [sentence("If the card has expired, reply.", "pod.expiryDate"), sentence("If a request is open, reply.", "permit.isRequestOpen")];
  const open: Condition = { kind: "equals", field: "permit.isRequestOpen", value: true };
  const service: Condition = { kind: "equals", field: "permit.serviceId", value: 1 };
  expect(mismatchedSentences(rule, [step(expired), step(open)])).toEqual([]);
  expect(mismatchedSentences(rule, [step(expired)])).toEqual([rule[1].text]);
  expect(mismatchedSentences(rule, [step(expired, service), step(open)])).toEqual([rule[0].text]);
  expect(mismatchedSentences(rule, [step(expired), step(open), step()])).toEqual(rule.map(({ text }) => text));
  expect(mismatchedSentences([sentence("Tell the customer to wait.")], [step(service)])).toEqual(["Tell the customer to wait."]);
});

it("accepts an unconditional reply, a positive record check and equivalent ways to check that a record exists", () => {
  const card = sentence("If the card has expired, reply.", "pod.expiryDate");
  expect(mismatchedSentences([card, sentence("Otherwise, tell them to wait.")], [step(expired), step()])).toEqual([]);
  expect(mismatchedSentences([card], [step({ kind: "found", source: "pod", value: true }, expired)])).toEqual([]);
  expect(mismatchedSentences([sentence("If a card is found and has expired.", "PoD card found", "pod.expiryDate")], [step(expired)])).toEqual([]);
});

const label = (words: string, check: string) => ({ words, check });
const cardStep = { summary: "Card", conditions: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Renew your card.", quoted: true };
const inventedStep = { summary: "Plate", conditions: [{ kind: "equals", field: "permit.serviceId", value: "1" }], reply: "Only Abu Dhabi plates can be added.", quoted: true };
const alwaysStep = { summary: "Upset", conditions: [], reply: "We are sorry.", quoted: false };

/** A service whose model gives these translations in turn, and labels each sentence with `labels(sentence)`. */
function serviceWith(translations: object[], labels: (sentence: string) => object[]) {
  const translateRule = vi.fn();
  for (const translation of translations) translateRule.mockResolvedValueOnce({ topic: "pod-renew", unsupported: [], ...translation });
  const listRuleConditions = vi.fn(async (sentences: string[]) => ({ sentences: sentences.map((text, index) => ({ number: index + 1, conditions: labels(text) })) }));
  const models = { translateRule, listRuleConditions, summaryModel: () => "test" } as unknown as RuleModels;
  return { service: createRuleService({} as RuleStore, models), translateRule, listRuleConditions };
}

it.each([
  ["an invented condition", inventedStep],
  ["no condition", alwaysStep],
  ["a step the rule language refuses", { ...inventedStep, conditions: [{ kind: "equals", field: "customer.mood", value: "angry" }] }],
])("lists an uncheckable sentence that was translated to %s", async (_name, step) => {
  const text = "If the customer is unhappy, apologise.";
  const { service, translateRule } = serviceWith([{ steps: [step] }], () => [label("the customer is unhappy", notTestable)]);
  expect(await service.translate("Upset", text)).toMatchObject({ unsupported: [text], steps: [] });
  expect(translateRule).toHaveBeenCalledTimes(1);
});

it("shows no steps while a sentence is listed, and lists it once when the model reported it too", async () => {
  const plate = 'If the plate is from Dubai, say "Only Abu Dhabi plates can be added."';
  const { service } = serviceWith([{ steps: [cardStep], unsupported: ["If the plate is from Dubai.", "Cards."] }],
    (text) => text === plate ? [label("the plate is from Dubai", notTestable)] : [label("the card has expired", "pod.expiryDate")]);
  const result = await service.translate("Cards", `If the card has expired, say "Renew your card." ${plate}`);
  expect(result.unsupported).toEqual([plate]);
  expect(result.steps).toEqual([]);
});

it("reads the title as the condition when the description has none", async () => {
  const { service } = serviceWith([{ steps: [alwaysStep] }], (text) => text === "Dubai plates" ? [label("Dubai plates", notTestable)] : []);
  expect((await service.translate("Dubai plates", "Reply “We are sorry.”")).unsupported).toEqual(["Dubai plates"]);
});

const cardRule = 'If the card has expired, say "Renew your card."';
const cardLabel = () => [label("the card has expired", "pod.expiryDate")];
const withInvented = { ...cardStep, conditions: [...cardStep.conditions, ...inventedStep.conditions] };

it("translates a checkable rule once more when the steps don't match its conditions", async () => {
  const { service, translateRule } = serviceWith([{ steps: [withInvented] }, { steps: [cardStep] }], cardLabel);
  expect(await service.translate("Cards", cardRule)).toMatchObject({ steps: [{ when: [expired], replySource: "quoted" }], unsupported: [] });
  expect(translateRule.mock.calls[1][0]).toContain('- "the card has expired" -> pod.expiryDate');
  expect(conditionNotes([{ text: "Tell them.", conditions: [] }])).toContain("no conditions");
});

it("lists the sentence when the second translation doesn't match either, and refuses an unusable one", async () => {
  const still = serviceWith([{ steps: [withInvented] }, { steps: [withInvented] }], cardLabel);
  expect(await still.service.translate("Cards", cardRule)).toMatchObject({ unsupported: [cardRule], steps: [] });
  expect(still.translateRule).toHaveBeenCalledTimes(2);
  const unusable = serviceWith([{ steps: [] }, { steps: [] }], cardLabel);
  await expect(unusable.service.translate("Cards", cardRule)).rejects.toThrow("invalid-response");
});

it("lists the rule's own sentence when only the translating model reports it, and shows no steps", async () => {
  const { service } = serviceWith([{ steps: [cardStep], unsupported: ["the permit is free"] }], (text) => text.startsWith("If") ? cardLabel() : []);
  expect(await service.translate("Cards", `${cardRule} The permit is free.`)).toMatchObject({ unsupported: ["The permit is free."], steps: [] });
});

const invented = "The rule does not specify a field for Dubai plates. Assuming serviceId 100 corresponds to Dubai plates.";

it("leaves out a sentence the model made up", async () => {
  const text = "If the plate is from Dubai, apologise.";
  const { service } = serviceWith([{ steps: [inventedStep], unsupported: [invented, text] }], () => [label("the plate is from Dubai", notTestable)]);
  expect(await service.translate("Vehicles", text)).toMatchObject({ unsupported: [text], steps: [] });
});

it("returns no sentences and no steps when nothing the model listed is in the rule", async () => {
  const { service } = serviceWith([{ steps: [cardStep], unsupported: [invented, "..."] }], cardLabel);
  expect(await service.translate("Dubai plates", cardRule)).toMatchObject({ unsupported: [], steps: [] });
});

const longReply = Array(24).fill("Please review your PoD card details carefully.").join(" ");
const longRule = `If the card has expired\n\nReply “${longReply}”`;
const longLabels = (text: string) => text.startsWith("If") ? cardLabel() : [];

it("keeps a long quoted reply away from the translating model and fills it in from the rule", async () => {
  const { service, translateRule } = serviceWith([{ steps: [{ ...cardStep, summary: "Say [QUOTED TEXT 1]", reply: "[QUOTED TEXT 1]" }] }], longLabels);
  const { steps } = await service.translate("Cards", longRule);
  expect(steps).toMatchObject([{ when: [expired], reply: longReply, replySource: "quoted" }]);
  expect(steps[0].summary).toBe("Say the quoted reply");
  expect(translateRule.mock.calls[0][0]).not.toContain("Please review");
  expect(translateRule.mock.calls[0][0]).toContain("“[QUOTED TEXT 1]”");
});

it("lists a sentence with a long reply in full when the model reports it with the reply left out", async () => {
  const { service } = serviceWith([{ steps: [cardStep], unsupported: ["Reply “[QUOTED TEXT 1]”"] }], longLabels);
  expect((await service.translate("Cards", longRule)).unsupported).toEqual([`Reply “${longReply}”`]);
});

it("keeps nested quotation marks in one sentence", () => {
  expect(ruleSentences("Reply “Select “Renew” now. Then wait.” Otherwise, wait.")).toEqual(["Reply “Select “Renew” now. Then wait.”", "Otherwise, wait."]);
});
