import { expect, it } from "vitest";
import { quotedRepliesKept, readTranslation } from "../src/server/rule-translation";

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
