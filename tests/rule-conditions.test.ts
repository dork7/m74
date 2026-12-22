import { describe, expect, it, vi } from "vitest";
import {
  conditionNotes, exactDays, mismatchedSentences, notTestable, readSentenceConditions, ruleSentences, untestableSentences, type CheckedSentence,
} from "../src/server/rule-conditions";
import { createRuleService, type RuleModels, type RuleStore } from "../src/server/rule-service";
import { checkSubjects, evaluateRule, type Condition, type RuleStep } from "../src/rule-steps";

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

const windowed = (words: string, text = `If ${words}, say so.`) => read(text, { words, check: "pod.expiryDate" })!;
const from = (days: number): Condition => (days ? { kind: "onOrAfterToday", field: "pod.expiryDate", days } : { kind: "onOrAfterToday", field: "pod.expiryDate" });

it("reads a time phrase as the exact dates a step must check", () => {
  expect(windowed(podWords, podRule)[0].conditions).toEqual([{ words: podWords, check: "pod.expiryDate", window: { before: -90 } }]);
  expect(windowed("the card expired within the last 30 days")[0].conditions[0].window).toEqual({ from: -30, before: 0 });
  expect(windowed("the card expires within 2 weeks")[0].conditions[0].window).toEqual({ from: 0, before: 15 });
  expect(windowed("the card expired 90 days ago")[0].conditions[0].check).toBe(notTestable);
});

it("matches a window only with a step that checks exactly its bounds, so no bound is dropped or made up", () => {
  const last30 = windowed("the card expired within the last 30 days");
  const soon = windowed("the card expires within 2 weeks");
  expect(mismatchedSentences(windowed(podWords, podRule), [step(daysAgo(-90))])).toEqual([]);
  for (const wrong of [expired, daysAgo(-91), daysAgo(-30), daysAgo(90)]) {
    expect(mismatchedSentences(windowed(podWords, podRule), [step(wrong)])).toEqual([podRule]);
  }
  expect(mismatchedSentences(last30, [step(from(-30), expired)])).toEqual([]);
  // The one-day window the model wrote for "within the last 30 days", and a missing bound.
  expect(mismatchedSentences(last30, [step(from(-30), daysAgo(-29))])).toEqual([last30[0].text]);
  expect(mismatchedSentences(last30, [step(from(-30))])).toEqual([last30[0].text]);
  expect(mismatchedSentences(soon, [step(daysAgo(15))])).toEqual([soon[0].text]);
  expect(mismatchedSentences(soon, [step(from(0), daysAgo(15))])).toEqual([]);
  expect(mismatchedSentences([sentence("If the card has expired, reply.", "pod.expiryDate")], [step(daysAgo(-90))]))
    .toEqual(["If the card has expired, reply."]);
});

it("sets every bound of a window from the rule's words, whatever bounds the model wrote", () => {
  const exact = (words: string, ...model: Condition[]) => exactDays(windowed(words), [step(...model)])[0].when;
  expect(exact(podWords, daysAgo(-91))).toEqual([daysAgo(-90)]);
  expect(exact("the card expired within the last 30 days", daysAgo(-29), from(-30))).toEqual([from(-30), expired]);
  expect(exact("the card expires within 2 weeks", daysAgo(15))).toEqual([from(0), daysAgo(15)]);
  expect(exact("the card expired at least 1 day ago", daysAgo(-1))).toEqual([expired]);
  const other: Condition = { kind: "equals", field: "pod.isRenewable", value: true };
  expect(exact("the card expires within the next 10 days", other, daysAgo(10))).toEqual([other, from(0), daysAgo(11)]);
});

it("keeps a plain expiry check when the rule also has a window on the same date, and picks the nearest window", () => {
  const rule = [
    { text: "A.", conditions: [{ words: "the card expired more than 90 days ago", check: "pod.expiryDate", window: { before: -90 } }] },
    { text: "B.", conditions: [{ words: "the card expired within the last 30 days", check: "pod.expiryDate", window: { from: -30, before: 0 } }] },
    { text: "C.", conditions: [{ words: "the card has expired", check: "pod.expiryDate" }] },
  ];
  expect(exactDays(rule, [step(daysAgo(-91)), step(from(-31), daysAgo(-1)), step(expired)]).map(({ when }) => when))
    .toEqual([[daysAgo(-90)], [from(-30), expired], [expired]]);
});

