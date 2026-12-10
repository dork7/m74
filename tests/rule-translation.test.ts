import { expect, it } from "vitest";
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
  expect(readTranslation(raw)).toEqual({
    topic: "pod-renew", unsupported: [],
    steps: [
      { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" },
      { summary: "Card expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Your card expired on {pod.expiryDate}.", replySource: "quoted" },
    ],
  });
});

it("converts values by field type and rejects unknown fields", () => {
  const typed = readTranslation({ ...raw, steps: [{ summary: "Medical", conditions: [{ kind: "equals", field: "permit.serviceId", value: "7" }], reply: "No.", quoted: false }] });
  expect(typed?.steps[0].when[0]).toEqual({ kind: "equals", field: "permit.serviceId", value: 7 });
  expect(readTranslation({ ...raw, steps: [{ ...raw.steps[1], conditions: [{ kind: "equals", field: "pod.colour", value: "x" }] }] })).toBeNull();
});

it("passes unsupported sentences through", () => {
  expect(readTranslation({ ...raw, unsupported: ["if the customer sounds upset"] })?.unsupported).toEqual(["if the customer sounds upset"]);
});

it("keeps quoted replies only when they appear in the text, ignoring placeholders and quote style", () => {
  const steps = readTranslation(raw)!.steps;
  expect(quotedRepliesKept(steps, text)).toBe(true);
  expect(quotedRepliesKept(steps, text.replace("couldn't find", "could not locate"))).toBe(false);
  expect(quotedRepliesKept(steps, text.replace(/'/g, "’"))).toBe(true);
});
