import { describe, expect, it } from "vitest";
import { checkSubjects, evaluateRule, problemMessage, readSteps, uaeToday, type RuleStep } from "../src/rule-steps";
import { lookupRecords, type DataRecord } from "../src/rules";
import { isTimeField, ruleFields } from "../src/rule-fields";
import { stepText } from "../src/rule-steps-view";

const pod = (record: object, status: DataRecord["status"] = "found", code?: string): DataRecord =>
  ({ source: "pod", label: "PoD card", record: record as never, status, ...(code ? { code } : {}), beneficiaryId: "B1" });
const permit = (id: string, record: object = {}): DataRecord =>
  ({ source: "permit", label: `Application ${id}`, record: { zhoApplicationId: id, ...record } as never, status: "found", beneficiaryId: "B1" });

const renewPod: RuleStep[] = [
  { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" },
  { summary: "Renewable type", when: [{ kind: "oneOf", field: "pod.disabilityTypeId", values: [1, 2] }],
    reply: "You can renew your PoD card. It expires on {pod.expiryDate}.", replySource: "quoted" },
  { summary: "Other type", when: [{ kind: "atLeast", field: "pod.disabilityTypeId", value: 3 }], reply: "Please visit a service centre.", replySource: "quoted" },
];
const dateConditions: RuleStep["when"] = [
  { kind: "beforeToday", field: "pod.expiryDate" },
  { kind: "onOrAfterToday", field: "permit.expiryDate" },
  { kind: "equals", field: "permit.approvalEndDate", value: "2026-12-10" },
  { kind: "oneOf", field: "pod.expiryDate", values: ["2026-12-10"] },
];
const today = "2026-12-10";

describe("isTimeField", () => {
  it("treats date fields and fields about expiry, start, end, issue or validity as time fields", () => {
    expect(ruleFields.filter(isTimeField).map(({ key }) => key)).toEqual(["permit.expiryDate", "permit.approvalEndDate", "pod.expiryDate"]);
    for (const [key, label] of [["permit.validUntil", "valid until"], ["permit.startsOn", "start"], ["pod.issuedOn", "card issued"],
      ["permit.periodEnd", "end of period"], ["pod.cardAge", "time since the card was issued"]] as const) {
      expect(isTimeField({ key, label, type: "text", path: [] })).toBe(true);
    }
    expect(isTimeField({ key: "permit.isRenewable", label: "permit can be renewed", type: "boolean", path: [] })).toBe(false);
  });
});

describe("uaeToday", () => {
  it("uses the UAE date, not UTC", () => {
    expect(uaeToday(new Date("2026-12-09T21:30:00Z"))).toBe("2026-12-10"); // 01:30 in Abu Dhabi
    expect(uaeToday(new Date("2026-12-10T19:59:00Z"))).toBe("2026-12-10");
  });
});

describe("evaluateRule", () => {
  const run = (records: DataRecord[], steps = renewPod) => evaluateRule(steps, checkSubjects(records)[0], today);

  it("takes the first matching step and fills dates in the house style", () => {
    expect(run([pod({ DisabilityTypeId: 1, expiryDate: "2027/03/05" })])).toEqual({ status: "reply", step: 2, text: "You can renew your PoD card. It expires on 5 March 2027." });
    expect(run([pod({ DisabilityTypeId: "2", expiryDate: "10/12/2026" })])).toMatchObject({ text: "You can renew your PoD card. It expires on 10 December 2026." });
  });
  it.each(dateConditions)("never runs a rule with a date condition, even after a step that matches: %j", (condition) => {
    const steps: RuleStep[] = [renewPod[0], { summary: "Dated", when: [condition], reply: "Renew now.", replySource: "quoted" }, renewPod[2]];
    const records = [pod({ found: false }, "not-found"), permit("A", { expiryDate: "2026-12-10", approvalEndDate: "2026-12-10" })];
    const field = "field" in condition ? condition.field : null;
    expect(run(records, steps)).toEqual({ status: "cannot-check", problem: {
      step: 2, stepSummary: "Dated", source: field?.split(".")[0], field, reason: "date-condition",
    } });
    const result = run([], steps);
    if (result.status !== "cannot-check") throw new Error("Expected a rule check problem");
    expect(problemMessage(result.problem, "Renewal")).toContain("Rules with a date or time condition aren't checked for now.");
  });
  it("matches a not-found card", () => {
    expect(run([pod({ found: false }, "not-found")])).toMatchObject({ status: "reply", step: 1 });
  });
  it("stops with record-not-found rather than skipping when an earlier step needs the missing card", () => {
    const reordered = [renewPod[1], renewPod[2], renewPod[0]];
    expect(run([pod({ found: false }, "not-found")], reordered)).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "record-not-found" } });
  });
  it("stops with the lookup error code when the PoD lookup failed", () => {
    expect(run([pod({}, "failed", "timeout")])).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "lookup-failed", code: "timeout" } });
  });
  it("keeps a failed lookup distinct from a missing PoD card when no card results came back", () => {
    const failed = lookupRecords({ lookupError: "timeout" });
    expect(run(failed)).toMatchObject({ status: "cannot-check", problem: { source: "pod", reason: "lookup-failed", code: "timeout" } });
    expect(run(failed, [renewPod[1]])).toMatchObject({ status: "cannot-check", problem: { field: "pod.disabilityTypeId", reason: "lookup-failed" } });
  });
  it("stops with missing-field and bad-value", () => {
    expect(run([pod({ other: 1 })])).toMatchObject({ status: "cannot-check", problem: { step: 2, reason: "missing-field", field: "pod.disabilityTypeId" } });
    expect(run([pod({ DisabilityTypeId: "soon" })])).toMatchObject({ status: "cannot-check", problem: { step: 2, reason: "bad-value" } });
    expect(run([pod({ DisabilityTypeId: 1, expiryDate: "soon" })])).toMatchObject({ status: "cannot-check", problem: { step: 2, reason: "bad-value", field: "pod.expiryDate" } });
  });
  it("stops with no-lookup when no data of that kind was fetched", () => {
    expect(run([])).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "no-lookup" } });
  });
  it("compares booleans and numbers that arrive as strings, and reads fields case-insensitively", () => {
    const steps: RuleStep[] = [
      { summary: "Medical", when: [{ kind: "equals", field: "permit.serviceId", value: 7 }], reply: "Medical.", replySource: "quoted" },
      { summary: "Not renewable", when: [{ kind: "equals", field: "permit.isRenewable", value: false }], reply: "Not renewable.", replySource: "quoted" },
    ];
    expect(run([permit("P-1", { ServiceId: "7" })], steps)).toMatchObject({ status: "reply", step: 1 });
    expect(run([permit("P-1", { serviceId: 3, isRenewable: "false" })], steps)).toMatchObject({ status: "reply", step: 2 });
    expect(run([permit("P-1", { serviceId: 3, isRenewable: true })], steps)).toEqual({ status: "none" });
  });
  it("supports oneOf, atLeast and permitCount, and an empty step always applies", () => {
    const steps: RuleStep[] = [
      { summary: "Several permits", when: [{ kind: "permitCount", atLeast: 2 }], reply: "Which permit?", replySource: "drafted" },
      { summary: "Limit", when: [{ kind: "atLeast", field: "permit.editCount", value: 3 }], reply: "Limit reached.", replySource: "quoted" },
      { summary: "Type", when: [{ kind: "oneOf", field: "pod.disabilityTypeId", values: [5, 6] }], reply: "Not eligible.", replySource: "quoted" },
      { summary: "Always", when: [], reply: "Fallback.", replySource: "quoted" },
    ];
    expect(evaluateRule(steps, checkSubjects([permit("A"), permit("B")])[0], today)).toMatchObject({ step: 1 });
    expect(run([permit("A", { editCount: "3" })], steps)).toMatchObject({ step: 2 });
    expect(run([permit("A", { editCount: 1 }), pod({ DisabilityTypeId: 6 })], steps)).toMatchObject({ step: 3 });
    expect(run([permit("A", { editCount: 1 }), pod({ DisabilityTypeId: 2 })], steps)).toMatchObject({ step: 4, text: "Fallback." });
  });
  it("supports notEquals and atMost", () => {
    const steps: RuleStep[] = [
      { summary: "Not medical", when: [{ kind: "notEquals", field: "permit.serviceId", value: 7 }], reply: "Not medical.", replySource: "quoted" },
      { summary: "Within limit", when: [{ kind: "atMost", field: "permit.editCount", value: 2 }], reply: "Within limit.", replySource: "quoted" },
    ];
    expect(run([permit("A", { serviceId: "3", editCount: "2" })], steps)).toMatchObject({ status: "reply", step: 1 });
    expect(run([permit("A", { serviceId: "7", editCount: "2" })], steps)).toMatchObject({ status: "reply", step: 2 });
    expect(run([permit("A", { serviceId: "7", editCount: 3 })], steps)).toEqual({ status: "none" });
  });

  it("stops permit counting when no lookup ran or any permit lookup failed", () => {
    const steps: RuleStep[] = [
      { summary: "Count", when: [{ kind: "permitCount", atLeast: 1 }], reply: "A permit exists.", replySource: "drafted" },
      { summary: "Fallback", when: [], reply: "No permits.", replySource: "drafted" },
    ];
    const failed: DataRecord = { ...permit("A"), status: "failed", code: "timeout" };
    expect(run([pod({})], steps)).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "no-lookup", source: "permit" } });
    expect(run([failed], steps)).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "lookup-failed", code: "timeout" } });
    expect(run([permit("B"), failed], steps)).toMatchObject({ status: "cannot-check", problem: { step: 1, reason: "lookup-failed", code: "timeout" } });
    const missing: DataRecord = { ...permit("A"), status: "not-found" };
    expect(run([missing], steps)).toMatchObject({ status: "reply", step: 2 });
    expect(run([missing, permit("B")], steps)).toMatchObject({ status: "reply", step: 1 });
  });

  it.each([0, "0", 1, "1"])("treats %j as a boolean on a flag field", (value) => {
    const steps: RuleStep[] = [{
      summary: "Flag", when: [{ kind: "equals", field: "permit.isRenewable", value: Number(value) === 1 }],
      reply: "Flag matched.", replySource: "drafted",
    }];
    expect(run([permit("A", { isRenewable: value })], steps)).toMatchObject({ status: "reply" });
  });

  it("keeps permit status codes as text", () => {
    const [first, second] = checkSubjects([permit("A", { permitStatus: "007" }), permit("B", { permitStatus: "7" })]);
    const steps: RuleStep[] = [{
      summary: "Status code", when: [{ kind: "oneOf", field: "permit.permitStatus", values: ["007", "08"] }],
      reply: "Status matched.", replySource: "drafted",
    }];
    expect(evaluateRule(steps, first, today)).toMatchObject({ status: "reply" });
    expect(evaluateRule(steps, second, today)).toEqual({ status: "none" });
  });

  it("stops each comparison on an invalid field value before applying a fallback", () => {
    const first = { summary: "Test", reply: "Matched.", replySource: "drafted" } as const;
    const fallback = { ...first, when: [] };
    const checks: RuleStep["when"] = [
      { kind: "equals", field: "permit.isRenewable", value: false },
      { kind: "notEquals", field: "permit.serviceId", value: 7 },
      { kind: "oneOf", field: "permit.permitStatus", values: ["open", "closed"] },
    ];
    const records = [permit("A", { isRenewable: "maybe", serviceId: "unknown", permitStatus: true })];
    for (const check of checks) {
      expect(run(records, [{ ...first, when: [check] }, fallback])).toMatchObject({
        status: "cannot-check", problem: { step: 1, reason: "bad-value" },
      });
    }
  });
});

