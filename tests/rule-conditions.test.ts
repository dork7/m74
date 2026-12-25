import { describe, expect, it, vi } from "vitest";
import {
  conditionChecks, conditionNotes, mismatchedSentences, notTestable, readSentenceConditions, ruleSentences, untestableSentences, type CheckedSentence,
} from "../src/server/rule-conditions";
import { dateSentences, statesDateOrTime } from "../src/server/date-sentences";
import { probedDateRules, probedOrdinaryRules } from "./date-probe-wordings";
import { createRuleService, type RuleModels, type RuleStore } from "../src/server/rule-service";
import type { Condition, RuleStep } from "../src/rule-steps";

const renewable: Condition = { kind: "equals", field: "permit.isRenewable", value: true };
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

it("places each answer by its sentence number, since the model doesn't always answer in order", () => {
  // The order an independent check saw from qwen2.5:14b: "edited more than 4 times" belongs to sentence 4, not 1.
  const sentences = ['If no permit is found, reply "Apply first."', "Tell the customer to call us if they need help.",
    "If the customer is angry, apologise.", "If the permit was edited more than 4 times, explain the limit."];
  const shuffled = { sentences: [
    { number: 4, conditions: [{ words: "the permit was edited more than 4 times", check: "permit.editCount" }] },
    { number: 1, conditions: [{ words: "no permit is found", check: "permit found" }] },
    { number: 3, conditions: [{ words: "the customer is angry", check: notTestable }] },
    { number: 2, conditions: [] },
  ] };
  expect(readSentenceConditions(shuffled, sentences)).toEqual([
    { text: sentences[0], conditions: [{ words: "no permit is found", check: "permit found" }] },
    { text: sentences[1], conditions: [] },
    { text: sentences[2], conditions: [{ words: "the customer is angry", check: notTestable }] },
    { text: sentences[3], conditions: [{ words: "the permit was edited more than 4 times", check: "permit.editCount" }] },
  ]);
  for (const numbers of [[1, 1, 3, 4], [1, 2, 3, 5], [0, 1, 2, 3], [1, 2, 3, "4"]]) {
    const raw = { sentences: shuffled.sentences.map((item, index) => ({ ...item, number: numbers[index] })) };
    expect(readSentenceConditions(raw, sentences), JSON.stringify(numbers)).toBeNull();
  }
});

it("lists the right sentence when the model answers out of order", async () => {
  const text = 'If the customer is angry, apologise. If the permit can be renewed, say "Renew your card."';
  const translateRule = vi.fn(async () => ({ topic: "permit-renew", unsupported: [], steps: [cardStep] }));
  // Answers for sentence 2 first, then sentence 1.
  const listRuleConditions = vi.fn(async () => ({ sentences: [
    { number: 2, conditions: [label("the permit can be renewed", "permit.isRenewable")] },
    { number: 1, conditions: [label("the customer is angry", notTestable)] },
  ] }));
  const judgeRuleDates = vi.fn(async (sentences: string[]) => ({ sentences: sentences.map((_, index) => ({ number: index + 1, dated: "no", reason: "" })) }));
  const models = { translateRule, listRuleConditions, judgeRuleDates, summaryModel: () => "test" } as unknown as RuleModels;
  const result = await createRuleService({} as RuleStore, models).translate("Cards", text);
  expect(result.unsupported).toEqual(["If the customer is angry, apologise."]);
  expect(result.steps).toEqual([]);
});

it("reads any date label from the model as untestable, and offers the model no date field", () => {
  for (const check of ["pod.expiryDate", "permit.expiryDate", "permit.approvalEndDate"]) {
    expect(read("If the card has expired, say so.", { words: "the card has expired", check })![0].conditions[0].check).toBe(notTestable);
    expect(conditionChecks).not.toContain(check);
  }
  expect(read("If the permit can be renewed, say so.", { words: "the permit can be renewed", check: "permit.isRenewable" })![0].conditions[0].check)
    .toBe("permit.isRenewable");
});

