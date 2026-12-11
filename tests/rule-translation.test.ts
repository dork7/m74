import { describe, expect, it } from "vitest";
import { quotedRepliesKept, readTranslation } from "../src/server/rule-translation";

const text = 'If no PoD card is found, say "We couldn\'t find a PoD card." If the card expired, say "Your card expired on [expiry date]."';
const raw = {
  topic: "pod-renew",
  unsupported: [],
  steps: [
    { summary: "No PoD card", conditions: [{ kind: "found", field: "pod", value: "false" }], reply: "We couldn't find a PoD card.", quoted: true },
    { summary: "Card expired", conditions: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Your card expired on {pod.expiryDate}.", quoted: true },
  ],
};

it("turns the model's strings into typed steps", () => {
  expect(readTranslation(raw, text)).toEqual({
    topic: "pod-renew", unsupported: [],
    steps: [
      { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" },
      { summary: "Card expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Your card expired on {pod.expiryDate}.", replySource: "quoted" },
    ],
  });
});

it("converts values by field type and rejects unknown fields", () => {
  const typed = readTranslation({ ...raw, steps: [{ summary: "Medical", conditions: [{ kind: "equals", field: "permit.serviceId", value: "7" }], reply: "This permit can't be renewed.", quoted: false }] }, text);
  expect(typed?.steps[0].when[0]).toEqual({ kind: "equals", field: "permit.serviceId", value: 7 });
  const unknown = readTranslation({ ...raw, steps: [{ ...raw.steps[1], conditions: [{ kind: "equals", field: "pod.colour", value: "x" }] }] }, text)!;
  expect(unknown.steps).toEqual([]);
  expect(unknown.unsupported[0]).toContain('"pod.colour", which isn\'t a field the portal knows');
});

it("passes unsupported sentences through", () => {
  expect(readTranslation({ ...raw, unsupported: ["if the customer sounds upset"] }, text)?.unsupported).toEqual(["if the customer sounds upset"]);
});

it("keeps quoted replies only when they appear in the text, ignoring placeholders and quote style", () => {
  const steps = readTranslation(raw, text)!.steps;
  expect(quotedRepliesKept(steps, text)).toBe(true);
  expect(quotedRepliesKept(steps, text.replace("couldn't find", "could not locate"))).toBe(false);
  expect(quotedRepliesKept(steps, text.replace(/'/g, "’"))).toBe(true);
});

it("requires the complete quoted passage rather than a substring or words across quotes", () => {
  const quoted = (reply: string) => [{ summary: "Reply", when: [], reply, replySource: "quoted" as const }];
  expect(quotedRepliesKept(quoted("Renew now"), 'Say "Renew now, please."')).toBe(false);
  expect(quotedRepliesKept(quoted("Renew now, please."), 'Say “Renew now, please.”')).toBe(true);
  expect(quotedRepliesKept(quoted("Renew now, please."), 'Say "Renew now" and then "please."')).toBe(false);
  expect(quotedRepliesKept(quoted("Your card expires on {pod.expiryDate}."), 'Say “Your card expires on [expiry date].”')).toBe(true);
  expect(quotedRepliesKept(quoted("Your card expires on {pod.expiryDate}"), 'Say “Your card expires on [expiry date].”')).toBe(false);
  expect(quotedRepliesKept(quoted("Renew now"), "Say 'Renew now'" )).toBe(true);
});

it("reports a reply the model calls quoted but that isn't in the rule text (it blocks saving)", () => {
  const paraphrased = { ...raw, steps: [{ ...raw.steps[0], reply: "Your permit is not eligible for renewal." }] };
  expect(readTranslation(paraphrased, text)?.unsupported[0]).toContain("doesn't match the quoted wording");
  expect(readTranslation(raw, text)?.steps.map((step) => step.replySource)).toEqual(["quoted", "quoted"]);
});

it("drops steps whose reply only says that nothing applies", () => {
  const withFallback = { ...raw, steps: [...raw.steps,
    { summary: "Default case", conditions: [], reply: "applies=no", quoted: false },
    { summary: "Otherwise", conditions: [], reply: "No reply.", quoted: false }] };
  expect(readTranslation(withFallback, text)?.steps).toHaveLength(2);
});

describe("model slips seen with qwen2.5:14b", () => {
  const one = (conditions: object[], reply = "Reply.") =>
    readTranslation({ topic: "any", unsupported: [], steps: [{ summary: "S", conditions, reply, quoted: false }] }, text)!;

  it("repairs unambiguous slips: found on a yes/no field, pod.found as a field, permitCount as a field", () => {
    expect(one([{ kind: "found", field: "permit.isRequestOpen", value: "true" }]).steps[0].when).toEqual([{ kind: "equals", field: "permit.isRequestOpen", value: true }]);
    expect(one([{ kind: "equals", field: "pod.found", value: "false" }]).steps[0].when).toEqual([{ kind: "found", source: "pod", value: false }]);
    expect(one([{ kind: "atLeast", field: "permitCount", value: "> 1" }]).steps[0].when).toEqual([{ kind: "permitCount", atLeast: 2 }]);
    expect(one([{ kind: "permitCount", value: "2" }]).steps[0].when).toEqual([{ kind: "permitCount", atLeast: 2 }]);
  });

  it("reports a step it can't trust instead of failing the whole translation", () => {
    const cases: [object[], string][] = [
      [[{ kind: "equals", field: "permit.serviceId", value: "value7" }], "permit service ID"],
      [[{ kind: "notEquals", field: "pod.expiryDate", value: "" }], "PoD card expiry date"],
      [[{ kind: "oneOf", field: "pod.disabilityTypeId", values: [] }], "disability type"],
      [[{ kind: "equals", field: "pod.colour", value: "red" }], "pod.colour"],
    ];
    for (const [conditions, named] of cases) {
      const translation = one(conditions);
      expect(translation.steps, JSON.stringify(conditions)).toEqual([]);
      expect(translation.unsupported[0]).toMatch(/^Step 1 \("S"\): /);
      expect(translation.unsupported[0]).toContain(named);
    }
  });

  it("reports a reply that is an instruction rather than text for the customer", () => {
    const translation = one([], "applies=yes");
    expect(translation.steps).toEqual([]);
    expect(translation.unsupported[0]).toContain("reply");
  });

  it("ignores unsupported sentences that only say to answer no, skip or unclear", () => {
    const translation = readTranslation({ ...raw, unsupported: [
      "If neither branch applies, answer applies=no and leave the response empty.",
      "If the card lookup failed or expiryDate is missing, answer unclear rather than claiming eligibility.",
      "If the customer sounds upset, apologise.",
    ] }, text)!;
    expect(translation.unsupported).toEqual(["If the customer sounds upset, apologise."]);
  });
});

describe("final review fixes", () => {
  const ruleText = 'If the card can\'t be renewed, say "You cannot renew now." If no card is found, say "No card."';
  const one = (reply: string, quoted: boolean, conditions: object[] = []) =>
    readTranslation({ topic: "pod-renew", unsupported: [], steps: [{ summary: "S", conditions, reply, quoted }] }, ruleText)!;

  it("F2: a quoted reply the model changed blocks saving instead of becoming 'drafted'", () => {
    const changed = one("You may renew now.", true);
    expect(changed.steps).toEqual([]);
    expect(changed.unsupported[0]).toMatch(/^Step 1 \("S"\): its reply doesn't match the quoted wording/);
    expect(one("You cannot renew now.", true).steps[0].replySource).toBe("quoted");
  });

  it("repairs a bare 'found' or 'found.pod' field using the source the rule reads", () => {
    const bare = readTranslation({ topic: "pod-renew", unsupported: [], steps: [
      { summary: "No card", conditions: [{ kind: "equals", field: "found", value: "false" }], reply: "No card.", quoted: true },
      { summary: "Expired", conditions: [{ kind: "equals", field: "found.pod", value: "true" }, { kind: "beforeToday", field: "pod.expiryDate" }], reply: "Expired.", quoted: false },
    ] }, ruleText)!;
    expect(bare.unsupported).toEqual([]);
    expect(bare.steps.map((step) => step.when[0])).toEqual([{ kind: "found", source: "pod", value: false }, { kind: "found", source: "pod", value: true }]);
  });

  it("leaves a bare 'found' unrepaired when the rule reads both permits and cards", () => {
    const both = readTranslation({ topic: "any", unsupported: [], steps: [
      { summary: "No record", conditions: [{ kind: "equals", field: "found", value: "false" }], reply: "No card.", quoted: true },
      { summary: "Mixed", conditions: [{ kind: "beforeToday", field: "pod.expiryDate" }, { kind: "equals", field: "permit.isEditable", value: "false" }], reply: "Mixed reply here.", quoted: false },
    ] }, ruleText)!;
    expect(both.unsupported[0]).toMatch(/^Step 1/);
  });
});
