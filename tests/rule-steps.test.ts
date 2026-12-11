import { describe, expect, it } from "vitest";
import { checkSubjects, evaluateRule, problemMessage, readSteps, uaeToday, type RuleStep } from "../src/rule-steps";
import type { DataRecord } from "../src/rules";

const pod = (record: object, status: DataRecord["status"] = "found", code?: string): DataRecord =>
  ({ source: "pod", label: "PoD card", record: record as never, status, ...(code ? { code } : {}), beneficiaryId: "B1" });
const permit = (id: string, record: object = {}): DataRecord =>
  ({ source: "permit", label: `Application ${id}`, record: { zhoApplicationId: id, ...record } as never, status: "found", beneficiaryId: "B1" });

const renewPod: RuleStep[] = [
  { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" },
  { summary: "Card still valid", when: [{ kind: "onOrAfterToday", field: "pod.expiryDate" }],
    reply: "Your PoD card is still valid. It expires on {pod.expiryDate}.", replySource: "quoted" },
  { summary: "Card expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "You can renew your card.", replySource: "quoted" },
];
const today = "2026-12-10";

describe("uaeToday", () => {
  it("uses the UAE date, not UTC", () => {
    expect(uaeToday(new Date("2026-12-09T21:30:00Z"))).toBe("2026-12-10"); // 01:30 in Abu Dhabi
    expect(uaeToday(new Date("2026-12-10T19:59:00Z"))).toBe("2026-12-10");
  });
});

describe("evaluateRule", () => {
  const run = (records: DataRecord[], steps = renewPod) => evaluateRule(steps, checkSubjects(records)[0], today);

  it("takes the first matching step and fills dates in the house style", () => {
    expect(run([pod({ expiryDate: "2027/03/05" })])).toEqual({ status: "reply", step: 2, text: "Your PoD card is still valid. It expires on 5 March 2027." });
  });
  it("treats a card expiring today as still valid", () => {
    expect(run([pod({ expiryDate: "2026-12-10" })])).toMatchObject({ status: "reply", step: 2 });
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
  it("stops with missing-field and bad-value", () => {
    expect(run([pod({ other: 1 })])).toMatchObject({ status: "cannot-check", problem: { step: 2, reason: "missing-field", field: "pod.expiryDate" } });
    expect(run([pod({ expiryDate: "soon" })])).toMatchObject({ status: "cannot-check", problem: { step: 2, reason: "bad-value" } });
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
  it("stops a permitCount step when any permit lookup failed, even for a found permit", () => {
    const steps: RuleStep[] = [
      { summary: "Several permits", when: [{ kind: "permitCount", atLeast: 2 }], reply: "Several.", replySource: "drafted" },
      { summary: "Fallback", when: [], reply: "Only one.", replySource: "drafted" },
    ];
    const failed: DataRecord = { source: "permit", label: "Parking permit lookup", record: {}, status: "failed", code: "timeout" };
    for (const subject of checkSubjects([permit("A"), failed])) {
      expect(evaluateRule(steps, subject, today)).toMatchObject({ status: "cannot-check", problem: { step: 1, source: "permit", reason: "lookup-failed", code: "timeout" } });
    }
  });
  it("stops a permitCount step when no permit lookup ran", () => {
    const steps: RuleStep[] = [
      { summary: "Several permits", when: [{ kind: "permitCount", atLeast: 2 }], reply: "Several.", replySource: "drafted" },
      { summary: "Fallback", when: [], reply: "Doesn't apply.", replySource: "drafted" },
    ];
    expect(run([pod({})], steps)).toMatchObject({ status: "cannot-check", problem: { step: 1, source: "permit", reason: "no-lookup" } });
    expect(run([], steps)).toMatchObject({ status: "cannot-check", problem: { step: 1, source: "permit", reason: "no-lookup" } });
  });
});

describe("checkSubjects", () => {
  it("gives one subject per permit, linked to its beneficiary's card", () => {
    const subjects = checkSubjects([permit("A"), permit("B"), pod({ expiryDate: "2027-01-01" })]);
    expect(subjects.map((subject) => [subject.label, subject.pod?.source, subject.permitCount])).toEqual([["Application A", "pod", 2], ["Application B", "pod", 2]]);
  });
  it("gives one subject per card when there are no permits, and one empty subject when there is nothing", () => {
    expect(checkSubjects([pod({})]).map((subject) => subject.label)).toEqual(["PoD card"]);
    expect(checkSubjects([])).toEqual([{ label: "This customer", permit: null, pod: null, permitCount: 0 }]);
  });
});

describe("readSteps", () => {
  it("accepts valid steps and rejects unknown fields, kinds and placeholders", () => {
    expect(readSteps(renewPod)).toEqual(renewPod);
    expect(readSteps([{ ...renewPod[1], when: [{ kind: "onOrAfterToday", field: "pod.colour" }] }])).toBeNull();
    expect(readSteps([{ ...renewPod[1], when: [{ kind: "guess", field: "pod.expiryDate" }] }])).toBeNull();
    expect(readSteps([{ ...renewPod[1], reply: "Expires {pod.colour}" }])).toBeNull();
    expect(readSteps([])).toBeNull();
    expect(readSteps(Array.from({ length: 11 }, () => renewPod[0]))).toBeNull();
  });
});

describe("problemMessage", () => {
  it("names the rule, subject, step and a next step without data values", () => {
    const text = problemMessage({ step: 2, stepSummary: "Card expired", source: "pod", field: null, reason: "lookup-failed", code: "timeout" }, "Renew POD card", "PoD card");
    expect(text).toBe("Renew POD card · PoD card — can't check step 2 (\"Card expired\"). PoD card lookup failed: the permit service didn't respond in time. Run Find resolution again, or check the card in TAMM.");
  });
});

describe("readSteps value types", () => {
  const step = (condition: object): unknown => [{ summary: "S", when: [condition], reply: "R", replySource: "drafted" }];
  it("requires values that fit the field type and aren't empty", () => {
    expect(readSteps(step({ kind: "equals", field: "permit.serviceId", value: "value7" }))).toBeNull();
    expect(readSteps(step({ kind: "equals", field: "permit.isEditable", value: "no" }))).toBeNull();
    expect(readSteps(step({ kind: "notEquals", field: "permit.permitStatus", value: "" }))).toBeNull();
    expect(readSteps(step({ kind: "oneOf", field: "pod.disabilityTypeId", values: [5, "x"] }))).toBeNull();
    expect(readSteps(step({ kind: "equals", field: "permit.serviceId", value: 7 }))).not.toBeNull();
    expect(readSteps(step({ kind: "equals", field: "permit.permitStatus", value: "Active" }))).not.toBeNull();
  });
});

describe("final review fixes", () => {
  it("F1: refuses replies with bracketed text or unknown {tokens} that would reach the customer", () => {
    const step = (reply: string): unknown => [{ summary: "S", when: [], reply, replySource: "drafted" }];
    expect(readSteps(step("Your card expired on [expiry date]."))).toBeNull();
    expect(readSteps(step("Email [EMAIL] for help."))).toBeNull();
    expect(readSteps(step("Dear {customerName}, hello."))).toBeNull();
    expect(readSteps(step("Your card expired on {pod.expiryDate}."))).not.toBeNull();
  });

  it("F3: compares boolean fields sent as 1/0", () => {
    const steps: RuleStep[] = [{ summary: "Not renewable", when: [{ kind: "equals", field: "permit.isRenewable", value: false }], reply: "Not renewable.", replySource: "quoted" }];
    for (const value of [0, "0"]) expect(evaluateRule(steps, checkSubjects([permit("A", { isRenewable: value })])[0], today), String(value)).toMatchObject({ status: "reply" });
    for (const value of [1, "1"]) expect(evaluateRule(steps, checkSubjects([permit("A", { isRenewable: value })])[0], today), String(value)).toEqual({ status: "none" });
  });

  it("F4: a confirmed missing permit is checkable, and a failed permit lookup reports its reason", () => {
    const noPermit: DataRecord = { source: "permit", label: "Parking permit", record: {}, status: "not-found" };
    const steps: RuleStep[] = [{ summary: "No permit", when: [{ kind: "found", source: "permit", value: false }], reply: "You have no permit.", replySource: "quoted" }];
    const [subject] = checkSubjects([noPermit]);
    expect(subject.permitCount).toBe(0);
    expect(evaluateRule(steps, subject, today)).toMatchObject({ status: "reply", text: "You have no permit." });
    const failed: DataRecord = { ...noPermit, status: "failed", code: "timeout" };
    expect(evaluateRule(steps, checkSubjects([failed])[0], today)).toMatchObject({ status: "cannot-check", problem: { reason: "lookup-failed", code: "timeout" } });
  });

  it("F5: doesn't link a permit to another beneficiary's card", () => {
    const card: DataRecord = { source: "pod", label: "PoD card for X", record: { found: false }, status: "not-found", beneficiaryId: "X" };
    const permitForY: DataRecord = { ...permit("A"), beneficiaryId: "Y" };
    expect(checkSubjects([permitForY, card])[0].pod).toBeNull();
    const unlinked: DataRecord = { ...permit("B"), beneficiaryId: undefined };
    expect(checkSubjects([unlinked, card])[0].pod).toBe(card);
  });
});