describe("checkSubjects", () => {
  it("gives one subject per permit, linked to its beneficiary's card", () => {
    const subjects = checkSubjects([permit("A"), permit("B"), pod({ expiryDate: "2027-01-01" })]);
    expect(subjects.map((subject) => [subject.label, subject.pod?.source, subject.permitCount])).toEqual([["Application A", "pod", 2], ["Application B", "pod", 2]]);
  });
  it("gives one subject per card when there are no permits, and one empty subject when there is nothing", () => {
    expect(checkSubjects([pod({})]).map((subject) => subject.label)).toEqual(["PoD card"]);
    expect(checkSubjects([])).toEqual([{
      label: "This customer", permit: null, pod: null, permitCount: { source: "permit", field: null, reason: "no-lookup" },
    }]);
  });
});

describe("readSteps", () => {
  it("accepts valid steps and rejects unknown fields, kinds and placeholders", () => {
    expect(readSteps(renewPod)).toEqual(renewPod);
    expect(readSteps([{ ...renewPod[1], when: [{ kind: "oneOf", field: "pod.colour", values: [1] }] }])).toBeNull();
    expect(readSteps([{ ...renewPod[1], when: [{ kind: "guess", field: "pod.expiryDate" }] }])).toBeNull();
    expect(readSteps([{ ...renewPod[1], reply: "Expires {pod.colour}" }])).toBeNull();
    // A day count from today is not part of the rule language.
    expect(readSteps([{ ...renewPod[2], when: [{ kind: "beforeToday", field: "pod.expiryDate", days: -90 }] }]))
      .toEqual([{ ...renewPod[2], when: [{ kind: "beforeToday", field: "pod.expiryDate" }] }]);
    expect(readSteps([])).toBeNull();
    expect(readSteps(Array.from({ length: 11 }, () => renewPod[0]))).toBeNull();
  });

  it("rejects comparisons with operands or operators that don't fit the catalogue field type", () => {
    const conditions = [
      { kind: "equals", field: "permit.isEditable", value: "false" },
      { kind: "notEquals", field: "permit.serviceId", value: "7" },
      { kind: "oneOf", field: "permit.permitStatus", values: [7, "pending"] },
      { kind: "atLeast", field: "permit.isEditable", value: 2 },
      { kind: "equals", field: "pod.expiryDate", value: "tomorrow" },
    ];
    for (const condition of conditions) expect(readSteps([{ ...renewPod[1], when: [condition] }])).toBeNull();
  });
});

