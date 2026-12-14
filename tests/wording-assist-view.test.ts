// @vitest-environment jsdom
// The writing-guidelines check and Suggested wording in the three places agents write customer-facing text:
// the finder's add form, the inline resolution editor, and the rule message field.
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { FindResult, ResolutionApi, ResolutionReference } from "../src/resolution-finder";
import type { Rule, RuleApi } from "../src/rules";
import { mountResolutionFinder } from "../src/workspace-resolution-view";
import { mountRules } from "../src/workspace-rules-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const buttonIn = (root: ParentNode, label: string) =>
  [...root.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent === label || button.getAttribute("aria-label") === label);

const reference: ResolutionReference = {
  id: "RES-0001", issue: "Cannot add Dubai plate [PLATE]", resolution: "Dubai vehicles are not allowed.", service: null,
  sourceCase: null, incident: null, createdAt: "2026-12-07T08:00:00.000Z", updatedAt: null, createdBy: null, updatedBy: null,
  score: 0.7, semantic: 0.7, keyword: 0.5, sharedTerms: ["dubai"], serviceMatch: false,
};
const result = (overrides: Partial<FindResult> = {}): FindResult => ({
  outcome: "NOT_FOUND", mode: "HYBRID", threshold: 0.45, maskedIssue: "Licence renewal", masked: { emiratesIds: 0, plates: 0, phones: 0, emails: 0 },
  redactions: [], sourceCase: null, incident: null, applicationIds: [], service: null, suggestion: null, references: [], ...overrides,
});
const rule: Rule = {
  topic: null, steps: null, id: "RULE-0001", title: "Expired PoD card", appliesWhen: "PoD card expired", message: "Renew the PoD card first.", service: null,
  aiData: [], active: true, createdAt: "2026-12-01T00:00:00.000Z", createdBy: null, updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
};

let api: { [K in keyof ResolutionApi]: ReturnType<typeof vi.fn> };
let ruleApi: { [K in keyof RuleApi]: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace").hidden = false;
  $("#workspace-content").hidden = false;
  api = {
    list: vi.fn(async () => ({ issues: [], services: [] })),
    find: vi.fn(async () => result()),
    add: vi.fn(async () => ({ id: "RES-0002" })),
    deactivate: vi.fn(),
    editResolution: vi.fn(async (id: string, resolution: string) => ({ id, resolution, updatedAt: "2026-12-07T09:00:00.000Z", updatedBy: "Sara K (sara.k)" })),
    explain: vi.fn(),
    suggestWording: vi.fn(async () => ({
      suggestion: "Your licence has been renewed. Check the TAMM app for updates.", model: "qwen2.5:14b", warnings: [],
    })),
  };
  ruleApi = {
    list: vi.fn(async () => ({ rules: [rule] })),
    add: vi.fn(async () => ({ id: "RULE-0002" })),
    edit: vi.fn(async (id: string) => ({ ...rule, id })),
    translate: vi.fn(),
    deactivate: vi.fn(),
    check: vi.fn(),
  };
});

function type(field: HTMLTextAreaElement | HTMLInputElement, value: string) {
  field.value = value;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

async function openAddForm() {
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi);
  $<HTMLTextAreaElement>("#finder-issue").value = "Licence renewal";
  $<HTMLButtonElement>("#finder-submit").click();
  await vi.waitFor(() => expect($("#finder-add").hidden).toBe(false));
  return $<HTMLFormElement>("#finder-add");
}

it("warns while typing in the add form, fixes mechanical breaches, and still saves with warnings", async () => {
  const form = await openAddForm();
  const textarea = $<HTMLTextAreaElement>("#finder-add-resolution");
  type(textarea, "Dear Customer, your license was renewed on 15/04/2025. Kindly check the app.");

  const warnings = () => [...form.querySelectorAll(".wording-assist > .style-warnings li")].map((item) => item.textContent ?? "");
  expect(warnings()).toHaveLength(4);
  expect(form.querySelector(".wording-assist .hint")?.textContent).toContain("4 points to check");

  buttonIn(form, 'Fix: "license" → "licence": write in British English.')!.click();
  expect(textarea.value).toBe("Dear Customer, your licence was renewed on 15/04/2025. Kindly check the app.");
  buttonIn(form, "Fix: Write dates as day month year, for example 15 April 2025.")!.click();
  buttonIn(form, "Fix: Leave out greetings and thanks for contacting us; the automated email already has them.")!.click();
  expect(textarea.value).toBe("Your licence was renewed on 15 April 2025. Kindly check the app.");
  // "Kindly" has no single right replacement, so it stays a warning without a Fix button.
  expect(warnings()).toEqual(['"Kindly" is formal. Use simple, direct wording.']);

  $<HTMLButtonElement>("#finder-add-save").click();
  await vi.waitFor(() => expect(api.add).toHaveBeenCalledWith(expect.objectContaining({ resolution: textarea.value })));
});

