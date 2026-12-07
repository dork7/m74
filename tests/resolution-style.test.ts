import { describe, expect, it } from "vitest";
import { applyStyleFix, checkResolution, type StyleRule } from "../src/resolution-style";

const rules = (text: string) => checkResolution(text).map((warning) => warning.rule);

/** Applies the first fix-able warning of `rule` and returns the new text. */
function fixFirst(text: string, rule: StyleRule) {
  const warning = checkResolution(text).find((candidate) => candidate.rule === rule && candidate.fix !== undefined);
  expect(warning, `no ${rule} fix for "${text}"`).toBeDefined();
  return applyStyleFix(text, warning!);
}

/** Applies every fix, one at a time, until none is left. */
function fixAll(text: string) {
  let current = text;
  for (let step = 0; step < 20; step++) {
    const warning = checkResolution(current).find((candidate) => candidate.fix !== undefined);
    if (!warning) return current;
    current = applyStyleFix(current, warning);
  }
  throw new Error("fixes did not settle");
}

// The "Do" column and worked examples of the TAMM CRM Case Resolution Writing Guidelines.
const guidelineDos = [
  "You can update your driving licence by visiting the nearest service centre or through the TAMM app.",
  "To renew your driving licence, please apply through the TAMM app.",
  "I have raised the request. Let me know if there is anything else I can help you with.",
  "Your permit has been renewed.",
  "Submit the documents online.",
  "Upload a copy of your Emirates ID.",
  "Log into your account\nTap on 'Apply'\nUpload your documents",
  "Apply online: https://www.tamm.abudhabi",
  "Check your application status for Economic Licence Renewal through the TAMM app or portal: Go to the homepage; Tap 'My TAMM'; Select 'My Requests' or 'Service Status' to view updates.",
  "Apply for Pest Control service through: https://www.tamm.abudhabi/pest-control",
  "We've received another request for the same service via phone, under reference number: 250506-6039498. To avoid confusion and ensure smoother follow-up, we'll close this case and continue supporting you through the original request.",
  "Your proposal to add an additional bus to Route Musaffah-110 during peak hours has been shared with the Integrated Transport Centre for their review.",
  "Thank you for your message. Your feedback has been shared with the team.",
  "The service has been provided. The pesticide treatment will continue working for up to 15 days as the infestation clears. If you still see pests after 15 days, contact us again.",
  "Your appointment is on 15 April 2025 at 10:30 AM. The fee is AED 35,000 and the delivery charge is AED 120.50.",
  "The office closes at Midnight and reopens at Noon. Your registered number is +971 50 1234 567.",
];

// The "Don't" column, with the rules each one breaks.
const guidelineDonts: [string, StyleRule[]][] = [
  ["Kindly be advised that in order to update your licence, it is required that you visit the centre.", ["formalPhrase"]],
  ["Write license, organize, customize and center.", ["usSpelling"]],
  ["Dear Customer, Thank you for contacting Abu Dhabi Contact centre, To renew your licence apply online.", ["greeting"]],
  ["i have raised the request let me know if there is anything else", ["sentenceStart", "lowercaseI"]],
  ["YOUR PERMIT HAS BEEN RENEWED", ["allCaps"]],
  ["The documents should be submitted online.", ["passiveVoice"]],
  ["Please be informed that you need to upload a copy of your Emirates ID.", ["formalPhrase"]],
  ["The customer was informed with the information through the Investor Dashboard.", ["thirdPerson"]],
  ["Dear Customer, Kindly note that you have duplicate case.", ["greeting", "formalPhrase"]],
  ["Your appointment is on 15/04/2025.", ["dateFormat"]],
  ["The fee is AED35k.", ["currencyFormat"]],
  ["The charge is AED120.5 today.", ["currencyFormat"]],
  ["Your visit is at 14:30.", ["timeFormat"]],
  ["Call us on 0501234567 for help.", ["phoneFormat", "channelRedirect"]],
  ["Your request is approved. Best regards", ["signOff"]],
  ["Please send us an email with the documents.", ["channelRedirect"]],
];

