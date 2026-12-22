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
