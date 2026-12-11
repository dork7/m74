// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { Rule, RuleApi } from "../src/rules";
import { mountRules } from "../src/workspace-rules-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const stored: Rule = {
  id: "RULE-0001", title: "Expired PoD card", appliesWhen: null, message: "Renew the PoD card first.", service: null,
  aiData: ["pod"], topic: null, steps: null, active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: "Administrator (Admin)", updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
};
let api: { [K in keyof RuleApi]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  api = {
    list: vi.fn(async () => ({ rules: [stored] })),
    add: vi.fn(async () => ({ id: "RULE-0002" })),
    edit: vi.fn(async (id: string) => ({ ...stored, id })),
    deactivate: vi.fn(async () => undefined),
    check: vi.fn(),
    test: vi.fn(async () => ({ ruleId: "draft", applies: "yes", reason: "isEditable is false.", response: "Modification is unavailable.", model: "test", records: 1 })),
    translate: vi.fn(),
    rephraseDescription: vi.fn(async () => ({ description: "You are a support agent. If isEditable is false, explain that modification is unavailable.", model: "test" })),
  };
});

const type = (selector: string, value: string) => {
  const field = $<HTMLInputElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("change"));
};

it("lists rules with their AI check and attribution, and has no permit data condition fields", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-count").textContent).toBe("1 active"));
  expect($("#rules-library").textContent).toContain("Reads PoD card data");
  expect($("#rules-library").textContent).toContain("by Administrator (Admin)");
  expect(document.querySelector("#rule-condition-source, #rule-condition-field, #rule-condition-operator, #rule-condition-value")).toBeNull();
});

it("shows only legacy rules when saved checks share the rules table", async () => {
  api.list.mockResolvedValue({ rules: [stored, { ...stored, id: "RULE-0003", title: "Saved checks", topic: "pod-renew",
    steps: [{ summary: "Always", when: [], reply: "Renew the card.", replySource: "quoted" }] }] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-count").textContent).toBe("1 active"));
  expect($("#rules-library").textContent).toContain("Expired PoD card");
  expect($("#rules-library").textContent).not.toContain("Saved checks");
  expect($("#rule-rephrase")).toBeTruthy();
});

it("adds a rule described in plain words", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  expect($<HTMLTextAreaElement>("#rule-applies-when").maxLength).toBe(-1);
  type("#rule-title", "Dubai plates");
  type("#rule-applies-when", "Customer cannot add a Dubai plate");
  $<HTMLButtonElement>("#rule-save").click();

  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toContain("Saved as RULE-0002"));
  expect(api.add).toHaveBeenCalledWith({
    title: "Dubai plates", appliesWhen: "Customer cannot add a Dubai plate",
    service: undefined,
  });
  expect($<HTMLInputElement>("#rule-title").value).toBe("");
});

it("rephrases a draft in place after the local AI responds, without saving it", async () => {
  let finish: () => void = () => undefined;
  api.rephraseDescription.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ description: "You are a support agent. Check isEditable before answering.", model: "test" });
  }));
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Permit modification");
  type("#rule-applies-when", "If isEditable is false, say modification is unavailable.");
  $<HTMLButtonElement>("#rule-rephrase").click();
  expect(api.rephraseDescription).toHaveBeenCalledWith("If isEditable is false, say modification is unavailable.");
  expect($<HTMLButtonElement>("#rule-save").disabled).toBe(true);
  expect($("#rule-rephrase-fabs").hidden).toBe(false);
  expect($("#rule-rephrase-fabs .rule-ai-fab").textContent).toContain("Agent working…");
  expect($("#rule-rephrase-fabs .rule-ai-fab").classList.contains("permit-fab-enter")).toBe(true);
  finish();
  await vi.waitFor(() => expect($<HTMLTextAreaElement>("#rule-applies-when").value).toBe("You are a support agent. Check isEditable before answering."));
  expect($("#rule-rephrase-fabs").hidden).toBe(true);
  expect($("#rule-rephrase-feedback").textContent).toContain("Review and save");
  expect(api.add).not.toHaveBeenCalled();
});

