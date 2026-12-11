// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { IssueLookupResponse, PermitApi } from "../src/permits";
import type { Rule, RuleApi, RuleTranslation } from "../src/rules";
import type { RuleStep } from "../src/rule-steps";
import { mountRuleChecks } from "../src/workspace-rule-checks-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const legacy: Rule = {
  id: "RULE-0001", title: "Expired PoD card", appliesWhen: "If the PoD card expired, tell the user to renew it.", message: "", service: null,
  aiData: ["pod"], topic: null, steps: null, active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: "Administrator (Admin)", updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
};
const noCard: RuleStep = { summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" };
const stillValid: RuleStep = { summary: "Card still valid", when: [{ kind: "onOrAfterToday", field: "pod.expiryDate" }],
  reply: "Your card is valid until {pod.expiryDate}.", replySource: "drafted" };
const translation: RuleTranslation = { topic: "pod-renew", unsupported: [], model: "qwen2.5:14b", steps: [noCard, stillValid] };
const confirmed: Rule = { ...legacy, id: "RULE-0002", title: "Renew PoD card", topic: "pod-renew", steps: [noCard] };
const description = 'If no PoD card is found, say "We couldn\'t find a PoD card." If the card is still valid, give its expiry date.';

let api: { [K in keyof RuleApi]: ReturnType<typeof vi.fn> };
let permits: { lookupIssue: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  api = {
    list: vi.fn(async () => ({ rules: [legacy, confirmed] })),
    add: vi.fn(async () => ({ id: "RULE-0003" })),
    edit: vi.fn(async (id: string) => ({ ...confirmed, id })),
    deactivate: vi.fn(async () => undefined),
    translate: vi.fn(async () => translation),
    check: vi.fn(),
    test: vi.fn(),
    rephraseDescription: vi.fn(),
  };
  permits = { lookupIssue: vi.fn() };
});

const mount = () => mountRuleChecks($("#workspace"), api as unknown as RuleApi, permits as unknown as PermitApi);
const type = (selector: string, value: string) => {
  const field = $<HTMLInputElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("input"));
};
const save = () => $<HTMLButtonElement>("#rule-check-save");
async function translateDraft(text = description) {
  type("#rule-check-title", "Renew PoD card");
  type("#rule-check-applies-when", text);
  $<HTMLButtonElement>("#rule-check-translate").click();
  await vi.waitFor(() => expect($("#rule-check-steps-preview").textContent).not.toBe(""));
}

it("lists only rules with confirmed steps", async () => {
  mount();
  await vi.waitFor(() => expect($("#rule-checks-count").textContent).toBe("1 active"));
  expect($("#rule-checks-library").textContent).toContain("Renew PoD card");
  expect($("#rule-checks-library").textContent).toContain("When no PoD card was found");
  expect($("#rule-checks-library").textContent).not.toContain("Expired PoD card");
});

it("translates a rule, shows When → Reply with the topic, and saves the confirmed steps", async () => {
  mount();
  expect(save().disabled).toBe(true);
  await translateDraft();
  expect(api.translate).toHaveBeenCalledWith({ title: "Renew PoD card", appliesWhen: description });
  const preview = $("#rule-check-steps-preview").textContent!;
  expect(preview).toContain("When no PoD card was found");
  expect(preview).toContain("Reply: We couldn't find a PoD card.");
  expect(preview).toContain("When PoD card expiry date is today or later");
  expect(preview).toContain("Drafted by AI · check the wording");
  expect($<HTMLSelectElement>("#rule-check-topic").value).toBe("pod-renew");
  expect(save().disabled).toBe(false);
  save().click();
  await vi.waitFor(() => expect($("#rule-check-form-feedback").textContent).toContain("Saved as RULE-0003"));
  expect(api.add).toHaveBeenCalledWith({ title: "Renew PoD card", appliesWhen: description, topic: "pod-renew", steps: translation.steps });
  expect($("#rule-check-steps-preview").textContent).toBe("");
});

it("keeps a topic the agent already chose", async () => {
  mount();
  $<HTMLSelectElement>("#rule-check-topic").value = "any";
  await translateDraft();
  expect($<HTMLSelectElement>("#rule-check-topic").value).toBe("any");
});