it("shows Suggested wording beside the draft, and uses it only when asked, without saving", async () => {
  const form = await openAddForm();
  const textarea = $<HTMLTextAreaElement>("#finder-add-resolution");
  type(textarea, "The customer was informed licence renewed.");
  buttonIn(form, "Suggest wording")!.click();

  await vi.waitFor(() => expect(form.querySelector(".wording-suggestion")).not.toBeNull());
  expect(api.suggestWording).toHaveBeenCalledWith("The customer was informed licence renewed.");
  const box = form.querySelector<HTMLElement>(".wording-suggestion")!;
  expect(box.textContent).toContain("Suggested wording");
  expect(box.textContent).toContain("qwen2.5:14b · check before using");
  expect(textarea.value).toBe("The customer was informed licence renewed.");

  buttonIn(box, "Use this")!.click();
  expect(textarea.value).toBe("Your licence has been renewed. Check the TAMM app for updates.");
  expect(form.querySelector(".wording-suggestion")).toBeNull();
  expect(form.querySelectorAll(".wording-assist > .style-warnings li")).toHaveLength(0);
  expect(api.add).not.toHaveBeenCalled();
});

it("lists the warnings left in a suggestion, dismisses it, and shows a failure's fixed message", async () => {
  const form = await openAddForm();
  type($<HTMLTextAreaElement>("#finder-add-resolution"), "Renewed.");
  api.suggestWording.mockResolvedValueOnce({ suggestion: "Kindly check the app.", model: "qwen2.5:14b", warnings: [
    { rule: "formalPhrase", message: '"Kindly" is formal. Use simple, direct wording.', start: 0, end: 6, found: "Kindly" },
  ] });
  buttonIn(form, "Suggest wording")!.click();
  await vi.waitFor(() => expect(form.querySelector(".wording-suggestion")?.textContent).toContain("Still to check in this suggestion"));
  buttonIn(form.querySelector(".wording-suggestion")!, "Dismiss")!.click();
  expect(form.querySelector(".wording-suggestion")).toBeNull();
  expect($<HTMLTextAreaElement>("#finder-add-resolution").value).toBe("Renewed.");

  api.suggestWording.mockRejectedValueOnce(new Error("The local AI rewrite is unavailable. The writing-guideline checks and Fix buttons still work."));
  buttonIn(form, "Suggest wording")!.click();
  await vi.waitFor(() => expect(form.querySelector(".wording-suggestion")?.textContent).toContain("Fix buttons still work"));
});

it("checks the inline resolution editor too", async () => {
  api.find.mockResolvedValue(result({ outcome: "SUGGESTED", suggestion: reference, references: [reference] }));
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi);
  $<HTMLTextAreaElement>("#finder-issue").value = "Cannot add Dubai plate";
  $<HTMLButtonElement>("#finder-submit").click();
  await vi.waitFor(() => expect(buttonIn($("#finder-result"), "Edit this resolution")).toBeTruthy());
  buttonIn($("#finder-result"), "Edit this resolution")!.click();

  const editor = $<HTMLFormElement>(".resolution-editor");
  const textarea = editor.querySelector("textarea")!;
  type(textarea, "Visit the service center at 14:30.");
  expect(editor.querySelectorAll(".style-warnings li")).toHaveLength(2);
  buttonIn(editor, "Fix: Write times on the 12-hour clock with AM or PM, for example 10:30 AM, Midnight or Noon.")!.click();
  expect(textarea.value).toBe("Visit the service center at 2:30 PM.");
  // Fix buttons don't submit the editor.
  expect(api.editResolution).not.toHaveBeenCalled();

  buttonIn(editor, "Suggest wording")!.click();
  await vi.waitFor(() => expect(editor.querySelector(".wording-suggestion")).not.toBeNull());
  buttonIn(editor, "Use this")!.click();
  editor.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await vi.waitFor(() => expect(api.editResolution).toHaveBeenCalledWith("RES-0001", "Your licence has been renewed. Check the TAMM app for updates."));
});

it("checks the rule message, refreshes when a rule is loaded for editing, and offers Suggested wording", async () => {
  mountRules($("#workspace"), ruleApi as unknown as RuleApi, api as unknown as ResolutionApi);
  const form = $<HTMLFormElement>("#rule-form");
  const message = $<HTMLTextAreaElement>("#rule-message");
  type(message, "PLEASE RENEW YOUR CARD");
  expect(form.querySelector(".style-warnings")?.textContent).toContain("Use sentence case");

  await vi.waitFor(() => expect($('[aria-label="Edit RULE-0001"]')).toBeTruthy());
  $<HTMLButtonElement>('[aria-label="Edit RULE-0001"]').click();
  expect(form.querySelectorAll(".style-warnings li")).toHaveLength(0);

  type(message, "Kindly renew the card.");
  buttonIn(form, "Suggest wording")!.click();
  await vi.waitFor(() => expect(form.querySelector(".wording-suggestion")).not.toBeNull());
  expect(api.suggestWording).toHaveBeenCalledWith("Kindly renew the card.");
});

it("checks the rule message without a Suggest wording button when no wording API is given", () => {
  mountRules($("#workspace"), ruleApi as unknown as RuleApi);
  type($<HTMLTextAreaElement>("#rule-message"), "Visit the center.");
  expect($("#rule-form").querySelector(".style-warnings")?.textContent).toContain("British English");
  expect(buttonIn($("#rule-form"), "Suggest wording")).toBeUndefined();
});