it("keeps a description the user changed while AI was rephrasing", async () => {
  let finish: () => void = () => undefined;
  api.rephraseDescription.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ description: "Old rewrite", model: "test" });
  }));
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-applies-when", "Original draft");
  $<HTMLButtonElement>("#rule-rephrase").click();
  type("#rule-applies-when", "Updated draft");
  finish();
  await vi.waitFor(() => expect($("#rule-rephrase-feedback").textContent).toContain("description changed"));
  expect($<HTMLTextAreaElement>("#rule-applies-when").value).toBe("Updated draft");
});

it("requires a description before saving", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Something");
  expect($<HTMLTextAreaElement>("#rule-applies-when").required).toBe(true);
  $<HTMLButtonElement>("#rule-save").click();
  expect(api.add).not.toHaveBeenCalled();
});

it("edits a rule in the form and deactivates one after confirmation", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0001"));
  $<HTMLButtonElement>('[aria-label="Edit RULE-0001"]').click();
  expect($("#rule-form-title").textContent).toBe("Edit RULE-0001");
  expect($("#rule-ai-pod")).toBeNull();
  type("#rule-applies-when", "If the PoD card expired, tell the user to renew it.");
  $<HTMLButtonElement>("#rule-save").click();
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ appliesWhen: "If the PoD card expired, tell the user to renew it." }));
  expect($("#rule-form-title").textContent).toBe("Add a rule");

  await vi.waitFor(() => expect($('[aria-label="Deactivate RULE-0001"]')).toBeTruthy());
  const deactivate = $<HTMLButtonElement>('[aria-label="Deactivate RULE-0001"]');
  deactivate.click();
  expect(api.deactivate).not.toHaveBeenCalled();
  deactivate.click();
  await vi.waitFor(() => expect(api.deactivate).toHaveBeenCalledWith("RULE-0001"));
});

it("saves a description that names the customer data to read", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Expired PoD card");
  type("#rule-applies-when", "If the PoD card expired, tell the user to renew it.");
  $<HTMLButtonElement>("#rule-save").click();
  await vi.waitFor(() => expect(api.add).toHaveBeenCalled());
  expect(api.add.mock.calls[0][0]).toMatchObject({ title: "Expired PoD card", appliesWhen: "If the PoD card expired, tell the user to renew it." });
});

it("tests an unsaved description using the identifier in the sample issue", async () => {
  let finish: () => void = () => undefined;
  api.test.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ ruleId: "draft", applies: "yes", reason: "isEditable is false.",
      response: "Modification is unavailable.", model: "test", records: 1 });
  }));
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Permit modification");
  type("#rule-applies-when", "If isEditable is false, explain that modification is unavailable.");
  type("#rule-test-issue", "I want to modify my permit. Emirates ID 784-0000-0000000-0.");
  expect($("#rule-test-emirates-id")).toBeNull();
  expect($("#rule-test-application-id")).toBeNull();
  $<HTMLButtonElement>("#rule-test").click();
  expect($("#rule-test-fabs").hidden).toBe(false);
  expect($("#rule-test-fabs .rule-ai-fab").textContent).toContain("Agent working…");
  expect($("#rule-test-fabs .rule-ai-fab").classList.contains("permit-fab-enter")).toBe(true);
  expect($("#rule-test-fabs .permit-fab-spinner")).toBeTruthy();
  await vi.waitFor(() => expect(api.test).toHaveBeenCalledWith({
    title: "Permit modification", appliesWhen: "If isEditable is false, explain that modification is unavailable.",
    service: undefined, issue: "I want to modify my permit. Emirates ID 784-0000-0000000-0.",
  }));
  finish();
  await vi.waitFor(() => expect($("#rule-test-result").textContent).toContain("Modification is unavailable."));
  expect($("#rule-test-fabs").hidden).toBe(true);
  expect(api.add).not.toHaveBeenCalled();
});
