import { describe, expect, it } from "vitest";
import type { IssueLookupResponse } from "../src/permits";
import type { Rule, RuleMatches } from "../src/rules";
import { applicableRules, failedLookupRecords, lookupRecords, recordsForAi } from "../src/rules";

const rule = (overrides: Partial<Rule>): Rule => ({
  id: "RULE-0001", title: "Rule", appliesWhen: null, message: "Message", service: null, aiData: [], topic: null, steps: null, active: true,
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
  // Request details win over the landing-page summary; the application with success: false adds nothing.
  expect(records[0].record).toMatchObject({ isRequestOpen: "true", expiryDate: "2025/01/31", vehicleDetails: [{ plateSource: "2" }, { plateSource: "1" }] });
  expect(records[1].record).toEqual({ podCardNo: "1234", expiryDate: "2026/01/01" });
});

it("passes a confirmed missing PoD card to rule checks, but not a failed lookup", () => {
  const result = (pod: { error: string } | { data: null }) => ({ found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: "784000000000001", result: { emiratesId: "784000000000001", landing: {}, permits: [],
      pod: { "784000000000001": pod } } }] }) as IssueLookupResponse;
  const pods = (response: IssueLookupResponse) => lookupRecords(response).filter((record) => record.source === "pod");
  const missing = pods(result({ error: "not-found" }));
  expect(missing).toEqual([{ source: "pod", status: "not-found", beneficiaryId: "784000000000001", label: "PoD card for 784000000000001",
    record: { found: false, emiratesId: "784000000000001" } }]);
  const podRule = rule({ appliesWhen: "If no PoD card is found, explain that the customer cannot apply.", message: "", aiData: ["pod"] });
  const matches: RuleMatches = { threshold: 0.45, textMatches: [{ rule: podRule, score: 0.7, semantic: 0.7,
    keyword: 0.7, sharedTerms: ["pod"], serviceMatch: false }], aiOnly: [], checked: [] };
  expect(applicableRules(matches, missing).aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual([podRule.id]);
  expect(pods(result({ data: null }))).toHaveLength(1);
  // A failed lookup is kept for code checks, but the legacy AI path treats it as no data.
  const failed = pods(result({ error: "timeout" }));
  expect(failed).toMatchObject([{ source: "pod", status: "failed", code: "timeout" }]);
  const aiOnly: RuleMatches = { threshold: 0.45, textMatches: [], aiOnly: [podRule], checked: [] };
  expect(applicableRules(aiOnly, failed).aiCandidates).toEqual([]);
  expect(recordsForAi(podRule, failed)).toEqual([]);
});

describe("lookupRecords statuses", () => {
  const withPod = (pod: Record<string, unknown>) => ({
    found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: "B1", result: { emiratesId: "B1", landing: null, pod,
      permits: [{ zhoApplicationId: "PSMCD-1", beneficiaryEmiratesId: "B1", summary: {}, details: { data: { isEditable: false } } }] } }],
  }) as never;

  it("links permits to their beneficiary", () => {
    const [permit] = lookupRecords(withPod({ B1: { data: { expiryDate: "2027-01-01" } } }));
    expect(permit).toMatchObject({ source: "permit", status: "found", beneficiaryId: "B1" });
  });
  it("keeps a failed PoD lookup with its code instead of dropping it", () => {
    expect(lookupRecords(withPod({ B1: { error: "timeout" } }))[1]).toMatchObject({ source: "pod", status: "failed", code: "timeout", beneficiaryId: "B1" });
  });
  it("marks a confirmed missing card as not-found", () => {
    expect(lookupRecords(withPod({ B1: { error: "not-found" } }))[1]).toMatchObject({ source: "pod", status: "not-found", beneficiaryId: "B1" });
  });
  it("keeps an application detail failure with its service code", () => {
    const lookup: IssueLookupResponse = { found: 0, lookups: [], applicationsFound: 1, applications: [{
      applicationId: "PSMCD-1", source: "pattern", result: { applicationId: "PSMCD-1", pod: {}, permit: {
        zhoApplicationId: "PSMCD-1", beneficiaryEmiratesId: "B1", summary: null, details: { error: "timeout" },
      } },
    }] };
    expect(lookupRecords(lookup)).toMatchObject([{ source: "permit", label: "Application PSMCD-1", status: "failed", code: "timeout" }]);
  });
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

it("drops attachments but keeps long ordinary fields in records sent for an AI check", () => {
  const records = recordsForAi(rule({ aiData: ["permit"] }), [
    { source: "permit", status: "found", label: "Application X", record: { expiryDate: "2025/01/31", medicalReportAttachment: { base64: "QUJD" }, blob: "A".repeat(600) } },
    { source: "pod", status: "found", label: "PoD", record: { podCardNo: "1" } },
  ]);
  expect(records).toEqual([{ source: "permit", status: "found", label: "Application X", record: { expiryDate: "2025/01/31", blob: "A".repeat(600) } }]);
});

it("checks a description-only rule even without permit data", () => {
  const described = rule({ appliesWhen: "If the customer asks about opening hours, give the published hours.", message: "" });
  const matches: RuleMatches = { threshold: 0.45, textMatches: [{ rule: described, score: 0.8, semantic: 0.8,
    keyword: 0.6, sharedTerms: ["hours"], serviceMatch: false }], aiOnly: [], checked: [] };
  expect(applicableRules(matches, []).aiCandidates.map(({ rule: candidate }) => candidate.id)).toEqual([described.id]);
});

describe("final review fixes: permit lookup statuses", () => {
  it("F4: records a completed lookup with no permits as not-found, and a failed one with its code", () => {
    const response = { found: 2, applicationsFound: 1, lookups: [
      { emiratesId: "784000000000001", result: { emiratesId: "784000000000001", landing: {}, permits: [], pod: {} } },
      { emiratesId: "784000000000002", error: "The permit service took too long to respond. Try again.", code: "timeout" },
    ], applications: [{ applicationId: "PSMCD-000000009", error: "x", code: "unreachable" }] } as IssueLookupResponse;
    expect(lookupRecords(response).map(({ source, status, code }) => [source, status, code])).toEqual([
      ["permit", "not-found", undefined], ["permit", "failed", "timeout"], ["permit", "failed", "unreachable"],
    ]);
  });
  it("F4: failedLookupRecords stands for a whole lookup that failed", () => {
    expect(failedLookupRecords().map(({ source, status }) => [source, status])).toEqual([["permit", "failed"], ["pod", "failed"]]);
  });
});
