import { expect, it } from "vitest";
import type { IssueLookupResponse } from "../src/permits";
import type { Rule, RuleMatches } from "../src/rules";
import { applicableRules, lookupRecords, recordsForAi } from "../src/rules";
import { checkSubjects, evaluateRule, type RuleStep } from "../src/rule-steps";

const rule = (overrides: Partial<Rule>): Rule => ({
  id: "RULE-0001", title: "Rule", appliesWhen: null, message: "Message", service: null, aiData: [], active: true, topic: null, steps: null, dateCheck: null,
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
    ["permit", "Application PPOD-000000002"],
    ["pod", "PoD card for 784000000000001"],
  ]);
  // Request details win over the landing-page summary; a no-data application remains checkable.
  expect(records[0].record).toMatchObject({ isRequestOpen: "true", expiryDate: "2025/01/31", vehicleDetails: [{ plateSource: "2" }, { plateSource: "1" }] });
  expect(records[1].record).toEqual({ found: false });
  expect(records[2].record).toEqual({ podCardNo: "1234", expiryDate: "2026/01/01" });
  expect(records.map(({ status, beneficiaryId }) => ({ status, beneficiaryId }))).toEqual([
    { status: "found", beneficiaryId: "784000000000001" },
    { status: "not-found", beneficiaryId: "784000000000001" },
    { status: "found", beneficiaryId: "784000000000001" },
  ]);
});

it("keeps no-card results and failed lookups distinct, and excludes failures from AI checks", () => {
  const beneficiaryId = "784000000000001";
  const lookup = (pod: { error: string } | { data: null | { success: true; data: null } }) => lookupRecords({
    found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: beneficiaryId, result: { emiratesId: beneficiaryId, landing: null, permits: [], pod: { [beneficiaryId]: pod } } }],
  }).filter((record) => record.source === "pod");
  const missing = lookup({ error: "not-found" });
  expect(missing).toEqual([{ source: "pod", status: "not-found", label: "PoD card for 784000000000001",
    record: { found: false }, beneficiaryId: "784000000000001" }]);
  const podRule = rule({ appliesWhen: "If no PoD card is found, explain that the customer cannot apply.", message: "", aiData: ["pod"] });
  const matches: RuleMatches = { threshold: 0.45, textMatches: [{ rule: podRule, score: 0.7, semantic: 0.7,
    keyword: 0.7, sharedTerms: ["pod"], serviceMatch: false }], aiOnly: [], checked: [] };
  expect(applicableRules(matches, missing).aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual([podRule.id]);
  expect(lookup({ data: null })).toEqual(missing);
  expect(lookup({ data: { success: true, data: null } })).toEqual(missing);
  const failed = lookup({ error: "timeout" });
  expect(failed).toEqual([{ source: "pod", status: "failed", code: "timeout", label: "PoD card for 784000000000001",
    record: {}, beneficiaryId: "784000000000001" }]);
  expect(applicableRules(matches, failed).aiCandidates).toEqual([]);
  expect(recordsForAi(podRule, failed)).toEqual([]);
});

it("joins each permit to its beneficiary's card, including permits found by application ID", () => {
  const beneficiaryId = "784000000000002";
  const original = response.applications[0];
  const application = original.result!;
  const records = lookupRecords({ ...response, applications: [{ ...original, result: {
    ...application,
    permit: { ...application.permit, beneficiaryEmiratesId: beneficiaryId, details: { data: { isEditable: true } } },
    pod: { [beneficiaryId]: { error: "timeout" } },
  } }] });
  const [first, second] = checkSubjects(records);
  expect(first.pod).toMatchObject({ status: "found", beneficiaryId: "784000000000001" });
  expect(second.permit?.beneficiaryId).toBe(beneficiaryId);
  expect(second.pod).toMatchObject({ status: "failed", beneficiaryId });
  expect(checkSubjects(records.filter((record) => record !== second.pod))[1].pod).toBeNull();
  const unknown = { ...records[1], beneficiaryId: undefined };
  expect(checkSubjects([unknown, records[2]])[0].pod).toBeNull();
});