describe("problemMessage", () => {
  it("names the rule, record type, step and next action without the beneficiary ID from a real lookup label", () => {
    const emiratesId = "784000000000001";
    const [subject] = checkSubjects(lookupRecords({
      found: 1, applicationsFound: 0, applications: [],
      lookups: [{ emiratesId, result: { emiratesId, landing: null, permits: [], pod: {
        [emiratesId]: { data: { DisabilityTypeId: "invalid" } },
      } } }],
    }).filter((record) => record.source === "pod"));
    expect(subject.label).toContain(emiratesId);
    const result = evaluateRule(renewPod, subject, today);
    if (result.status !== "cannot-check") throw new Error("Expected a rule check problem");
    const text = problemMessage(result.problem, "Renew PoD card");
    expect(text).toContain('Renew PoD card · PoD card — can\'t check step 2 ("Renewable type")');
    expect(text).toContain("Check the record in TAMM.");
    expect(text).not.toContain(emiratesId);
  });
});

describe("stepText", () => {
  it("describes each condition in words", () => {
    const when = (condition: RuleStep["when"][number]) => stepText({ ...renewPod[2], when: [condition] }).when;
    expect(when({ kind: "beforeToday", field: "pod.expiryDate" })).toBe("PoD card expiry date is before today");
    expect(when({ kind: "oneOf", field: "pod.disabilityTypeId", values: [1, 2] })).toBe("disability type is one of 1, 2");
    expect(stepText({ ...renewPod[2], when: [] }).when).toBe("Always");
  });
});