it("ignores joining words, instructions and words that are only in the quoted reply", () => {
  const text = 'If the permit can be renewed, say "If you are upset, call us."';
  const conditions = read(text, { words: "the permit can be renewed", check: "permit.isRenewable" }, { words: "or", check: notTestable },
    { words: "say", check: notTestable }, { words: "you are upset", check: notTestable })![0].conditions;
  expect(conditions).toEqual([{ words: "the permit can be renewed", check: "permit.isRenewable" }]);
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
  const mixed = sentence("If the permit can be renewed and the customer is angry, apologise.", "permit.isRenewable", notTestable);
  expect(untestableSentences([sentence("If the permit can be renewed.", "permit.isRenewable"), mixed])).toEqual([mixed.text]);
});

it("finds conditions the steps dropped, invented or left out entirely", () => {
  const rule = [sentence("If the permit can be renewed, reply.", "permit.isRenewable"), sentence("If a request is open, reply.", "permit.isRequestOpen")];
  const open: Condition = { kind: "equals", field: "permit.isRequestOpen", value: true };
  const service: Condition = { kind: "equals", field: "permit.serviceId", value: 1 };
  expect(mismatchedSentences(rule, [step(renewable), step(open)])).toEqual([]);
  expect(mismatchedSentences(rule, [step(renewable)])).toEqual([rule[1].text]);
  expect(mismatchedSentences(rule, [step(renewable, service), step(open)])).toEqual([rule[0].text]);
  expect(mismatchedSentences(rule, [step(renewable), step(open), step()])).toEqual(rule.map(({ text }) => text));
  expect(mismatchedSentences([sentence("Tell the customer to wait.")], [step(service)])).toEqual(["Tell the customer to wait."]);
});

it("accepts an unconditional reply, a positive record check and equivalent ways to check that a record exists", () => {
  const card = sentence("If the permit can be renewed, reply.", "permit.isRenewable");
  expect(mismatchedSentences([card, sentence("Otherwise, tell them to wait.")], [step(renewable), step()])).toEqual([]);
  expect(mismatchedSentences([card], [step({ kind: "found", source: "permit", value: true }, renewable)])).toEqual([]);
  expect(mismatchedSentences([sentence("If a permit is found and can be renewed.", "permit found", "permit.isRenewable")], [step(renewable)])).toEqual([]);
});

const label = (words: string, check: string) => ({ words, check });
const cardStep = { summary: "Card", conditions: [{ kind: "equals", field: "permit.isRenewable", value: "true" }], reply: "Renew your card.", quoted: true };
const inventedStep = { summary: "Plate", conditions: [{ kind: "equals", field: "permit.serviceId", value: "1" }], reply: "Only Abu Dhabi plates can be added.", quoted: true };
const alwaysStep = { summary: "Upset", conditions: [], reply: "We are sorry.", quoted: false };

/** A service whose model gives these translations in turn, and labels each sentence with `labels(sentence)`. */
function serviceWith(translations: object[], labels: (sentence: string) => object[]) {
  const translateRule = vi.fn();
  for (const translation of translations) translateRule.mockResolvedValueOnce({ topic: "pod-renew", unsupported: [], ...translation });
  const listRuleConditions = vi.fn(async (sentences: string[]) => ({ sentences: sentences.map((text, index) => ({ number: index + 1, conditions: labels(text) })) }));
  // The date check's model agrees with code here; date-check.test.ts covers it disagreeing or failing.
  const judgeRuleDates = vi.fn(async (sentences: string[]) => ({
    sentences: sentences.map((text, index) => ({ number: index + 1, dated: statesDateOrTime(text) ? "yes" : "no", reason: "Agrees with code." })),
  }));
  const models = { translateRule, listRuleConditions, judgeRuleDates, summaryModel: () => "test" } as unknown as RuleModels;
  return { service: createRuleService({} as RuleStore, models), translateRule, listRuleConditions, judgeRuleDates };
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
    (text) => text === plate ? [label("the plate is from Dubai", notTestable)] : [label("the permit can be renewed", "permit.isRenewable")]);
  const result = await service.translate("Cards", `If the permit can be renewed, say "Renew your card." ${plate}`);
  expect(result.unsupported).toEqual([plate]);
  expect(result.steps).toEqual([]);
});

