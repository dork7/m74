// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { Rule, RuleApi } from "../src/rules";
import { mountRules } from "../src/workspace-rules-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const stored: Rule = {
  topic: null, steps: null, id: "RULE-0001", title: "Expired PoD card", appliesWhen: null, message: "Renew the PoD card first.", service: null,
  aiData: ["pod"], active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: "Administrator (Admin)", updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
};
let api: { [K in keyof RuleApi]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  api = {
    list: vi.fn(async () => ({ rules: [stored] })),
    add: vi.fn(async () => ({ id: "RULE-0002" })),
    edit: vi.fn(async (id: string) => ({ ...stored, id })),
    translate: vi.fn(),
    deactivate: vi.fn(async () => undefined),
    check: vi.fn(),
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

it("adds a rule described in plain words", async () => {
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Dubai plates");
  type("#rule-applies-when", "Customer cannot add a Dubai plate");
  type("#rule-message", "Only Abu Dhabi vehicles can be added.");
  $<HTMLButtonElement>("#rule-save").click();

  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toContain("Saved as RULE-0002"));
  expect(api.add).toHaveBeenCalledWith({
    title: "Dubai plates", appliesWhen: "Customer cannot add a Dubai plate", message: "Only Abu Dhabi vehicles can be added.",
    service: undefined, aiData: [],
  });
  expect($<HTMLInputElement>("#rule-title").value).toBe("");
});

it("asks for a description or an AI check before saving", async () => {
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
  expect($<HTMLInputElement>("#rule-ai-pod").checked).toBe(true);
  expect($<HTMLInputElement>("#rule-ai-permit").checked).toBe(false);
  type("#rule-message", "Renew it first.");
  $<HTMLButtonElement>("#rule-save").click();
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ message: "Renew it first.", aiData: ["pod"] }));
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
  expect(api.add.mock.calls[0][0]).toMatchObject({ title: "Expired PoD card", appliesWhen: undefined, aiData: ["pod"] });
});