it("blocks saving after the description changes until it is translated again", async () => {
  mount();
  await translateDraft();
  type("#rule-check-applies-when", `${description} Also say thanks.`);
  expect(save().disabled).toBe(true);
  expect($("#rule-check-steps-preview").textContent).toBe("");
  await translateDraft();
  type("#rule-check-title", "Another title");
  expect(save().disabled).toBe(true);
  expect($("#rule-check-steps-preview").textContent).toBe("");
});

it("lists sentences that can't be checked and keeps Save disabled", async () => {
  api.translate.mockResolvedValueOnce({ ...translation, unsupported: ["if the customer sounds upset"] });
  mount();
  await translateDraft();
  expect($('#rule-check-steps-preview [role="alert"]').textContent).toContain("if the customer sounds upset");
  expect(save().disabled).toBe(true);
});

it("shows a fixed message when translation fails", async () => {
  api.translate.mockRejectedValueOnce(new Error("Rules can't be translated while the local AI is unavailable."));
  mount();
  type("#rule-check-title", "T");
  type("#rule-check-applies-when", "Say hi.");
  $<HTMLButtonElement>("#rule-check-translate").click();
  await vi.waitFor(() => expect($("#rule-check-translate-feedback").textContent).toContain("local AI is unavailable"));
  expect(save().disabled).toBe(true);
});

it("edits only a confirmed rule after translating again", async () => {
  mount();
  await vi.waitFor(() => expect($('[aria-label="Edit RULE-0002"]')).toBeTruthy());
  expect($('[aria-label="Edit RULE-0001"]')).toBeNull();
  $<HTMLButtonElement>('[aria-label="Edit RULE-0002"]').click();
  expect($("#rule-check-form-title").textContent).toBe("Edit RULE-0002");
  $<HTMLButtonElement>("#rule-check-translate").click();
  await vi.waitFor(() => expect(save().disabled).toBe(false));
  save().click();
  await vi.waitFor(() => expect(api.edit).toHaveBeenCalledWith("RULE-0002", expect.objectContaining({ topic: "pod-renew", steps: translation.steps })));
});

it("deactivates a rule after confirmation", async () => {
  mount();
  await vi.waitFor(() => expect($('[aria-label="Deactivate RULE-0002"]')).toBeTruthy());
  const deactivate = $<HTMLButtonElement>('[aria-label="Deactivate RULE-0002"]');
  deactivate.click();
  expect(api.deactivate).not.toHaveBeenCalled();
  deactivate.click();
  await vi.waitFor(() => expect(api.deactivate).toHaveBeenCalledWith("RULE-0002"));
});

it("tests the translated steps on live data in the browser, without a model", async () => {
  const lookup = {
    found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [],
      pod: { "784000000000000": { data: { expiryDate: "2099/01/01" } } } } }],
  } as IssueLookupResponse;
  permits.lookupIssue.mockResolvedValue(lookup);
  mount();
  $<HTMLButtonElement>("#rule-check-test").click();
  expect($("#rule-check-test-feedback").textContent).toBe("Translate the rule first.");
  await translateDraft();
  type("#rule-check-test-issue", "Renew my PoD card. EID 784-0000-0000000-0");
  $<HTMLButtonElement>("#rule-check-test").click();
  await vi.waitFor(() => expect($("#rule-check-test-result").textContent).toContain("Your card is valid until 1 January 2099."));
  expect(permits.lookupIssue).toHaveBeenCalledWith("Renew my PoD card. EID 784-0000-0000000-0");
  expect(api.test).not.toHaveBeenCalled();
  expect(api.check).not.toHaveBeenCalled();
});

it("shows why a test couldn't check a step", async () => {
  permits.lookupIssue.mockResolvedValue({
    found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [],
      pod: { "784000000000000": { error: "timeout" } } } }],
  } as IssueLookupResponse);
  mount();
  await translateDraft();
  type("#rule-check-test-issue", "Renew my PoD card. EID 784-0000-0000000-0");
  $<HTMLButtonElement>("#rule-check-test").click();
  await vi.waitFor(() => expect($("#rule-check-test-result").textContent).toContain("PoD card lookup failed: the permit service didn't respond in time"));
});

const podLookup = (pod: { data?: object; error?: string }): IssueLookupResponse => ({
  found: 1, applicationsFound: 0, applications: [],
  lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [],
    pod: { "784000000000000": pod } } }],
} as IssueLookupResponse);

