import { describe, expect, it } from "vitest";
import { checkSubjects, evaluateRule, type RuleStep } from "../src/rule-steps";
import type { DataRecord } from "../src/rules";
import { dateWindow, hasNegation, windowConditions } from "../src/server/date-window";

const today = "2026-12-10";
const dayFromToday = (days: number) => new Date(Date.parse(`${today}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const pod = (expiryDate: string): DataRecord => ({ source: "pod", label: "PoD card", record: { expiryDate } as never, status: "found" });

/** The days from today (negative is past) on which a card's expiry date meets the phrase, among `days`. */
function matchingDays(words: string, days: readonly number[]) {
  const window = dateWindow(words);
  if (!window) throw new Error(`No window for: ${words}`);
  const steps: RuleStep[] = [{ summary: "S", when: windowConditions("pod.expiryDate", window), reply: "R.", replySource: "quoted" }];
  return days.filter((day) => evaluateRule(steps, checkSubjects([pod(dayFromToday(day))])[0], today).status === "reply");
}

describe("dateWindow", () => {
  it.each([
    ["the PoD card expired more than 90 days ago", [-91, -90, -89, 0], [-91]],
    ["the card expired more than 2 weeks ago", [-15, -14, -13], [-15]],
    ["the card expired at least 14 days ago", [-15, -14, -13], [-15, -14]],
    ["the card expired within the last 30 days", [-31, -30, -29, -1, 0, 1], [-30, -29, -1]],
    ["the card expired in the last 7 days", [-8, -7, -1, 0], [-7, -1]],
    ["the card expired less than 10 days ago", [-10, -9, -1, 0], [-9, -1]],
    ["the card expires within 2 weeks", [-89, -1, 0, 14, 15], [0, 14]],
    ["the card expires within the next 10 days", [-1, 0, 10, 11], [0, 10]],
    ["the card expires in less than 10 days", [-1, 0, 9, 10], [0, 9]],
    ["the card expires more than 30 days from today", [0, 30, 31], [31]],
    ["it has been 30 days or more after expiry", [-31, -30, -29, 0], [-31, -30]],
    ["it has been more than 30 days since it expired", [-31, -30, -29], [-31]],
  ])("checks %s on exactly the right days", (words, days, expected) => {
    expect(matchingDays(words, days)).toEqual(expected);
  });

  it("gives the bounds the review asked for", () => {
    expect(dateWindow("the card expired within the last 30 days")).toEqual({ from: -30, before: 0 });
    expect(dateWindow("the permit expires within 2 weeks")).toEqual({ from: 0, before: 15 });
    expect(windowConditions("permit.expiryDate", { from: 0, before: 15 })).toEqual([
      { kind: "onOrAfterToday", field: "permit.expiryDate" }, { kind: "beforeToday", field: "permit.expiryDate", days: 15 },
    ]);
  });

  it.each([
    "the card expired 90 days ago",
    "the card expires in 30 days",
    "the card expired within 30 days",
    "the card expires within 3 months",
    "the card expired between 10 and 20 days ago",
    "the card expired more than 2 weeks but less than 30 days ago",
    "the card expired more than 90 days ago or recently",
    "the card expired no more than 0 days ago",
    "the card has expired",
    "the permit does not expire within 30 days",
    "the permit expires in more than 30 days unless renewed",
    "the PoD card has not expired more than 90 days ago",
    "the permit won’t expire in the next 14 days",
    "the permit is not within 2 weeks of expiry",
    "the card expired no longer than 30 days ago",
    "the card expires within 7 days except for renewals",
    "the card never expired more than 90 days ago",
  ])("sets no window it can't make exact: %s", (words) => {
    expect(dateWindow(words)).toBeNull();
  });
});

describe("negation in the clause", () => {
  it.each([
    ["the permit expires within 30 days", "If the permit does not expire within 30 days, reply \"No renewal is needed yet.\""],
    ["the permit expires in more than 30 days", "Tell the customer to renew now, unless the permit expires in more than 30 days."],
    ["the card expires within 7 days", "Reply \"Renew now.\" except when the card expires within 7 days."],
    ["the card expired within the last 30 days", "If the card expired within the last 30 days, reply \"Renew.\" Otherwise, if not, wait."],
  ])("sets no window for %s when its sentence has a negation", (words, clause) => {
    expect(dateWindow(words)).not.toBeNull();
    expect(dateWindow(words, clause)).toBeNull();
  });
});

describe("Arabic negation", () => {
  it.each(["لا", "لم", "لن", "ليس", "غير", "إلا", "إلّا", "بدون", "ما", "ولا", "فلن"])("finds %s as a word", (word) => {
    expect(hasNegation(`إذا ${word} انتهت البطاقة`)).toBe(true);
    expect(dateWindow("the card expires within 30 days", `إذا ${word} the card expires within 30 days`)).toBeNull();
  });
  it("doesn't find a negation inside a longer Arabic word", () => {
    expect(hasNegation("إذا انتهت صلاحية البطاقة")).toBe(false);
  });
});