it("uses a successful PoD lookup when an earlier lookup of the same beneficiary failed", () => {
  const original = response.lookups[0];
  const failed = { ...original, result: { ...original.result!, pod: { "784000000000001": { error: "timeout" } } } };
  const records = lookupRecords({ ...response, lookups: [failed] });
  expect(records.filter((record) => record.source === "pod")).toMatchObject([
    { status: "found", beneficiaryId: "784000000000001", record: { podCardNo: "1234" } },
  ]);
});

it("applies text matches at once, and sends rules with an AI check to the AI when there is data of the kind they read", () => {
  const textOnly = rule({ id: "RULE-0001", appliesWhen: "Dubai plate" });
  const textAndAi = rule({ id: "RULE-0002", appliesWhen: "Dubai plate", aiData: ["permit"] });
  const aiOnly = rule({ id: "RULE-0003", aiData: ["pod"] });
  const permitAiOnly = rule({ id: "RULE-0004", aiData: ["permit"] });
  const textMatch = (matched: Rule) => ({ rule: matched, score: 0.7, semantic: 0.75, keyword: 0.5, sharedTerms: [], serviceMatch: false });
  const matches: RuleMatches = { threshold: 0.45, textMatches: [textMatch(textOnly), textMatch(textAndAi)], aiOnly: [aiOnly, permitAiOnly], checked: [] };

  const waiting = applicableRules(matches, null);
  expect(waiting.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001"]);
  expect(waiting).toMatchObject({ aiCandidates: [], waitingForData: true });

  const withData = applicableRules(matches, lookupRecords(response));
  expect(withData.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001"]);
  expect(withData.aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual(["RULE-0002", "RULE-0003", "RULE-0004"]);
  expect(withData.aiCandidates[0].textMatch?.score).toBe(0.7);

  // Only PoD data: the permit AI check can't run, so the text match applies as usual and the AI-only rule is skipped.
  const podOnly = applicableRules(matches, lookupRecords(response).filter((record) => record.source === "pod"));
  expect(podOnly.applied.map(({ rule: applied }) => applied.id)).toEqual(["RULE-0001", "RULE-0002"]);
  expect(podOnly.aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual(["RULE-0003"]);
});

it.each(["permit", "pod"] as const)("keeps a failed issue request as a %s problem with its service code", (source) => {
  const records = lookupRecords({ lookupError: "not-configured" });
  const steps: RuleStep[] = [{
    summary: "Nothing found", when: [{ kind: "found", source, value: false }], reply: "No result.", replySource: "drafted",
  }];
  expect(evaluateRule(steps, checkSubjects(records)[0], "2026-12-10")).toMatchObject({
    status: "cannot-check", problem: { reason: "lookup-failed", source, code: "not-configured" },
  });
  expect(recordsForAi(rule({ aiData: [source] }), records)).toEqual([]);
});

it("does not infer a missing PoD card from a failed Emirates ID lookup", () => {
  const emiratesId = "784000000000001";
  const failure = { emiratesId, code: "not-found", error: "Could not complete the lookup" };
  const records = lookupRecords({ found: 1, lookups: [failure], applicationsFound: 0, applications: [] });
  expect(records.find((record) => record.source === "pod")).toEqual({
    source: "pod", label: "PoD card", beneficiaryId: emiratesId, status: "failed", code: "not-found", record: {},
  });
  expect(recordsForAi(rule({ aiData: ["pod"] }), records)).toEqual([]);
});

it("drops attachments from the records sent for an AI check", () => {
  const records = recordsForAi(rule({ aiData: ["permit"] }), [
    { source: "permit", status: "found", label: "Application X", record: { expiryDate: "2025/01/31", medicalReportAttachment: { base64: "QUJD" }, blob: "A".repeat(600) } },
    { source: "pod", status: "found", label: "PoD", record: { podCardNo: "1" } },
  ]);
  expect(records).toEqual([{ source: "permit", status: "found", label: "Application X", record: { expiryDate: "2025/01/31" } }]);
});
