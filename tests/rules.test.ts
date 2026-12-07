import { expect, it } from "vitest";
import type { IssueLookupResponse } from "../src/permits";
import type { Rule, RuleMatches } from "../src/rules";
import { applicableRules, conditionEvidence, describeCondition, lookupRecords, parseDate, recordsForAi, valuesAt } from "../src/rules";

const today = new Date(2026, 11, 7);

const rule = (overrides: Partial<Rule>): Rule => ({
  id: "RULE-0001", title: "Rule", appliesWhen: null, message: "Message", service: null, condition: null, aiData: [], active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: null, updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
  ...overrides,
});

// Invalid fixture IDs (year 0000); never real Emirates IDs.
const response: IssueLookupResponse = {
  found: 1,
  lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {},
    permits: [{
      zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: "784000000000001",
      summary: { isRequestOpen: "true", expiryDate: "2026/12/31" },
      details: { data: { success: true, data: { expiryDate: "2025/01/31", vehicleDetails: [{ plateSource: "2" }, { plateSource: "1" }] } } },
    }],
    pod: { "784000000000001": { data: { success: true, data: { podCardNo: "1234", expiryDate: "2026/01/01" } } } },
  } }],
  applicationsFound: 1,
  applications: [{ applicationId: "PPOD-000000002", source: "ai", result: {
    applicationId: "PPOD-000000002", pod: { "784000000000001": { data: { success: true, data: { podCardNo: "1234" } } } },
    permit: { zhoApplicationId: "PPOD-000000002", beneficiaryEmiratesId: "784000000000001", summary: null,
      details: { data: { success: false, data: {}, error: { descEn: "No records found" } } } },
  } }],
};

it("collects permit and PoD records from a lookup, merging summary and details and each PoD card once", () => {
  const records = lookupRecords(response);
  expect(records.map(({ source, label }) => [source, label])).toEqual([
    ["permit", "Application PSMCD-000000001"],
    ["pod", "PoD card for 784000000000001"],
  ]);
  // Request details win over the landing-page summary.
  expect(valuesAt(records[0].record, "expiryDate")).toEqual(["2025/01/31"]);
  expect(valuesAt(records[0].record, "ISREQUESTOPEN")).toEqual(["true"]);
  expect(valuesAt(records[0].record, "vehicleDetails.plateSource")).toEqual(["2", "1"]);
});

it("parses the date formats the service uses", () => {
  expect(parseDate("2026/12/31")?.getDate()).toBe(31);
  expect(parseDate("2026-02-03T10:00:00")?.getMonth()).toBe(1);
  expect(parseDate("31/12/2026")?.getFullYear()).toBe(2026);
  expect(parseDate("2026/02/30")).toBeNull();
  expect(parseDate("soon")).toBeNull();
});

it("checks each operator and reports where the condition held", () => {
  const records = lookupRecords(response);
  const check = (condition: Parameters<typeof conditionEvidence>[0]) => conditionEvidence(condition, records, today);
  expect(check({ source: "permit", field: "vehicleDetails.plateSource", operator: "equals", value: "2" }))
    .toEqual(["Application PSMCD-000000001: vehicleDetails.plateSource is 2"]);
  expect(check({ source: "permit", field: "isRequestOpen", operator: "equals", value: "TRUE" })).toHaveLength(1);
  expect(check({ source: "permit", field: "isRequestOpen", operator: "notEquals", value: "true" })).toEqual([]);
  expect(check({ source: "permit", field: "expiryDate", operator: "dateBeforeToday" })).toEqual(["Application PSMCD-000000001: expiryDate is 2025/01/31"]);
  expect(check({ source: "permit", field: "expiryDate", operator: "dateAfterToday" })).toEqual([]);
  expect(check({ source: "pod", field: "expiryDate", operator: "dateBeforeToday" })).toEqual(["PoD card for 784000000000001: expiryDate is 2026/01/01"]);
  expect(check({ source: "pod", field: "gender", operator: "isEmpty" })).toEqual(["PoD card for 784000000000001: gender is empty"]);
  expect(check({ source: "pod", field: "podCardNo", operator: "isNotEmpty" })).toHaveLength(1);
  expect(check({ source: "pod", field: "podCardNo", operator: "contains", value: "23" })).toHaveLength(1);
  expect(check({ source: "pod", field: "podCardNo", operator: "notContains", value: "23" })).toEqual([]);
  // A missing field is empty, so comparisons against a value don't hold.
  expect(check({ source: "permit", field: "missing", operator: "notEquals", value: "x" })).toEqual([]);
  expect(describeCondition({ source: "pod", field: "expiryDate", operator: "dateBeforeToday" })).toBe("PoD card · expiryDate is a date before today");
});