it("reads the title as the condition when the description has none", async () => {
  const { service } = serviceWith([{ steps: [alwaysStep] }], (text) => text === "Dubai plates" ? [label("Dubai plates", notTestable)] : []);
  expect((await service.translate("Dubai plates", "Reply “We are sorry.”")).unsupported).toEqual(["Dubai plates"]);
});

const cardRule = 'If the permit can be renewed, say "Renew your card."';
const cardLabel = () => [label("the permit can be renewed", "permit.isRenewable")];
const withInvented = { ...cardStep, conditions: [...cardStep.conditions, ...inventedStep.conditions] };

it("translates a checkable rule once more when the steps don't match its conditions", async () => {
  const { service, translateRule } = serviceWith([{ steps: [withInvented] }, { steps: [cardStep] }], cardLabel);
  expect(await service.translate("Cards", cardRule)).toMatchObject({ steps: [{ when: [renewable], replySource: "quoted" }], unsupported: [] });
  expect(translateRule.mock.calls[1][0]).toContain('- "the permit can be renewed" -> permit.isRenewable');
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
const longRule = `If the permit can be renewed\n\nReply “${longReply}”`;
const longLabels = (text: string) => text.startsWith("If") ? cardLabel() : [];

it("keeps a long quoted reply away from the translating model and fills it in from the rule", async () => {
  const { service, translateRule } = serviceWith([{ steps: [{ ...cardStep, summary: "Say [QUOTED TEXT 1]", reply: "[QUOTED TEXT 1]" }] }], longLabels);
  const { steps } = await service.translate("Cards", longRule);
  expect(steps).toMatchObject([{ when: [renewable], reply: longReply, replySource: "quoted" }]);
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

it("lists an Otherwise sentence whose step checks a condition instead of none", async () => {
  const text = 'If the permit can be renewed and a request is open, reply "Renew now." Otherwise, reply "Nothing to do yet."';
  const quotedStep = (reply: string, conditions: object[]) => ({ summary: reply, conditions, reply, quoted: true });
  const translation = [quotedStep("Renew now.", [{ kind: "equals", field: "permit.isRenewable", value: "true" }, { kind: "equals", field: "permit.isRequestOpen", value: "true" }]),
    quotedStep("Nothing to do yet.", [{ kind: "equals", field: "permit.isRenewable", value: "false" }])];
  const { service, translateRule } = serviceWith([{ steps: translation }, { steps: translation }], (sentence) => (sentence.startsWith("If")
    ? [label("the permit can be renewed", "permit.isRenewable"), label("a request is open", "permit.isRequestOpen")] : []));
  expect(await service.translate("Permit", text)).toMatchObject({ steps: [], unsupported: ['Otherwise, reply "Nothing to do yet."'] });
  expect(translateRule.mock.calls[1][0]).toContain('Give the step for an "Otherwise" or "In all other cases" sentence no conditions.');
});

it("translates a non-date rule with an Otherwise step that checks nothing", async () => {
  const text = 'If no permit is found, reply "Apply for a permit." Otherwise, reply "Renew your permit."';
  const { service } = serviceWith([{ steps: [
    { summary: "No permit", conditions: [{ kind: "found", field: "permit", value: "false" }], reply: "Apply for a permit.", quoted: true },
    { summary: "Otherwise", conditions: [], reply: "Renew your permit.", quoted: true },
  ] }], (sentence) => (sentence.startsWith("If") ? [label("no permit is found", "permit found")] : []));
  expect(await service.translate("Permit renewal", text)).toMatchObject({ unsupported: [], steps: [
    { when: [{ kind: "found", source: "permit", value: false }], reply: "Apply for a permit.", replySource: "quoted" },
    { when: [], reply: "Renew your permit.", replySource: "quoted" },
  ] });
});

// Every date wording that an earlier version translated wrongly, and more. Date and time conditions are blocked for now.
const dateRules = [
  'If the PoD card expired more than 90 days ago, reply "Apply for a new card instead of renewing."',
  'If the PoD card expired 90 days ago, reply "Apply for a new card."',
  'If the PoD card expired within the last 30 days, reply "Renew your card now."',
  'If the permit expires within 30 days, reply "Renew now."',
  'If the permit expires within 2 weeks, reply "Renew now."',
  'If the PoD card has expired, reply "Renew your card."',
  'If the PoD card is still valid, reply "No action needed."',
  'If the permit does not expire within 30 days, reply "No renewal is needed yet."',
  "Tell the customer to renew now, unless the permit expires in more than 30 days.",
  'If the permit hasn’t expired yet, reply "You can still use it."',
  'If the PoD card expired no longer than 30 days ago, reply "Renew your card."',
  'Reply "Renew now." except when the permit expires within 7 days.',
  'If the permit expires within 3 months, reply "Renew soon."',
  'If the permit was issued before 1 May 2025, reply "Apply again."',
  'If the permit was issued after 2024-05-01, reply "Renew."',
  'If the card expired recently, reply "Renew."',
  'If the application was submitted today, reply "Please wait."',
  'If the request has been open for a year, reply "Contact us."',
  'إذا لم تنتهِ صلاحية البطاقة خلال ٣٠ يومًا، قل "لا حاجة للتجديد."',
  'إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "قدّم طلبًا جديدًا."',
  'إذا كانت البطاقة صالحة، قل "لا حاجة للتجديد."',
  'إذا قدم الطلب قبل شهر، قل "انتظر."',
];

describe("date and time conditions are blocked", () => {
  it.each(dateRules)("finds a date or time condition in: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(true);
  });

  it.each([
    'If no PoD card is found, reply "Your card expires on {pod.expiryDate}. Renew it within 30 days."',
    'If the customer has a second permit, reply "Only one permit is allowed."',
    'If the request failed due to an error, reply "Please try again."',
    'If the permit was edited more than 4 times, reply "You have reached the limit."',
    'إذا لم يتم العثور على تصريح، قل "قدّم طلبًا جديدًا خلال ٣٠ يومًا."',
    "PoD card renewal",
  ])("doesn't find one in the conditions of: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(false);
  });

  it.each(dateRules)("lists %s with no steps, without translating it", async (text) => {
    const window = [{ kind: "onOrAfterToday", field: "permit.expiryDate" }, { kind: "beforeToday", field: "permit.expiryDate" }];
    const { service, translateRule, listRuleConditions } = serviceWith([{ steps: [
      { summary: "Window", conditions: window, reply: "Renew now.", quoted: false },
    ] }], () => [label(text, "permit.expiryDate")]);
    expect(await service.translate("Renewal", text)).toEqual({ topic: "any", steps: [], unsupported: [text], dateQuestion: [], model: "test" });
    expect(translateRule).not.toHaveBeenCalled();
    expect(listRuleConditions).not.toHaveBeenCalled();
  });

  it.each([
    ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." Otherwise, reply "Renew your card."',
      ['If the PoD card expired more than 90 days ago, reply "Apply for a new card."', 'Otherwise, reply "Renew your card."']],
    ['If the permit expired more than 30 days ago, reply "Apply for a new permit." In all other cases, reply "Renew your permit."',
      ['If the permit expired more than 30 days ago, reply "Apply for a new permit."', 'In all other cases, reply "Renew your permit."']],
    ['If the PoD card expired more than 90 days ago, reply "Apply for a new card." If the PoD card expired within the last 90 days, reply "Renew your card." Otherwise, reply "Your card is still valid."',
      ['If the PoD card expired more than 90 days ago, reply "Apply for a new card."', 'If the PoD card expired within the last 90 days, reply "Renew your card."',
        'Otherwise, reply "Your card is still valid."']],
    ['If the permit expires within 30 days, reply "Renew now." If the permit expires within 60 days, reply "Renew soon."',
      ['If the permit expires within 30 days, reply "Renew now."', 'If the permit expires within 60 days, reply "Renew soon."']],
    ['If no permit is found, reply "Apply." If the permit expires within 2 weeks, reply "Renew now." وإلا، reply "Nothing to do yet."',
      ['If the permit expires within 2 weeks, reply "Renew now." وإلا، reply "Nothing to do yet."']],
  ])("lists every dated sentence of a rule with several steps: %s", async (text, listed) => {
    const { service, translateRule } = serviceWith([{ steps: [alwaysStep] }], () => []);
    expect(await service.translate("Renewal", text)).toMatchObject({ steps: [], unsupported: listed });
    expect(translateRule).not.toHaveBeenCalled();
  });

  it("lists a title with a date condition", async () => {
    const { service } = serviceWith([{ steps: [alwaysStep] }], () => []);
    expect(await service.translate("Expired PoD card", 'Reply "Renew your card."')).toMatchObject({ steps: [], unsupported: ["Expired PoD card"] });
  });

  it("shows no steps when the model makes up a date step for a rule without date words", async () => {
    const text = 'If a PoD card is found, reply "Renew your card."';
    const { service } = serviceWith([{ steps: [
      { summary: "Card", conditions: [{ kind: "found", field: "pod", value: "true" }, { kind: "beforeToday", field: "pod.expiryDate" }], reply: "Renew your card.", quoted: true },
    ] }, { steps: [
      { summary: "Card", conditions: [{ kind: "found", field: "pod", value: "true" }, { kind: "equals", field: "pod.expiryDate", value: "2026-01-01" }], reply: "Renew your card.", quoted: true },
    ] }], () => [label("a PoD card is found", "PoD card found")]);
    const result = await service.translate("PoD card renewal", text);
    expect(result.steps).toEqual([]);
    expect(result.unsupported).toEqual([text]);
  });

  // Wordings an independent check found that a keyword list had missed.
  const missedWordings = [
    'If the permit ran out, reply "Apply again."',
    'If the permit ends on 5/3, reply "Renew now."',
    'If the card was issued this morning, reply "Please wait."',
    'If the permit was cancelled in the past, reply "Apply again."',
    'If the permit ends in Q3, reply "Renew soon."',
    'If the request is 48h old, reply "We are checking."',
    'If the card is 30d past its end, reply "Apply again."',
    'If the permit hasn\'t started yet, reply "Please wait."',
    'If the renewal is upcoming, reply "Renew soon."',
    'If the renewal is late, reply "Renew now."',
    'If the permit is not active now, reply "Apply again."',
    'If the card is no longer current, reply "Apply again."',
    'إذا كانت البطاقة تنتهي في ٠٥/٠٣/٢٠٢٦، قل "جدد البطاقة."',
    'إذا مضت سنتان على التصريح، قل "قدم طلبًا جديدًا."',
    'إذا مرت ساعتان على الطلب، قل "نحن نراجع طلبك."',
    'إذا انقضت صلاحية البطاقة، قل "جدد البطاقة."',
    'إذا تم إلغاء التصريح في الشهر الماضي، قل "قدم طلبًا جديدًا."',
    // Further wordings found while widening the check.
    'If the permit has elapsed, reply "Apply again."',
    'If the card is outdated, reply "Apply again."',
    'If the card was renewed in Ramadan, reply "Please wait."',
    'If the permit is exp., reply "Renew now."',
    'If the request has been pending for a while, reply "We are checking."',
    'If the card is 2 yo, reply "Apply again."',
    'إذا مضى عام على التصريح، قل "قدم طلبًا جديدًا."',
    'إذا صدرت البطاقة في مارس، قل "جدد البطاقة."',
    'إذا كانت البطاقة حديثة، قل "يرجى الانتظار."',
  ];

  it.each(missedWordings)("lists %s with no steps, even when the model maps it to a non-date field", async (text) => {
    const { service, translateRule, listRuleConditions } = serviceWith([{ steps: [
      { summary: "Not renewable", conditions: [{ kind: "equals", field: "permit.isRenewable", value: "false" }], reply: "Apply again.", quoted: false },
    ] }], () => [label(text, "permit.isRenewable")]);
    expect(await service.translate("Renewal", text)).toMatchObject({ steps: [], unsupported: [text] });
    expect(translateRule).not.toHaveBeenCalled();
    expect(listRuleConditions).not.toHaveBeenCalled();
  });

  it("reads a condition label whose words state a time as untestable, and never drops it", () => {
    const text = "If the request is open and it ran out, apologise.";
    for (const words of ["it ran out", "the card is 30d past its end", "مضت سنتان"]) {
      expect(read(text, { words, check: "permit.isRenewable" })![0].conditions).toEqual([{ words, check: notTestable }]);
    }
    // Words of a quoted reply still aren't a condition, even with a time word.
    expect(read('If a card is found, say "Renew now."', { words: "Renew now", check: notTestable })![0].conditions).toEqual([]);
  });

  it("keeps a sentence blocked when the translating model lists it, whatever code thinks of it", async () => {
    const text = 'If the permit is paused, reply "Please wait."';
    const { service } = serviceWith([{ steps: [
      { summary: "Paused", conditions: [{ kind: "equals", field: "permit.isRequestOpen", value: "true" }], reply: "Please wait.", quoted: true },
    ], unsupported: [text] }], () => [label("the permit is paused", "permit.isRequestOpen")]);
    expect(await service.translate("Paused", text)).toMatchObject({ steps: [], unsupported: [text] });
  });

  it("keeps the dated sentences in rule order, once each", () => {
    expect(dateSentences(["A card expired.", "No card.", "A card expired.", "Within 30 days."])).toEqual(["A card expired.", "Within 30 days."]);
  });
});

describe("quoted replies in translation", () => {
  const arabic = 'إذا لم يتم العثور على تصريح، قل "أعد التقديم"';
  const noPermit = [{ kind: "found", field: "permit", value: "false" }];
  const labels = () => [label("لم يتم العثور على تصريح", "permit found")];

  it("lists a sentence whose Arabic quote the model replaced with an English draft, and shows no steps", async () => {
    const { service } = serviceWith([{ topic: "permit-apply", steps: [
      { summary: "No permit", conditions: noPermit, reply: "Please renew your permit.", quoted: false },
    ] }], labels);
    expect(await service.translate("Permit", arabic)).toMatchObject({ steps: [], unsupported: [arabic] });
  });

  it("keeps an Arabic quote word for word when the model copies it", async () => {
    const { service } = serviceWith([{ topic: "permit-apply", steps: [
      { summary: "No permit", conditions: noPermit, reply: "أعد التقديم", quoted: false },
    ] }], labels);
    expect(await service.translate("Permit", arabic)).toMatchObject({ unsupported: [],
      steps: [{ when: [{ kind: "found", source: "permit", value: false }], reply: "أعد التقديم", replySource: "quoted" }] });
  });
});

describe("probed wordings through translation, with a model that always returns steps", () => {
  const renewable = { summary: "Renewable", conditions: [{ kind: "equals", field: "permit.isRenewable", value: "true" }], reply: "Renew.", quoted: false };

  it.each(probedDateRules)("lists %s with no steps and never translates it", async (text) => {
    const { service, translateRule, listRuleConditions } = serviceWith([{ steps: [renewable] }], () => [label(text, "permit.isRenewable")]);
    const result = await service.translate("Renewal", text);
    expect(result.steps).toEqual([]);
    expect(result.unsupported).toContain(text);
    expect(translateRule).not.toHaveBeenCalled();
    expect(listRuleConditions).not.toHaveBeenCalled();
  });

  it.each(probedOrdinaryRules)("translates the ordinary rule %s", async (text) => {
    const { service, translateRule } = serviceWith([{ steps: [renewable] }, { steps: [renewable] }], () => [label(text, "permit.isRenewable")]);
    await service.translate("Renewal", text);
    expect(translateRule).toHaveBeenCalled();
  });
});