it("translates a PoD card that expired more than 90 days ago into a check of that day, keeping the quoted reply", async () => {
  const { service } = serviceWith([{ steps: [{ summary: "Expired over 90 days", reply: "Apply for a new card instead of renewing.",
    conditions: [{ kind: "beforeToday", field: "pod.expiryDate", days: "-91" }], quoted: true }] }], () => [label(podWords, "pod.expiryDate")]);
  expect(await service.translate("PoD card renewal blocked", podRule)).toEqual({
    topic: "pod-renew", unsupported: [], model: "test",
    steps: [{ summary: "Expired over 90 days", when: [daysAgo(-90)], reply: "Apply for a new card instead of renewing.", replySource: "quoted" }],
  });
});

it.each([
  ["within the last 30 days", "the PoD card expired within the last 30 days",
    [{ kind: "beforeToday", field: "pod.expiryDate", days: "-29" }, { kind: "onOrAfterToday", field: "pod.expiryDate", days: "-30" }],
    [{ kind: "onOrAfterToday", field: "pod.expiryDate", days: -30 }, { kind: "beforeToday", field: "pod.expiryDate" }]],
  ["within 2 weeks", "the PoD card expires within 2 weeks", [{ kind: "beforeToday", field: "pod.expiryDate", days: "15" }],
    [{ kind: "onOrAfterToday", field: "pod.expiryDate" }, { kind: "beforeToday", field: "pod.expiryDate", days: 15 }]],
])("translates a card that expired or expires %s with both bounds set by code", async (_name, words, modelConditions, when) => {
  const text = `If ${words}, reply "Renew your card now."`;
  const { service, translateRule } = serviceWith([{ steps: [{ summary: "Window", conditions: modelConditions, reply: "Renew your card now.", quoted: true }] }],
    () => [label(words, "pod.expiryDate")]);
  expect(await service.translate("PoD window", text)).toMatchObject({ unsupported: [], steps: [{ when, reply: "Renew your card now.", replySource: "quoted" }] });
  expect(translateRule).toHaveBeenCalledTimes(1);
});

it("lists a time phrase whose bounds the words don't set, and shows no steps", async () => {
  const text = 'If the PoD card expired 90 days ago, reply "Apply for a new card."';
  const { service } = serviceWith([{ steps: [cardStep] }], () => [label("the PoD card expired 90 days ago", "pod.expiryDate")]);
  expect(await service.translate("PoD", text)).toMatchObject({ steps: [], unsupported: [text] });
});

it("lists the PoD sentence when its day count can't be checked, and shows no steps", async () => {
  const months = podRule.replace("90 days", "3 months");
  const { service } = serviceWith([{ steps: [cardStep] }], () => [label(podWords.replace("90 days", "3 months"), "pod.expiryDate")]);
  expect(await service.translate("PoD card renewal blocked", months)).toMatchObject({ topic: "pod-renew", steps: [], unsupported: [months] });
});

const negatedRules = [
  ['If the permit does not expire within 30 days, reply "No renewal is needed yet."', "the permit expires within 30 days"],
  ["Tell the customer to renew now, unless the permit expires in more than 30 days.", "the permit expires in more than 30 days"],
  ['If the PoD card has not expired more than 90 days ago, reply "You can renew it."', "the PoD card expired more than 90 days ago"],
  ["If the permit won't expire in the next 14 days, reply \"No renewal is needed yet.\"", "the permit expires in the next 14 days"],
  ['If the permit is not within 2 weeks of expiry, reply "No renewal is needed yet."', "the permit is within 2 weeks of expiry"],
  ['If the permit hasn’t expired yet, reply "You can still use it."', "the permit is still valid"],
  ['Reply "Renew now." except when the permit expires within 7 days.', "the permit expires within 7 days"],
  ['If the PoD card expired no longer than 30 days ago, reply "Renew your card."', "the PoD card expired 30 days ago"],
] as const;