it("applies text-only rules at once, and rules with a condition only when the permit data satisfies it", () => {
  const textOnly = rule({ id: "RULE-0001", appliesWhen: "Dubai plate" });
  const both = rule({ id: "RULE-0002", appliesWhen: "Dubai plate", condition: { source: "permit", field: "vehicleDetails.plateSource", operator: "equals", value: "2" } });
  const bothFails = rule({ id: "RULE-0003", appliesWhen: "Dubai plate", condition: { source: "permit", field: "vehicleDetails.plateSource", operator: "equals", value: "9" } });
  const conditionOnly = rule({ id: "RULE-0004", condition: { source: "pod", field: "expiryDate", operator: "dateBeforeToday" } });
  const textMatch = (matched: Rule) => ({ rule: matched, score: 0.7, semantic: 0.75, keyword: 0.5, sharedTerms: ["dubai"], serviceMatch: false });
  const matches: RuleMatches = { threshold: 0.45, textMatches: [textMatch(textOnly), textMatch(both), textMatch(bothFails)], conditional: [conditionOnly] };

  const waiting = applicableRules(matches, null, today);
  expect(waiting.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001"]);
  expect(waiting.waitingForData).toBe(true);

  const withData = applicableRules(matches, lookupRecords(response), today);
  expect(withData.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001", "RULE-0002", "RULE-0004"]);
  expect(withData.applied[1].textMatch?.score).toBe(0.7);
  expect(withData.applied[2]).toMatchObject({ textMatch: null, evidence: ["PoD card for 784000000000001: expiryDate is 2026/01/01"] });
  expect(withData.waitingForData).toBe(false);

  expect(applicableRules(matches, [], today).applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001"]);
});

it("sends rules with an AI check to the AI when there is data of the kind it reads, and applies them on their own terms otherwise", () => {
  const aiOnly = rule({ id: "RULE-0005", aiData: ["pod"] });
  const textAndAi = rule({ id: "RULE-0006", appliesWhen: "Dubai plate", aiData: ["permit"] });
  const conditionAndAi = rule({ id: "RULE-0007", aiData: ["permit"], condition: { source: "permit", field: "isRequestOpen", operator: "equals", value: "false" } });
  const textMatch = { rule: textAndAi, score: 0.7, semantic: 0.75, keyword: 0.5, sharedTerms: [], serviceMatch: false };
  const matches: RuleMatches = { threshold: 0.45, textMatches: [textMatch], conditional: [aiOnly, conditionAndAi] };

  expect(applicableRules(matches, null, today)).toMatchObject({ applied: [], aiCandidates: [], waitingForData: true });
  const withData = applicableRules(matches, lookupRecords(response), today);
  // RULE-0007's condition (isRequestOpen = false) doesn't hold, so it isn't sent to the AI.
  expect(withData.aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual(["RULE-0006", "RULE-0005"]);
  expect(withData.applied).toEqual([]);

  // No permit data: the text match still applies; the AI-only rule doesn't.
  const noData = applicableRules(matches, [], today);
  expect(noData.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0006"]);
  expect(noData.aiCandidates).toEqual([]);
});

it("drops attachments from the records sent for an AI check", () => {
  const records = recordsForAi(rule({ aiData: ["permit"] }), [
    { source: "permit", label: "Application X", record: { expiryDate: "2025/01/31", medicalReportAttachment: { base64: "QUJD" }, blob: "A".repeat(600) } },
    { source: "pod", label: "PoD", record: { podCardNo: "1" } },
  ]);
  expect(records).toEqual([{ source: "permit", label: "Application X", record: { expiryDate: "2025/01/31" } }]);
});
