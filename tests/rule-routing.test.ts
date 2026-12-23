import { expect, it } from "vitest";
import { createRuleService, type RuleModels, type RuleStore } from "../src/server/rule-service";
import type { Rule } from "../src/rules";

const rule = (id: string, title: string, appliesWhen: string, aiData: Rule["aiData"]) => ({
  id, title, appliesWhen, aiData, message: "", service: null, active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: null, updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
  searchText: `${title}. ${appliesWhen}`, embedModel: null, vector: null,
});

const saved = [
  rule("RULE-0001", "Replace Parking permit", "When the user asks to modify a permit, check whether the PoD card expired. Please renew the card first.", ["permit", "pod"]),
  rule("RULE-0002", "Renew parking permit", "If the user wants to renew a permit, check isRenewable.", ["permit"]),
  rule("RULE-0003", "POD card rules", "Before the user applies for this service, check that the PoD card exists and is valid. If it has expired, ask them to renew it.", ["pod"]),
  rule("RULE-0004", "Renew POD card", "Before the user renews a PoD card, check whether it has expired.", ["pod"]),
];

const store = { active: () => saved, setVector: () => undefined } as unknown as RuleStore;
const models = { embedModel: () => "test", embedTexts: async () => { throw new Error("unavailable"); } } as unknown as RuleModels;

it("routes renewal and application issues to rules for the right action", async () => {
  const service = createRuleService(store, models);
  const matches = async (issue: string) => (await service.match(issue)).textMatches.map(({ rule }) => rule.id);
  expect(await matches("I want to renew my parking permit.")).toEqual(["RULE-0002"]);
  expect(await matches("I want to renew my PoD card.")).toEqual(["RULE-0004"]);
  expect(await matches("Can I apply for a PoD service?")).toEqual(["RULE-0003"]);
});

it("does not route on the action named only in the ticket's framing", async () => {
  const applyRule = rule("RULE-0005", "Apply for parking permit", "When the user applies for a permit, check the vehicle plate.", ["permit"]);
  const service = createRuleService({ active: () => [applyRule], setVector: () => undefined } as unknown as RuleStore, models);
  const matches = async (issue: string) => (await service.match(issue)).textMatches.map(({ rule }) => rule.id);
  expect(await matches("The user has reported a technical issue while applying for a Parking Permit. The OTP code never arrives.")).toEqual([]);
  expect(await matches("I want to apply for a parking permit.")).toEqual(["RULE-0005"]);
});
