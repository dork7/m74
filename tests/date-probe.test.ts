// Every wording from an independent probe of the date check (2026-12-23), in both directions: rules with a date or time
// condition are listed with no steps whatever the model returns and can't be saved; ordinary rules are not listed.
import { describe, expect, it } from "vitest";
import { conditionPart, statesDateOrTime } from "../src/server/date-sentences";
import { isDateCondition, type Condition } from "../src/rule-steps";
import { probedDateRules, probedOrdinaryRules } from "./date-probe-wordings";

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