describe("checkResolution", () => {
  it.each(guidelineDos)("finds nothing in the guidelines' example: %s", (text) => {
    expect(checkResolution(text)).toEqual([]);
  });

  it.each(guidelineDonts)("flags the guidelines' counter-example: %s", (text, expected) => {
    expect([...new Set(rules(text))].sort()).toEqual([...expected].sort());
  });

  it("gives every warning a message and the span it found", () => {
    const text = "Please organize the documents.";
    const [warning] = checkResolution(text);
    expect(warning).toMatchObject({ rule: "usSpelling", fix: "organise" });
    expect(text.slice(warning.start, warning.end)).toBe("organize");
    expect(warning.message).toContain("organise");
  });

  it("leaves Arabic text alone rather than guessing", () => {
    expect(checkResolution("تم استلام طلبك وتم تقديمه نيابة عنك برقم PPOD-202504681.")).toEqual([]);
  });

  it("does not flag application IDs, reference numbers or URLs as dates or phone numbers", () => {
    expect(checkResolution("Your application PPOD-202504681 under reference 250506-6039498 is approved. See https://www.tamm.abudhabi/a/b.")).toEqual([]);
  });

  it("warns about a time that needs AM or PM without guessing which", () => {
    const [warning] = checkResolution("Your visit is at 10:30.");
    expect(warning.rule).toBe("timeFormat");
    expect(warning.fix).toBeUndefined();
  });

  it("warns about an impossible date without fixing it", () => {
    const [warning] = checkResolution("Your visit is on 31/02/2025.");
    expect(warning.rule).toBe("dateFormat");
    expect(warning.fix).toBeUndefined();
  });
});

describe("applyStyleFix", () => {
  it.each([
    ["Your driving license is ready.", "usSpelling", "Your driving licence is ready."],
    ["License renewed.", "usSpelling", "Licence renewed."],
    ["Visit the CENTER today.", "usSpelling", "Visit the CENTRE today."],
    ["Your request was canceled.", "usSpelling", "Your request was cancelled."],
    ["Your appointment is on 15/04/2025.", "dateFormat", "Your appointment is on 15 April 2025."],
    ["Your appointment is on 5/4/25.", "dateFormat", "Your appointment is on 5 April 2025."],
    ["Your appointment is on 2025-04-15.", "dateFormat", "Your appointment is on 15 April 2025."],
    ["Your visit is at 14:30.", "timeFormat", "Your visit is at 2:30 PM."],
    ["Your visit is at 00:00.", "timeFormat", "Your visit is at Midnight."],
    ["Your visit is at 12:00.", "timeFormat", "Your visit is at Noon."],
    ["Your visit is at 00:15.", "timeFormat", "Your visit is at 12:15 AM."],
    ["Your visit is at 9:15am.", "timeFormat", "Your visit is at 9:15 AM."],
    ["The fee is AED35000.", "currencyFormat", "The fee is AED 35,000."],
    ["The fee is 35000 AED.", "currencyFormat", "The fee is AED 35,000."],
    ["The fee is AED120.5.", "currencyFormat", "The fee is AED 120.50."],
    ["The fee is AED35k.", "currencyFormat", "The fee is AED 35,000."],
    ["The fee is 1,250 dirhams.", "currencyFormat", "The fee is AED 1,250."],
    ["Your number is 0501234567.", "phoneFormat", "Your number is +971 50 1234 567."],
    ["Your number is 00971-50-123-4567.", "phoneFormat", "Your number is +971 50 1234 567."],
    ["Dear Customer, your permit is renewed.", "greeting", "Your permit is renewed."],
    ["Thank you for contacting Abu Dhabi Contact Centre. Your permit is renewed.", "greeting", "Your permit is renewed."],
    ["Your permit is renewed. Thank you for contacting us.", "signOff", "Your permit is renewed."],
    ["Your permit is renewed.\n\nBest regards,\nTAMM Team", "signOff", "Your permit is renewed."],
    ["your permit is renewed.", "sentenceStart", "Your permit is renewed."],
    ["We called you. i explained the steps.", "lowercaseI", "We called you. I explained the steps."],
  ] as [string, StyleRule, string][])("%s → %s fix", (text, rule, fixed) => {
    expect(fixFirst(text, rule)).toBe(fixed);
  });

  it("fixes the guidelines' greeting counter-example step by step", () => {
    expect(fixAll("Dear Customer, Thank you for contacting Abu Dhabi Contact centre, To renew your licence apply online."))
      .toBe("To renew your licence apply online.");
  });

  it("leaves the text unchanged when it no longer holds what the warning found", () => {
    const [warning] = checkResolution("Please organize it.");
    expect(applyStyleFix("Please arrange it.", warning)).toBe("Please arrange it.");
  });

  it("leaves tone and structure to the agent: no fix for formal phrases, passive voice or redirects", () => {
    const text = "Kindly note the documents should be submitted. The customer was told to call us on the hotline.";
    for (const warning of checkResolution(text).filter((candidate) => ["formalPhrase", "passiveVoice", "thirdPerson", "channelRedirect", "allCaps"].includes(candidate.rule))) {
      expect(warning.fix).toBeUndefined();
    }
  });
});
