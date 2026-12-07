// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { Rule, RuleApi } from "../src/rules";
import { mountRules } from "../src/workspace-rules-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const stored: Rule = {
  id: "RULE-0001", title: "Expired PoD card", appliesWhen: null, message: "Renew the PoD card first.", service: null,
  condition: { source: "pod", field: "expiryDate", operator: "dateBeforeToday" }, aiData: [], active: true,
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
  };
});

const type = (selector: string, value: string) => {
  const field = $<HTMLInputElement>(selector);
  field.value = value;
  field.dispatchEvent(new Event("change"));
};

it("lists rules with their condition and attribution", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-count").textContent).toBe("1 active"));
  expect($("#rules-library").textContent).toContain("PoD card · expiryDate is a date before today");
  expect($("#rules-library").textContent).toContain("by Administrator (Admin)");
});

it("adds a rule with a condition, enabling the value only for operators that compare", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  expect($<HTMLInputElement>("#rule-condition-field").disabled).toBe(true);
  type("#rule-title", "Dubai plates");
  type("#rule-applies-when", "Customer cannot add a Dubai plate");
  type("#rule-condition-source", "permit");
  expect($<HTMLInputElement>("#rule-condition-field").disabled).toBe(false);
  expect([...$("#rule-condition-fields").querySelectorAll("option")].map((option) => option.value)).toContain("vehicleDetails.plateSource");
  type("#rule-condition-field", "vehicleDetails.plateSource");
  type("#rule-condition-operator", "isEmpty");
  expect($<HTMLInputElement>("#rule-condition-value").disabled).toBe(true);
  type("#rule-condition-operator", "equals");
  expect($<HTMLInputElement>("#rule-condition-value").disabled).toBe(false);
  type("#rule-condition-value", "2");
  type("#rule-message", "Only Abu Dhabi vehicles can be added.");
  $<HTMLButtonElement>("#rule-save").click();

  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toContain("Saved as RULE-0002"));
  expect(api.add).toHaveBeenCalledWith({
    title: "Dubai plates", appliesWhen: "Customer cannot add a Dubai plate", message: "Only Abu Dhabi vehicles can be added.",
    service: undefined, condition: { source: "permit", field: "vehicleDetails.plateSource", operator: "equals", value: "2" }, aiData: [],
  });
  expect($<HTMLInputElement>("#rule-title").value).toBe("");
});

it("asks for a description or a condition before saving", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Something");
  type("#rule-message", "Do this.");
  $<HTMLButtonElement>("#rule-save").click();
  expect($("#rule-form-feedback").textContent).toContain("Describe when the rule applies");
  expect(api.add).not.toHaveBeenCalled();
});

it("edits a rule in the form and deactivates one after confirmation", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0001"));
  $<HTMLButtonElement>('[aria-label="Edit RULE-0001"]').click();
  expect($("#rule-form-title").textContent).toBe("Edit RULE-0001");
  expect($<HTMLSelectElement>("#rule-condition-source").value).toBe("pod");
  expect($<HTMLSelectElement>("#rule-condition-operator").value).toBe("dateBeforeToday");
  type("#rule-message", "Renew it first.");
  $<HTMLButtonElement>("#rule-save").click();
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ message: "Renew it first.",
    condition: { source: "pod", field: "expiryDate", operator: "dateBeforeToday" } }));
  expect($("#rule-form-title").textContent).toBe("Add a rule");

  await vi.waitFor(() => expect($('[aria-label="Deactivate RULE-0001"]')).toBeTruthy());
  const deactivate = $<HTMLButtonElement>('[aria-label="Deactivate RULE-0001"]');
  deactivate.click();
  expect(api.deactivate).not.toHaveBeenCalled();
  deactivate.click();
  await vi.waitFor(() => expect(api.deactivate).toHaveBeenCalledWith("RULE-0001"));
});

it("saves which customer data the AI check may read, and allows an AI-only rule", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Expired PoD card");
  type("#rule-message", "Renew the PoD card first.");
  $<HTMLInputElement>("#rule-ai-pod").checked = true;
  $<HTMLButtonElement>("#rule-save").click();
  await vi.waitFor(() => expect(api.add).toHaveBeenCalled());
  expect(api.add.mock.calls[0][0]).toMatchObject({ title: "Expired PoD card", appliesWhen: undefined, condition: null, aiData: ["pod"] });
});