async function checkIssue(text: string) {
  type("#rule-check-issue", text);
  $<HTMLButtonElement>("#rule-check-run").click();
  await vi.waitFor(() => expect($("#rule-check-feedback").textContent).toContain("Checked saved rules"));
}

it("checks a live issue, offers its reply, and re-checks a changed request type without another lookup", async () => {
  permits.lookupIssue.mockResolvedValue(podLookup({ data: { expiryDate: "2099/01/01" } }));
  api.list.mockResolvedValue({ rules: [legacy, { ...confirmed, steps: [noCard, stillValid] },
    { ...confirmed, id: "RULE-0003", title: "Renew permit", topic: "permit-renew",
      steps: [{ summary: "Always", when: [], reply: "Permit renewal reply.", replySource: "quoted" }] }] });
  mount();
  await vi.waitFor(() => expect($("#rule-checks-count").textContent).toBe("2 active"));
  await checkIssue("Renew my PoD card, EID 784-0000-0000000-0");
  expect($("#rule-checks-results").textContent).toContain("Your card is valid until 1 January 2099.");
  expect($("#rule-checks-results").textContent).not.toContain("Permit renewal reply.");
  expect($<HTMLSelectElement>("#rule-check-request-type").value).toBe("pod-renew");
  $<HTMLButtonElement>("#rule-checks-results .rule-match button").click();
  expect($<HTMLTextAreaElement>("#rule-check-response").value).toBe("Your card is valid until 1 January 2099.");
  const writeText = vi.fn(async () => undefined);
  const clipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    [...$("#rule-checks-results").querySelectorAll("button")].find((button) => button.textContent === "Copy message")!.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("Your card is valid until 1 January 2099."));
  } finally {
    if (clipboard) Object.defineProperty(navigator, "clipboard", clipboard);
    else Reflect.deleteProperty(navigator, "clipboard");
  }
  $<HTMLSelectElement>("#rule-check-request-type").value = "permit-renew";
  $("#rule-check-request-type").dispatchEvent(new Event("change"));
  expect($("#rule-checks-results").textContent).toContain("Permit renewal reply.");
  expect(permits.lookupIssue).toHaveBeenCalledTimes(1);
  expect(api.check).not.toHaveBeenCalled();
});

it("shows a fixed lookup problem and collapses rules that do not apply", async () => {
  api.list.mockResolvedValue({ rules: [{ ...confirmed, steps: [stillValid] }] });
  permits.lookupIssue.mockResolvedValueOnce(podLookup({ data: { expiryDate: "2020/01/01" } }))
    .mockResolvedValueOnce(podLookup({ error: "timeout" }));
  mount();
  await vi.waitFor(() => expect($("#rule-checks-count").textContent).toBe("1 active"));
  await checkIssue("Renew my PoD card, EID 784-0000-0000000-0");
  expect($("#rule-checks-results details").textContent).toContain("doesn't apply");
  await checkIssue("Renew my PoD card, EID 784-0000-0000000-0");
  expect($("#rule-checks-results .rule-problem").textContent).toContain("PoD card lookup failed");
});

it("shows one hint when the issue has no IDs", async () => {
  permits.lookupIssue.mockResolvedValue({ found: 0, applicationsFound: 0, applications: [], lookups: [] });
  mount();
  await vi.waitFor(() => expect($("#rule-checks-count").textContent).toBe("1 active"));
  await checkIssue("Renew my PoD card");
  expect($("#rule-checks-results").textContent).toContain("Add the customer's Emirates ID or application ID");
  expect($("#rule-checks-results").querySelectorAll(".hint")).toHaveLength(1);
  expect($("#rule-checks-results .rule-problem")).toBeNull();
});

it("reports a failed permit lookup as a problem card", async () => {
  permits.lookupIssue.mockRejectedValue(new Error("The permit service took too long to respond."));
  mount();
  await vi.waitFor(() => expect($("#rule-checks-count").textContent).toBe("1 active"));
  type("#rule-check-issue", "Renew my PoD card, EID 784-0000-0000000-0");
  $<HTMLButtonElement>("#rule-check-run").click();
  await vi.waitFor(() => expect($("#rule-checks-results .rule-problem").textContent).toContain("PoD card lookup failed"));
  expect($("#rule-checks-results").textContent).not.toContain("Add the customer's Emirates ID");
});
