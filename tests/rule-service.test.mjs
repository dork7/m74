import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openRuleStore } from "../src/server/rule-store.mjs";
import { createRuleService } from "../src/server/rule-service";
import { scoring } from "../src/server/text-scoring";

// Fake embeddings: the rule sits on one axis and the ticket at a fixed angle from it, so their
// meaning similarity is exactly `ticketSimilarity`.
const ruleText = "The customer cannot add a vehicle registered in Dubai to a parking permit application.";
const ticketText = "Customer tried to add their Dubai car to the parking permit but the system refused it.";
const ticketSimilarity = 0.68;
const fakeVector = (text) => (/registered/i.test(text) ? [1, 0] : [ticketSimilarity, Math.sqrt(1 - ticketSimilarity ** 2)]);

let directory;
let store;
let rules;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "rule-service-"));
  store = openRuleStore(join(directory, "rules.sqlite"));
  rules = createRuleService(store, { embedModel: () => "fake-embed", embedTexts: vi.fn(async (texts) => texts.map(fakeVector)) });
});

afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

it("matches rules at their own threshold, below the stricter resolution threshold", async () => {
  const { id } = await rules.add({ title: "Dubai vehicles", message: "Dubai plates are not eligible.", appliesWhen: ruleText });
  const found = await rules.match(ticketText);
  expect(found.threshold).toBe(0.45);
  expect(found.textMatches.map(({ rule }) => rule.id)).toEqual([id]);
  const [matched] = found.textMatches;
  expect(matched.score).toBeGreaterThanOrEqual(0.45);
  expect(matched.score).toBeLessThan(scoring.hybridThreshold);
});

it("does not match a rule on ticket-template wording alone", async () => {
  // Wording like legacy RULE-0005: about applying for a POD parking permit, not about any one problem.
  const eligibility = "When a customer wants to apply for a POD parking permit with specific needs, check that the user has a valid POD card. " +
    "If the POD card is expired, the user needs to renew it before applying for a POD parking permit.";
  const otpTicket = "Dear Team,\n\nThe user has reported a technical issue while applying for a Parking Permit for People of Determination with Specific Needs.\n\n" +
    "The OTP code sent by SMS never arrives, so the user cannot sign the declaration.\n\nKindly investigate and advise.";
  const vectors = (texts) => texts.map((text) => (/registered/i.test(text) ? [0, 1] : [1, 0])); // Same meaning: only the gate can refuse.
  const sameMeaning = createRuleService(store, { embedModel: () => "fake-embed", embedTexts: vi.fn(async (texts) => vectors(texts)) });
  const { id } = await sameMeaning.add({ title: "Issuing a Parking Permit for People of Determination", message: "Renew the card first.", appliesWhen: eligibility });
  const found = await sameMeaning.match(otpTicket);
  expect(found.textMatches.map(({ rule }) => rule.id)).not.toContain(id);
  const real = await sameMeaning.match("The user has reported a technical issue while applying for a POD parking permit: the POD card is expired and renewal fails.");
  expect(real.textMatches.map(({ rule }) => rule.id)).toContain(id);
});

it("does not match a rule on common interface words such as error and message", async () => {
  const eligibility = "If the POD card is expired, the error message will be: 'Your POD card has expired and you need to renew it.'";
  const sameMeaning = createRuleService(store, { embedModel: () => "fake-embed", embedTexts: vi.fn(async (texts) => texts.map(() => [1, 0])) });
  const { id } = await sameMeaning.add({ title: "Issuing a Parking Permit for People of Determination", message: "Renew the card first.", appliesWhen: eligibility });
  const found = await sameMeaning.match("Dear Team,\n\nThe user has reported a technical issue while applying for a Parking Permit for People of Determination with Specific Needs.\n\n" +
    "An error message appears on the OTP screen and the code is never sent.");
  expect(found.textMatches.map(({ rule }) => rule.id)).not.toContain(id);
});
