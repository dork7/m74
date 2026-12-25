import { describe, expect, it } from "vitest";
import { labelReplySources, lostQuoteSentences, quotedRepliesKept, readTranslation } from "../src/server/rule-translation";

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

const noCard = raw.steps[0];
const expired = raw.steps[1];
const labelled = (steps: object[], text: string) => labelReplySources(readTranslation({ ...raw, steps })!.steps, text);
const sources = (steps: object[], text: string) => labelled(steps, text).map((step) => step.replySource);

it("takes quoted text from the rule despite differences in quotes, spacing and placeholders", () => {
  const text = description.replace("Apply again", "Apply    again");
  const steps = labelled(raw.steps, text);
  expect(steps.map(({ reply }) => reply)).toEqual(["We couldn’t find a PoD card.", "Your card expired on {pod.expiryDate}. Apply    again."]);
  expect(quotedRepliesKept(steps, text)).toBe(true);
  // Save takes nothing but the rule's own words, so the model's version isn't enough.
  expect(quotedRepliesKept(readTranslation(raw)!.steps, text)).toBe(false);
  for (const changed of [text.replace("couldn’t find", "could not locate"), text.replace("[expiry date]", "15 May 2026. Do not reapply until tomorrow")]) {
    expect(quotedRepliesKept(steps, changed)).toBe(false);
  }
});

it("refuses a reply that lost part of its quote, whatever the model or the browser calls it", () => {
  const sentence = "Please review your PoD card details carefully.";
  const text = `If no PoD card is found\n\nReply “${Array(24).fill(sentence).join(" ")}”`;
  const lost = { ...noCard, reply: Array(23).fill(sentence).join(" ") };
  for (const quoted of [true, false]) {
    const steps = labelled([{ ...lost, quoted }], text);
    expect(steps[0].replySource).toBe("quoted");
    expect(quotedRepliesKept(steps, text)).toBe(false);
    expect(quotedRepliesKept(readTranslation({ ...raw, steps: [{ ...lost, quoted }] })!.steps, text)).toBe(false);
  }
  const short = { ...noCard, reply: "Renew it." };
  for (const quoted of [true, false]) expect(quotedRepliesKept(labelled([{ ...short, quoted }], 'If no card is found, say "Sorry. Renew it."'), 'If no card is found, say "Sorry. Renew it."')).toBe(false);
});

it("drops a full stop the model added to a quote, and refuses other words added to one", () => {
  const text = 'If no card is found, say "No card was found"';
  expect(labelled([{ ...noCard, reply: "No card was found." }], text)).toMatchObject([{ reply: "No card was found", replySource: "quoted" }]);
  for (const quoted of [true, false]) {
    const steps = labelled([{ ...noCard, reply: "No card was found. Call us.", quoted }], text);
    expect(quotedRepliesKept(steps, text)).toBe(false);
  }
});

it("allows a drafted reply that mentions a quoted name", () => {
  for (const verb of ["explain that", "tell them"]) {
    const text = `If no card is found, ${verb} the "Modify" button is not available.`;
    expect(sources([{ ...noCard, reply: "You can't use this button yet.", quoted: false }], text)).toEqual(["drafted"]);
  }
});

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

describe("Arabic and other short quoted replies", () => {
  const arabic = 'إذا لم يتم العثور على تصريح، قل "أعد التقديم"';
  const draft = { ...noCard, reply: "Please renew your permit.", quoted: false };

  it.each(["قل", "رد", "أجب", "اكتب", "أرسل", "أخبره", "وقل", "فأرسل"])("keeps a quote after the reply verb %s and refuses a drafted replacement", (verb) => {
    const text = `إذا لم يتم العثور على تصريح، ${verb} "أعد التقديم"`;
    const steps = labelled([draft], text);
    expect(steps[0].replySource).toBe("quoted");
    expect(quotedRepliesKept(steps, text)).toBe(false);
    const copied = labelled([{ ...noCard, reply: "أعد التقديم", quoted: false }], text);
    expect(copied).toMatchObject([{ reply: "أعد التقديم", replySource: "quoted" }]);
    expect(quotedRepliesKept(copied, text)).toBe(true);
  });

  it("refuses a drafted replacement for a quote that ends its clause, in any language", () => {
    for (const text of ['If no card is found, "No card was found."', arabic.replace("قل ", ""), 'إذا لم يتم العثور على تصريح: «أعد التقديم».']) {
      expect(quotedRepliesKept(labelled([draft], text), text)).toBe(false);
    }
  });

  it("still allows a drafted reply around a quoted Arabic name", () => {
    const text = 'إذا لم يتم العثور على بطاقة، اشرح أن زر "تعديل" غير متاح.';
    const steps = labelled([{ ...draft, reply: "The Modify button isn't available." }], text);
    expect(steps[0].replySource).toBe("drafted");
    expect(quotedRepliesKept(steps, text)).toBe(true);
  });

  it("names the sentence whose quote was lost", () => {
    const text = `If a card is found, say "Renew it." ${arabic}`;
    const steps = labelled([{ ...noCard, reply: "Renew it." }, draft], text);
    expect(lostQuoteSentences(steps, text, ['If a card is found, say "Renew it."', arabic])).toEqual([arabic]);
  });
});