it.each(negatedRules)("lists a negated date condition however the model labels it: %s", (text, words) => {
  const field = text.includes("PoD") ? "pod.expiryDate" : "permit.expiryDate";
  // The model's own words leave the negation out, label nothing, or pick a record check instead.
  for (const conditions of [[{ words, check: field }], [], [{ words, check: "permit found" }]]) {
    expect(untestableSentences(readSentenceConditions({ sentences: [{ number: 1, conditions }] }, [text])!)).toEqual([text]);
  }
});

it.each(negatedRules)("shows no steps for %s, even when the model translates it as the opposite window", async (text, words) => {
  const field = text.includes("PoD") ? "pod.expiryDate" : "permit.expiryDate";
  const opposite = [{ kind: "onOrAfterToday", field }, { kind: "beforeToday", field, days: "31" }];
  const { service } = serviceWith([{ steps: [{ summary: "Window", conditions: opposite, reply: "Renew now.", quoted: false }] }], () => [label(words, field)]);
  expect(await service.translate("Renewal", text)).toMatchObject({ steps: [], unsupported: [text] });
});

it("still reads a negation that belongs to the quoted reply only", () => {
  const text = 'If the permit expires within 2 weeks, reply "Don\'t wait: renew it now."';
  expect(read(text, { words: "the permit expires within 2 weeks", check: "permit.expiryDate" })![0].conditions[0].window).toEqual({ from: 0, before: 15 });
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

describe("Otherwise steps after a date window", () => {
  const otherwiseRule = (words: string, field = "pod.expiryDate") => ({
    text: `If ${words}, reply "Apply for a new card." Otherwise, reply "Renew your card."`,
    labels: (sentence: string) => (sentence.startsWith("If") ? [label(words, field)] : []),
  });
  const quotedStep = (reply: string, conditions: object[]) => ({ summary: reply, conditions, reply, quoted: true });
  const today = "2026-12-10";
  const repliesOn = (steps: RuleStep[], days: number[], source: "pod" | "permit" = "pod") => days.map((day) => {
    const expiryDate = new Date(Date.parse(`${today}T00:00:00Z`) + day * 86_400_000).toISOString().slice(0, 10);
    const result = evaluateRule(steps, checkSubjects([{ source, label: source, record: { expiryDate, isRenewable: true } as never, status: "found" }])[0], today);
    return result.status === "reply" ? result.text : result.status;
  });

  it.each([
    ["the opposite comparison", [{ kind: "onOrAfterToday", field: "pod.expiryDate", days: "-91" }]],
    ["the same window again", [{ kind: "beforeToday", field: "pod.expiryDate", days: "-90" }]],
    ["no condition", []],
  ])("gives the Otherwise step of a 90-day rule the exact opposite when the model wrote %s", async (_name, otherwise) => {
    const { text, labels } = otherwiseRule(podWords);
    const { service } = serviceWith([{ steps: [quotedStep("Apply for a new card.", [{ kind: "beforeToday", field: "pod.expiryDate", days: "-91" }]),
      quotedStep("Renew your card.", otherwise)] }], labels);
    const { steps, unsupported } = await service.translate("PoD", text);
    expect(unsupported).toEqual([]);
    expect(steps[0].when).toEqual([daysAgo(-90)]);
    expect(repliesOn(steps, [-91, -90, -89, -10, 0])).toEqual(["Apply for a new card.", "Renew your card.", "Renew your card.", "Renew your card.", "Renew your card."]);
  });

  it("checks nothing on an Otherwise step whose opposite is two stretches, so it replies outside the window", async () => {
    const words = "the permit expires within 2 weeks";
    const { text, labels } = otherwiseRule(words, "permit.expiryDate");
    const { service } = serviceWith([{ steps: [quotedStep("Apply for a new card.", [{ kind: "beforeToday", field: "permit.expiryDate", days: "15" }]),
      quotedStep("Renew your card.", [{ kind: "onOrAfterToday", field: "permit.expiryDate", days: "15" }])] }], labels);
    const { steps } = await service.translate("Permit", text);
    expect(steps[1].when).toEqual([]);
    expect(repliesOn(steps, [-89, -1, 0, 14, 15], "permit")).toEqual(["Renew your card.", "Renew your card.", "Apply for a new card.", "Apply for a new card.", "Renew your card."]);
  });

  it("gives an In all other cases step the opposite of a 30-day window", async () => {
    const words = "the permit expired more than 30 days ago";
    const text = `If ${words}, reply "Apply again." In all other cases, reply "Renew."`;
    const { service } = serviceWith([{ steps: [quotedStep("Apply again.", [{ kind: "beforeToday", field: "permit.expiryDate", days: "-30" }]),
      quotedStep("Renew.", [{ kind: "beforeToday", field: "permit.expiryDate", days: "-30" }])] }], (sentence) => (sentence.startsWith("If") ? [label(words, "permit.expiryDate")] : []));
    const { steps } = await service.translate("Permit", text);
    expect(steps.map(({ when }) => when)).toEqual([[{ kind: "beforeToday", field: "permit.expiryDate", days: -30 }],
      [{ kind: "onOrAfterToday", field: "permit.expiryDate", days: -30 }]]);
  });

  it("lists an Otherwise sentence whose step turns round only one of the earlier conditions", async () => {
    const text = 'If the permit expires within 2 weeks and the permit can be renewed, reply "Renew now." Otherwise, reply "Nothing to do yet."';
    const window = { kind: "beforeToday", field: "permit.expiryDate", days: "14" };
    const translation = [quotedStep("Renew now.", [window, { kind: "equals", field: "permit.isRenewable", value: "true" }]),
      quotedStep("Nothing to do yet.", [{ kind: "equals", field: "permit.isRenewable", value: "false" }])];
    const { service } = serviceWith([{ steps: translation }, { steps: translation }], (sentence) => (sentence.startsWith("If")
      ? [label("the permit expires within 2 weeks", "permit.expiryDate"), label("the permit can be renewed", "permit.isRenewable")] : []));
    expect(await service.translate("Permit", text)).toMatchObject({ steps: [], unsupported: ['Otherwise, reply "Nothing to do yet."'] });
  });

  it("never copies a window onto a plain expiry step, and keeps two windows on their own steps", async () => {
    const text = 'If the PoD card expired more than 90 days ago, reply "A." If the PoD card expired within the last 90 days, reply "B." If the PoD card has expired, reply "C." Otherwise, reply "D."';
    const labels = (sentence: string) => sentence.includes("more than") ? [label("the PoD card expired more than 90 days ago", "pod.expiryDate")]
      : sentence.includes("last") ? [label("the PoD card expired within the last 90 days", "pod.expiryDate")]
      : sentence.includes("has expired") ? [label("the PoD card has expired", "pod.expiryDate")] : [];
    const { service } = serviceWith([{ steps: [quotedStep("A.", [{ kind: "beforeToday", field: "pod.expiryDate", days: "-91" }]),
      quotedStep("B.", [{ kind: "onOrAfterToday", field: "pod.expiryDate", days: "-90" }]), quotedStep("C.", [{ kind: "beforeToday", field: "pod.expiryDate" }]),
      quotedStep("D.", [{ kind: "onOrAfterToday", field: "pod.expiryDate" }])] }], labels);
    const { steps, unsupported } = await service.translate("PoD", text);
    expect(unsupported).toEqual([]);
    expect(steps.map(({ when }) => when)).toEqual([[daysAgo(-90)], [from(-90), expired], [expired], [from(0)]]);
    expect(repliesOn(steps, [-91, -90, -1, 0])).toEqual(["A.", "B.", "B.", "D."]);
  });
});

it.each([
  'إذا لم تنتهِ صلاحية البطاقة خلال ٣٠ يومًا، قل "لا حاجة للتجديد."',
  'إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "قدّم طلبًا جديدًا."',
  "If the card expired more than 90 days ago, reply \"Apply.\" ما لم يكن البطاقة صالحة",
])("lists an Arabic date condition or negation: %s", (text) => {
  for (const conditions of [[{ words: text, check: "pod.expiryDate" }], []]) {
    expect(untestableSentences(readSentenceConditions({ sentences: [{ number: 1, conditions }] }, [text])!)).toEqual([text]);
  }
});
