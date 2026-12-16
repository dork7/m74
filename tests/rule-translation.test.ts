import { expect, it } from "vitest";
import { labelReplySources, quotedRepliesKept, readTranslation } from "../src/server/rule-translation";

const description = 'If no PoD card is found, say “We couldn’t find a PoD card.” If the card expired, say “Your card expired on [expiry date]. Apply again.”';
const raw = {
  topic: "pod-renew",
  unsupported: [],
  steps: [
    { summary: "No PoD card", conditions: [{ kind: "found", field: "pod", value: "false" }], reply: "We couldn't find a PoD card.", quoted: true },
    { summary: "Card expired", conditions: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Your card expired on {pod.expiryDate}. Apply again.", quoted: true },
  ],
};

it("turns the model's strings into ordered, typed steps", () => {
  expect(readTranslation(raw)).toEqual({
    topic: "pod-renew", unsupported: [],
    steps: [
      { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: raw.steps[0].reply, replySource: "quoted" },
      { summary: "Card expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: raw.steps[1].reply, replySource: "quoted" },
    ],
  });
  const typed = readTranslation({ ...raw, steps: [{
    summary: "Medical", conditions: [{ kind: "oneOf", field: "permit.ServiceId", values: ["7", "8"] }], reply: "Apply again.", quoted: false,
  }] });
  expect(typed?.steps[0].when).toEqual([{ kind: "oneOf", field: "permit.serviceId", values: [7, 8] }]);
});

it.each([
  { kind: "equals", field: "pod.colour", value: "red" },
  { kind: "equals", field: "permit.isEditable", value: "maybe" },
  { kind: "atMost", field: "pod.expiryDate", value: "7" },
  { kind: "guess", field: "pod.expiryDate" },
  null,
])("rejects an invalid translated condition %j", (condition) => {
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[1], conditions: [condition] }] })).toBeNull();
});

it("rejects malformed steps and unsupported sentences, and allows unsupported-only results", () => {
  expect(readTranslation({ ...raw, steps: [null] })).toBeNull();
  expect(readTranslation({ ...raw, unsupported: [null] })).toBeNull();
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[0], quoted: "true" }] })).toBeNull();
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[0], reply: "{pod.colour}" }] })).toBeNull();
  const unsupported = ["if the customer sounds upset"];
  expect(readTranslation({ ...raw, unsupported })?.unsupported).toEqual(unsupported);
  expect(readTranslation({ ...raw, steps: [], unsupported })).toEqual({ topic: "pod-renew", steps: [], unsupported });
  expect(readTranslation({ ...raw, steps: [] })).toBeNull();
});

it("rejects model steps that exceed storage limits after masking", () => {
  const summary = `${"x".repeat(192)} plate 7`;
  const reply = `${"x".repeat(1992)} plate 7`;
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[0], summary }] })).toBeNull();
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[0], reply }] })).toBeNull();
});

it("keeps quoted text despite differences in quotes, spacing and placeholders", () => {
  const steps = readTranslation(raw)!.steps;
  expect(quotedRepliesKept(steps, description.replace("Apply again", "Apply    again"))).toBe(true);
  expect(quotedRepliesKept(steps, description.replace("couldn’t find", "could not locate"))).toBe(false);
  expect(quotedRepliesKept(steps, description.replace("[expiry date]", "15 May 2026. Do not reapply until tomorrow"))).toBe(false);
});

const noCard = raw.steps[0];
const expired = raw.steps[1];
const labelled = (steps: object[], text: string) => labelReplySources(readTranslation({ ...raw, steps })!.steps, text);
const sources = (steps: object[], text: string) => labelled(steps, text).map((step) => step.replySource);

it("treats a described reply as drafted when the model calls it quoted", () => {
  const described = { ...noCard, reply: "Please visit the PoD centre.", quoted: true };
  for (const text of [
    "No PoD card found: apologise and direct them to the PoD centre.",
    "If the customer's card isn't found, tell them where the customers' centre is.",
  ]) {
    const steps = labelled([described], text);
    expect(steps[0].replySource).toBe("drafted");
    expect(quotedRepliesKept(steps, text)).toBe(true);
  }
});

it("labels quoted and described replies separately in one rule", () => {
  const renew = { ...expired, reply: "Please renew your card.", quoted: true };
  expect(sources([noCard, renew], "If no card is found, say “We couldn’t find a PoD card.” If it expired, ask them to renew it.")).toEqual(["quoted", "drafted"]);
  const active = { ...noCard, conditions: [{ kind: "equals", field: "permit.permitStatus", value: "Active" }], reply: "You can use your permit.", quoted: true };
  expect(sources([active], 'If the status is "Active", explain that they can use the permit.')).toEqual(["drafted"]);
});

it("treats the agent's own words as quoted when the model calls them drafted", () => {
  expect(sources(raw.steps.map((step) => ({ ...step, quoted: false })), description)).toEqual(["quoted", "quoted"]);
});

it("still refuses a quoted reply that the model changed", () => {
  for (const text of [
    'If no card is found, say "We could not locate a PoD card."',
    "If no card is found, say 'We couldn't locate a PoD card.'",
    "If no card is found, say «We could not locate a PoD card.»",
    'If no card is found, say "We could not locate a PoD card.',
  ]) {
    const steps = labelled([noCard], text);
    expect(steps[0].replySource).toBe("quoted");
    expect(quotedRepliesKept(steps, text)).toBe(false);
  }
});
