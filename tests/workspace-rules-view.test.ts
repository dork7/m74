// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { IssueLookupResponse, PermitApi } from "../src/permits";
import type { Rule, RuleApi, RuleTranslation } from "../src/rules";
import type { RuleStep } from "../src/rule-steps";
import { mountRules } from "../src/workspace-rules-view";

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

const mount = () => mountRules($("#workspace"), api as unknown as RuleApi, permits as unknown as PermitApi);
const type = (selector: string, value: string) => {
  const field = $<HTMLInputElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("input"));
};
const save = () => $<HTMLButtonElement>("#rule-save");
async function translateDraft(text = description) {
  type("#rule-title", "Renew PoD card");
  type("#rule-applies-when", text);
  $<HTMLButtonElement>("#rule-translate").click();
  await vi.waitFor(() => expect($("#rule-steps-preview").textContent).not.toBe(""));
}

it("marks rules without steps as needing confirmation, and shows confirmed steps", async () => {
  mount();
  await vi.waitFor(() => expect($("#rules-count").textContent).toBe("2 active"));
  const [first, second] = [...document.querySelectorAll("#rules-library article")];
  expect(first.textContent).toContain("Needs confirming");
  expect(second.textContent).toContain("PoD card · Renew");
  expect(second.textContent).toContain("When no PoD card was found");
  expect(second.textContent).not.toContain("Needs confirming");
  expect($("#rule-rephrase")).toBeNull();
  expect($("#rule-service")).toBeNull();
});

it("translates a rule, shows When → Reply with the topic, and saves the confirmed steps", async () => {
  mount();
  expect(save().disabled).toBe(true);
  await translateDraft();
  expect(api.translate).toHaveBeenCalledWith({ title: "Renew PoD card", appliesWhen: description });
  const preview = $("#rule-steps-preview").textContent!;
  expect(preview).toContain("When no PoD card was found");
  expect(preview).toContain("Reply: We couldn't find a PoD card.");
  expect(preview).toContain("When PoD card expiry date is today or later");
  expect(preview).toContain("Drafted by AI · check the wording");
  expect($<HTMLSelectElement>("#rule-topic").value).toBe("pod-renew");
  expect(save().disabled).toBe(false);
  save().click();
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toContain("Saved as RULE-0003"));
  expect(api.add).toHaveBeenCalledWith({ title: "Renew PoD card", appliesWhen: description, topic: "pod-renew", steps: translation.steps });
  expect($("#rule-steps-preview").textContent).toBe("");
});

it("keeps a topic the agent already chose", async () => {
  mount();
  $<HTMLSelectElement>("#rule-topic").value = "any";
  await translateDraft();
  expect($<HTMLSelectElement>("#rule-topic").value).toBe("any");
});

it("blocks saving after the description changes until it is translated again", async () => {
  mount();
  await translateDraft();
  type("#rule-applies-when", `${description} Also say thanks.`);
  expect(save().disabled).toBe(true);
  expect($("#rule-steps-preview").textContent).toBe("");
});

it("lists sentences that can't be checked and keeps Save disabled", async () => {
  api.translate.mockResolvedValueOnce({ ...translation, unsupported: ["if the customer sounds upset"] });
  mount();
  await translateDraft();
  expect($('#rule-steps-preview [role="alert"]').textContent).toContain("if the customer sounds upset");
  expect(save().disabled).toBe(true);
});

it("shows a fixed message when translation fails", async () => {
  api.translate.mockRejectedValueOnce(new Error("Rules can't be translated while the local AI is unavailable."));
  mount();
  type("#rule-title", "T");
  type("#rule-applies-when", "Say hi.");
  $<HTMLButtonElement>("#rule-translate").click();
  await vi.waitFor(() => expect($("#rule-translate-feedback").textContent).toContain("local AI is unavailable"));
  expect(save().disabled).toBe(true);
});

it("confirms a legacy rule by editing, translating and saving", async () => {
  mount();
  await vi.waitFor(() => expect($('[aria-label="Edit RULE-0001"]')).toBeTruthy());
  $<HTMLButtonElement>('[aria-label="Edit RULE-0001"]').click();
  expect($("#rule-form-title").textContent).toBe("Edit RULE-0001");
  expect($<HTMLTextAreaElement>("#rule-applies-when").value).toBe(legacy.appliesWhen);
  expect(save().disabled).toBe(true);
  $<HTMLButtonElement>("#rule-translate").click();
  await vi.waitFor(() => expect(save().disabled).toBe(false));
  save().click();
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ topic: "pod-renew", steps: translation.steps }));
});

it("deactivates a rule after confirmation", async () => {
  mount();
  await vi.waitFor(() => expect($('[aria-label="Deactivate RULE-0001"]')).toBeTruthy());
  const deactivate = $<HTMLButtonElement>('[aria-label="Deactivate RULE-0001"]');
  deactivate.click();
  expect(api.deactivate).not.toHaveBeenCalled();
  deactivate.click();
  await vi.waitFor(() => expect(api.deactivate).toHaveBeenCalledWith("RULE-0001"));
});

it("tests the translated steps on live data in the browser, without a model", async () => {
  const lookup = {
    found: 1, applicationsFound: 0, applications: [],
    lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [],
      pod: { "784000000000000": { data: { expiryDate: "2099/01/01" } } } } }],
  } as IssueLookupResponse;
  permits.lookupIssue.mockResolvedValue(lookup);
  mount();
  $<HTMLButtonElement>("#rule-test").click();
  expect($("#rule-test-feedback").textContent).toBe("Translate the rule first.");
  await translateDraft();
  type("#rule-test-issue", "Renew my PoD card. EID 784-0000-0000000-0");
  $<HTMLButtonElement>("#rule-test").click();
  await vi.waitFor(() => expect($("#rule-test-result").textContent).toContain("Your card is valid until 1 January 2099."));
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
  type("#rule-test-issue", "Renew my PoD card. EID 784-0000-0000000-0");
  $<HTMLButtonElement>("#rule-test").click();
  await vi.waitFor(() => expect($("#rule-test-result").textContent).toContain("PoD card lookup failed: the permit service didn't respond in time"));
});
