// Every wording from an independent probe of the date check (2026-12-23), in both directions: rules with a date or time
// condition are listed with no steps whatever the model returns and can't be saved; ordinary rules are not listed.
import { describe, expect, it } from "vitest";
import { conditionPart, statesDateOrTime, wordsStateTime } from "../src/server/date-sentences";
import { isDateCondition, type Condition } from "../src/rule-steps";
import { probedDateRules, probedOrdinaryRules } from "./date-probe-wordings";
import { secondCheckDateRules, validityChangeRules, validityOrdinaryRules } from "./date-fresh-wordings";

describe("the date check on probed wordings", () => {
  it.each(probedDateRules)("finds a date or time condition in: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(true);
  });

  it.each(probedOrdinaryRules)("finds none in the ordinary rule: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(false);
  });

  it("reads only the condition, unless the reply sets a condition of its own", () => {
    expect(conditionPart("If no permit is found, tell the customer to apply now.")).toBe("If no permit is found");
    expect(conditionPart("If a card is found, tell the customer to renew if it expired last month.")).toContain("expired last month");
    expect(statesDateOrTime("If a card is found, tell the customer to renew if it expired last month.")).toBe(true);
    expect(statesDateOrTime("Tell the customer to renew when the card expires.")).toBe(true);
  });
});

describe("a change in validity, whatever the subject", () => {
  it.each([...validityChangeRules, ...secondCheckDateRules])("finds a date or time condition in: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(true);
  });

  it.each(validityOrdinaryRules)("finds none in the ordinary rule: %s", (text) => {
    expect(statesDateOrTime(text)).toBe(false);
  });
});

describe("the date check judges a word by its part in the clause", () => {
  // Each pair uses the same word: once testing when, how long or how old a record is, once as a status, order,
  // comparison or name.
  it.each([
    ['If the permit has finished, reply "Apply again."', 'If the PoD status is Finished, reply "Apply again."'],
    ['If the permit terminated, reply "Apply again."', 'If the permit status is Terminated, reply "Apply again."'],
    ['If the permit hasn\'t started yet, reply "Wait."', 'If the plate number starts with 7, reply "Use the other service."'],
    ['If the permit is about to end, reply "Renew."', 'If the plate ends with 0, reply "Use the other service."'],
    ['If the PoD card is still valid, reply "Fine."', 'If the customer has a valid Emirates ID, reply "Renew in the app."'],
    ['If the permit is no longer current, reply "Renew."', 'If the current status is Rejected, reply "Apply again."'],
    ['If the permit is not active now, reply "Renew."', 'If the permit is now cancelled, reply "Apply again."'],
    ['If the permit was issued before 1 May 2025, reply "Renew."', 'If the customer paid before submitting, reply "Wait."'],
    ['If the vehicle is a 2015 model, reply "Replace it."', 'If the fee is 2020 dirhams, reply "Pay at the centre."'],
    ['If the permit term has concluded, reply "Apply again."', 'If the customer uses the term refund, reply "Ask finance."'],
    ['If the request was sent last month, reply "Wait."', "If the customer's last name is missing, ask for it."],
    ['If the customer asks, tell them to renew only cards older than a year.', 'If no permit is found, tell the customer to apply now.'],
    ['إذا كان التصريح قديماً، قل "جدد."', 'إذا كانت المركبة قديمة، قل "استبدل المركبة."'],
    ['إذا كان عمر البطاقة سنتان، قل "جدد."', 'إذا كان اسم العميل عمر، قل "مرحبا."'],
    ['إذا انتهى التصريح، قل "جدد."', 'إذا انتهى الموظف من مراجعة الطلب، قل "تمت المراجعة."'],
    ['إذا قدم الطلب قبل شهر، قل "انتظر."', 'إذا قبل الموظف الطلب، قل "تمت الموافقة."'],
    ['إذا قدم الطلب الخميس، قل "انتظر."', 'إذا كان رقم الطلب السابق مرفوضا، قل "قدم طلبا جديدا."'],
  ])("blocks %s but not %s", (dated, ordinary) => {
    expect(statesDateOrTime(dated)).toBe(true);
    expect(statesDateOrTime(ordinary)).toBe(false);
  });

  it("reads condition labels from the model the same way", () => {
    expect(wordsStateTime("the permit has finished")).toBe(true);
    expect(wordsStateTime("the PoD status is Finished")).toBe(false);
    expect(wordsStateTime("التصريح منتهياً")).toBe(true);
    expect(wordsStateTime("لا يزال قيد المراجعة")).toBe(false);
  });
});

describe("the second gate on steps", () => {
  it.each([
    { kind: "equals", field: "permit.permitStatus", value: "Expired" },
    { kind: "equals", field: "permit.zhoApplicationId", value: "2026-03-05" },
    { kind: "equals", field: "permit.permitStatus", value: "23:59" },
    { kind: "oneOf", field: "permit.permitStatus", values: ["Active", "30 days"] },
    { kind: "equals", field: "permit.permitStatus", value: "P30D" },
    { kind: "equals", field: "permit.permitStatus", value: "٠٥/٠٣/٢٠٢٦" },
    { kind: "equals", field: "permit.permitStatus", value: "منتهي" },
  ] satisfies Condition[])("refuses a step that compares a date, time, duration or expiry value: %o", (condition) => {
    expect(isDateCondition(condition)).toBe(true);
  });

  it.each([
    { kind: "equals", field: "permit.permitStatus", value: "Active" },
    { kind: "equals", field: "permit.serviceId", value: 2020 },
    { kind: "atLeast", field: "permit.editCount", value: 3 },
    { kind: "equals", field: "pod.disabilityTypeId", value: 2 },
    { kind: "found", source: "permit", value: false },
  ] satisfies Condition[])("allows an ordinary comparison: %o", (condition) => {
    expect(isDateCondition(condition)).toBe(false);
  });
});
