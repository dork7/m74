// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { FindResult, ResolutionApi, ResolutionReference } from "../src/resolution-finder";
import { mountResolutionFinder, mountWorkspaceTabs } from "../src/workspace-resolution-view";
import type { IssueLookupResponse, Permit, PermitApi, Settled } from "../src/permits";
import type { Rule, RuleApi, RuleCheck, RuleMatches } from "../src/rules";

const reference = (overrides: Partial<ResolutionReference> = {}): ResolutionReference => ({
  id: "RES-0001",
  issue: "Incident created from Case: CD0878112 - unable to add Dubai plate. plate : [PLATE]",
  resolution: "Dubai vehicles are not allowed by the business rules.",
  service: "POD Parking Permit",
  sourceCase: "CD0878112",
  incident: null,
  createdAt: "2026-12-07T08:00:00.000Z",
  updatedAt: null,
  createdBy: "Administrator (Admin)",
  updatedBy: null,
  score: 0.7,
  semantic: 0.76,
  keyword: 0.56,
  sharedTerms: ["dubai", "plate"],
  serviceMatch: true,
  ...overrides,
});

const result = (overrides: Partial<FindResult>): FindResult => ({
  outcome: "NOT_FOUND",
  mode: "HYBRID",
  threshold: 0.45,
  maskedIssue: "Cannot add plate [PLATE]",
  masked: { emiratesIds: 0, plates: 1, phones: 0, emails: 0 },
  redactions: [{ kind: "plates", value: "S-90569-DUBAI", token: "[PLATE]", count: 1 }],
  sourceCase: "CD0999999",
  incident: null,
  applicationIds: [],
  service: "POD Parking Permit",
  suggestion: null,
  references: [],
  ...overrides,
});

let api: { [K in keyof ResolutionApi]: ReturnType<typeof vi.fn> };
const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  api = {
    list: vi.fn(async () => ({ issues: [], services: ["POD Parking Permit"] })),
    find: vi.fn(),
    add: vi.fn(async () => ({ id: "RES-0002" })),
    deactivate: vi.fn(async () => undefined),
    editResolution: vi.fn(async (id: string, resolution: string) => ({ id, resolution, updatedAt: "2026-12-07T09:00:00.000Z", updatedBy: "Sara K (sara.k)" })),
    explain: vi.fn(async () => ({ summary: "Matches [RES-0001].", model: "qwen2.5:14b" })),
    suggestWording: vi.fn(),
  };
  const workspace = $("#workspace");
  workspace.hidden = false;
  $("#workspace-content").hidden = false;
  mountWorkspaceTabs(workspace);
  mountResolutionFinder(workspace, api as unknown as ResolutionApi);
});

async function search(text: string) {
  $<HTMLTextAreaElement>("#finder-issue").value = text;
  $<HTMLButtonElement>("#finder-submit").click();
  await vi.waitFor(() => expect($("#finder-feedback").textContent).toBe(""));
}

it("opens on the resolution finder tab and skips the hidden Users tab with the keyboard", () => {
  expect($("#panel-finder").hidden).toBe(false);
  expect($("#panel-users").hidden).toBe(true);
  $("#tab-finder").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect($("#panel-rules").hidden).toBe(false);
  expect($("#tab-rules").getAttribute("aria-selected")).toBe("true");
  // Users is hidden for agents, so the next tab wraps round to the finder.
  $("#tab-rules").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  expect($("#panel-users").hidden).toBe(true);
  expect($("#tab-finder").getAttribute("aria-selected")).toBe("true");

  $("#tab-users").hidden = false;
  $("#tab-finder").dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowLeft" }));
  expect($("#panel-users").hidden).toBe(false);
  expect($("#tab-users").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe($("#tab-users"));
});

it("shows the stored resolution word for word with references and reasoning", async () => {
  const best = reference();
  api.find.mockResolvedValue(result({ outcome: "SUGGESTED", suggestion: best, references: [best, reference({ id: "RES-0003", score: 0.2 })] }));
  await search("Cannot add Dubai plate S-90569-DUBAI");

  expect(api.find).toHaveBeenCalledWith("Cannot add Dubai plate S-90569-DUBAI", undefined);
  const area = $("#finder-result");
  expect(area.querySelector(".finder-resolution")?.textContent).toBe(best.resolution);
  expect(area.textContent).toContain("Match score 0.70 is at or above the confidence threshold of 0.45");
  expect(area.textContent).toContain("Key terms shared with the pasted issue: dubai, plate");
  expect(area.textContent).toContain("Same service: POD Parking Permit");
  expect(area.textContent).toContain("The next candidate, RES-0003, scored 0.20, below the threshold");
  expect(area.textContent).toContain("Source case CD0878112");
  expect(area.textContent).toContain("Masked before search and saving: 1 plate.");
  expect($("#finder-add").hidden).toBe(true);

  [...area.querySelectorAll("button")].find((button) => button.textContent === "Explain with local AI")!.click();
  await vi.waitFor(() => expect(area.querySelector(".ai-summary")?.textContent).toContain("AI-written summary"));
  expect(api.explain).toHaveBeenCalledWith("Cannot add Dubai plate S-90569-DUBAI", ["RES-0001"]);
});

it("hides the search mode badge when nothing is saved yet", async () => {
  api.find.mockResolvedValue(result({ mode: "KEYWORD_ONLY" }));
  await search("First issue ever");
  expect($("#finder-mode").hidden).toBe(true);
  expect($("#finder-result").textContent).toContain("No resolved issues are saved yet");
});

it("edits the retrieved resolution in place and shows the new text", async () => {
  const best = reference();
  api.find.mockResolvedValue(result({ outcome: "SUGGESTED", suggestion: best, references: [best] }));
  await search("Cannot add Dubai plate");

  const area = $("#finder-result");
  [...area.querySelectorAll("button")].find((button) => button.textContent === "Edit this resolution")!.click();
  const editor = area.querySelector<HTMLFormElement>(".resolution-editor")!;
  const text = editor.querySelector("textarea")!;
  expect(text.value).toBe(best.resolution);
  expect(area.querySelector<HTMLElement>(".finder-resolution")!.hidden).toBe(true);

  text.value = "Dubai vehicles are not allowed. Advise the customer to register the vehicle in Abu Dhabi.";
  editor.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await vi.waitFor(() => expect($("#finder-feedback").textContent).toContain("RES-0001 updated"));
  expect(api.editResolution).toHaveBeenCalledWith("RES-0001", text.value);
  expect(area.querySelector(".resolution-editor")).toBeNull();
  expect(area.querySelector(".finder-resolution")?.textContent).toBe(text.value);
  expect(area.querySelector(".attribution")?.textContent).toMatch(/^Saved by Administrator \(Admin\) · Edited .+ by Sara K \(sara\.k\)$/);
  expect(api.list).toHaveBeenCalledTimes(2);
});

it("edits a saved resolution from the resolved issues list", async () => {
  api.list.mockResolvedValue({ issues: [{ ...reference(), createdBy: null, active: true, deactivatedBy: null, deactivatedAt: null }], services: [] });
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi);
  const editButton = await vi.waitFor(() => {
    const button = document.querySelector<HTMLButtonElement>("[aria-label='Edit the resolution for RES-0001']");
    if (!button) throw new Error("Library not rendered yet");
    return button;
  });
  expect($("#resolution-library").textContent).toContain("before sign-in");
  editButton.click();
  const editor = $("#resolution-library .resolution-editor");
  editor.querySelector("textarea")!.value = "Updated text";
  editor.querySelector<HTMLButtonElement>("button[type=submit]")!.click();
  await vi.waitFor(() => expect($("#library-feedback").textContent).toBe("RES-0001 updated."));
  expect(api.editResolution).toHaveBeenCalledWith("RES-0001", "Updated text");
});

it("opens the add form when no confident resolution exists and saves it with the searched issue", async () => {
  api.find.mockResolvedValue(result({ references: [reference({ score: 0.2 })], incident: "INC33234" }));
  await search("Payment failed while renewing");

  expect($("#finder-result").textContent).toContain("No confident resolution found");
  expect($("#finder-result").textContent).toContain("Near misses");
  expect($("#finder-add").hidden).toBe(false);
  expect($<HTMLInputElement>("#finder-add-case").value).toBe("CD0999999");
  expect($<HTMLInputElement>("#finder-add-incident").value).toBe("INC33234");
  expect($("#finder-result").textContent).toContain("Kept as written: case number CD0999999 and incident number INC33234");

  $<HTMLTextAreaElement>("#finder-issue").value = "edited after searching";
  $<HTMLTextAreaElement>("#finder-add-resolution").value = "Retry with a different card.";
  $<HTMLButtonElement>("#finder-add-save").click();
  await vi.waitFor(() => expect($("#finder-feedback").textContent).toContain("Saved as RES-0002"));
  expect(api.add).toHaveBeenCalledWith({
    issue: "Payment failed while renewing",
    resolution: "Retry with a different card.",
    service: "POD Parking Permit",
    sourceCase: "CD0999999",
    incident: "INC33234",
  });
  expect($("#finder-add").hidden).toBe(true);
});

it("shows both resolutions when they conflict and warns in keyword-only mode", async () => {
  api.find.mockResolvedValue(result({
    outcome: "CONFLICTING",
    mode: "KEYWORD_ONLY",
    threshold: 0.5,
    references: [reference({ semantic: null }), reference({ id: "RES-0004", resolution: "Fixed in the latest release.", semantic: null, score: 0.6 })],
  }));
  await search("Dubai plate rejected");

  const area = $("#finder-result");
  expect(area.textContent).toContain("Conflicting resolutions");
  expect([...area.querySelectorAll(".finder-resolution")].map((node) => node.textContent)).toEqual([
    "RES-0001: Dubai vehicles are not allowed by the business rules.",
    "RES-0004: Fixed in the latest release.",
  ]);
  expect(area.textContent).toContain("compared key terms only");
  expect($("#finder-mode").textContent).toBe("Key terms only");
});

it("checks every searched issue for IDs, showing the permit section at once only when the pattern match found one", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  const permitApi = { lookupIssue: vi.fn(async (_issue: string) => ({ found: 1, lookups: [] as never[], applicationsFound: 0, applications: [] as never[] })) };
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi, permitApi);
  // A lookup still in progress, so the section's visibility before the response can be checked.
  const pending = () => permitApi.lookupIssue.mockReturnValueOnce(new Promise(() => {}));

  pending();
  api.find.mockResolvedValue(result({ masked: { emiratesIds: 1, plates: 0, phones: 0, emails: 0 } }));
  await search("Cannot add plate, EID 784-0000-0000000-0");
  await vi.waitFor(() => expect(permitApi.lookupIssue).toHaveBeenCalledWith("Cannot add plate, EID 784-0000-0000000-0"));
  expect($("#permit-section").hidden).toBe(false);

  permitApi.lookupIssue.mockResolvedValue({ found: 0, lookups: [], applicationsFound: 0, applications: [] });
  api.find.mockResolvedValue(result({ masked: { emiratesIds: 0, plates: 0, phones: 0, emails: 0 } }));
  await search("No ID here");
  await vi.waitFor(() => expect(permitApi.lookupIssue).toHaveBeenCalledTimes(2));
  // No ID from the pattern match: hidden while the AI checks, and still hidden when nothing is found.
  expect($("#permit-section").hidden).toBe(true);
  await Promise.resolve();
  expect($("#permit-section").hidden).toBe(true);

  pending();
  api.find.mockResolvedValue(result({ masked: { emiratesIds: 0, plates: 0, phones: 0, emails: 0 }, applicationIds: ["PSMCD-000000001"] }));
  await search("Permit PSMCD-000000001 is stuck");
  await vi.waitFor(() => expect(permitApi.lookupIssue).toHaveBeenCalledWith("Permit PSMCD-000000001 is stuck"));
  expect($("#permit-section").hidden).toBe(false);
});

it("shows a Redacted information section listing each masked value, its token, and what it was used for", async () => {
  api.find.mockResolvedValue(result({
    masked: { emiratesIds: 2, plates: 1, phones: 0, emails: 1 },
    redactions: [
      { kind: "emiratesIds", value: "784-0000-0000000-0", token: "[EMIRATES_ID]", count: 2 },
      { kind: "plates", value: "S-90569-DUBAI", token: "[PLATE]", count: 1 },
      { kind: "emails", value: "sample.person@example.ae", token: "[EMAIL]", count: 1 },
    ],
    maskedIssue: "Case CD0999999 [EMIRATES_ID] [EMIRATES_ID] plate [PLATE] [EMAIL]",
  }));
  await search("Case CD0999999 784-0000-0000000-0 784-0000-0000000-0 plate S-90569-DUBAI sample.person@example.ae");

  const section = $("#finder-result .redactions");
  expect(section.querySelector("h4")?.textContent).toBe("Redacted information");
  const rows = [...section.querySelectorAll("tbody tr")].map((row) => [...row.querySelectorAll("td")].map((cell) => cell.textContent));
  expect(rows).toEqual([
    ["Emirates ID", "784-0000-0000000-0 ×2", "[EMIRATES_ID]", "Permit and PoD lookup"],
    ["Vehicle plate", "S-90569-DUBAI", "[PLATE]", "Nothing (hidden only)"],
    ["Email address", "sample.person@example.ae", "[EMAIL]", "Nothing (hidden only)"],
  ]);
  expect(section.textContent).toContain("Masked before search and saving: 2 Emirates ID numbers, 1 plate, 1 email address.");
  expect(section.textContent).toContain("aren't saved and aren't sent to any model");
  expect(section.textContent).toContain("Kept as written: case number CD0999999");
  expect(section.querySelector(".masked-issue")?.textContent).toBe("Case CD0999999 [EMIRATES_ID] [EMIRATES_ID] plate [PLATE] [EMAIL]");
});

it("says nothing was redacted when the issue had no identifiers", async () => {
  api.find.mockResolvedValue(result({ masked: { emiratesIds: 0, plates: 0, phones: 0, emails: 0 }, redactions: [], sourceCase: null }));
  await search("Payment failed");
  const section = $("#finder-result .redactions");
  expect(section.textContent).toContain("nothing was redacted");
  expect(section.querySelector("table")).toBeNull();
  expect(section.textContent).not.toContain("Kept as written");
});

it("sets the finder's field limits from the shared input limits", async () => {
  const { inputLimits } = await import("../src/limits");
  expect($<HTMLTextAreaElement>("#finder-issue").maxLength).toBe(inputLimits.issue);
  expect($<HTMLTextAreaElement>("#finder-add-resolution").maxLength).toBe(inputLimits.resolution);
  expect($<HTMLInputElement>("#finder-add-case").maxLength).toBe(inputLimits.caseNumber);
});

const ruleFixture = (overrides: Partial<Rule>): Rule => ({
  topic: null, steps: null, id: "RULE-0001", title: "Dubai plates can't be added", appliesWhen: "Customer cannot add a Dubai plate", message: "Only Abu Dhabi vehicles can be added.",
  service: null, aiData: [], active: true, createdAt: "2026-12-01T00:00:00.000Z", createdBy: "Administrator (Admin)",
  updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null, ...overrides,
});

const renewPodRule = ruleFixture({
  id: "RULE-0010", title: "Renew a PoD card", topic: "pod-renew",
  steps: [
    { summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "No card.", replySource: "quoted" },
    { summary: "Valid card", when: [{ kind: "oneOf", field: "pod.disabilityTypeId", values: [1, 2] }],
      reply: "Still valid until {pod.expiryDate}.", replySource: "quoted" },
  ],
});
const sampleId = "784000000000000";
const renewalIssue = "I want to renew my PoD card 784-0000-0000000-0";
const emptyLookup: IssueLookupResponse = { found: 0, lookups: [], applicationsFound: 0, applications: [] };
const validPod: Settled = { data: { result: { DisabilityTypeId: 1, expiryDate: "2099-01-01" } } };

function mockPermitLookup(pod: Settled, permits: Permit[] = []): IssueLookupResponse {
  return { ...emptyLookup, found: 1, lookups: [{ emiratesId: sampleId, result: {
    emiratesId: sampleId, landing: {}, permits, pod: { [sampleId]: pod },
  } }] };
}

function mountCheckedRules(response: IssueLookupResponse | Promise<IssueLookupResponse>, checked = [renewPodRule]) {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace").hidden = false;
  $("#workspace-content").hidden = false;
  const lookupIssue = vi.fn(async () => response);
  const check = vi.fn();
  const ruleApi: RuleApi = { list: vi.fn(), add: vi.fn(), edit: vi.fn(), deactivate: vi.fn(), translate: vi.fn(), check };
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi, { lookupIssue }, ruleApi);
  api.find.mockResolvedValue(result({ rules: { threshold: 0.5, textMatches: [], aiOnly: [], checked } }));
  return { lookupIssue, check };
}

const checkButton = (label: string) => [...$("#finder-rule-checks").querySelectorAll("button")]
  .find((button) => button.textContent === label)!;

function expectCopied(label: string, text: string) {
  const writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  try {
    checkButton(label).click();
    expect(writeText).toHaveBeenCalledWith(text);
  } finally {
    Reflect.deleteProperty(navigator, "clipboard");
  }
}

it("checks confirmed rules for the detected topic and can add or copy the reply", async () => {
  const { check } = mountCheckedRules(mockPermitLookup(validPod));
  await search(renewalIssue);
  expect($<HTMLSelectElement>("#finder-rule-checks select").value).toBe("pod-renew");
  expect($("#finder-rule-checks blockquote").textContent).toBe("Still valid until 1 January 2099.");
  expect($("#finder-rule-checks").textContent).toContain("Step 2");
  expect(check).not.toHaveBeenCalled();
  expect(document.querySelector("#finder-rules")).toBeNull();
  checkButton("Add to resolution").click();
  expect($<HTMLTextAreaElement>("#finder-add-resolution").value).toBe("Still valid until 1 January 2099.");

  expectCopied("Copy message", "Still valid until 1 January 2099.");
});

it("never runs a saved rule with a date condition, and says date rules aren't checked for now", async () => {
  const dated = ruleFixture({
    id: "RULE-0013", title: "Expired PoD card", topic: "pod-renew",
    steps: [
      { summary: "Card found", when: [{ kind: "found", source: "pod", value: true }], reply: "Renew your card.", replySource: "quoted" },
      { summary: "Expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Your card expired.", replySource: "quoted" },
    ],
  });
  mountCheckedRules(mockPermitLookup({ data: { result: { expiryDate: "2020-01-01" } } }), [dated]);
  await search(renewalIssue);
  await vi.waitFor(() => expect($("#finder-rule-checks .rule-problem").textContent).toContain(
    "Rules with a date or time condition aren't checked for now."));
  const section = $("#finder-rule-checks");
  expect(section.querySelector(".rule-problem")?.textContent).toContain('can\'t check step 2 ("Expired")');
  expect(section.querySelector("blockquote")).toBeNull();
});

it("shows the fixed problem when the PoD lookup failed", async () => {
  mountCheckedRules(mockPermitLookup({ error: "timeout" }));
  await search(renewalIssue);
  expect($("#finder-rule-checks .rule-problem").textContent).toContain("PoD card lookup failed: the permit service didn't respond in time");
  expect($("#finder-rule-checks .rule-problem").textContent).toContain("can't check step 1");
});

it("shows a PoD lookup problem when the whole permit lookup failed", async () => {
  const { lookupIssue } = mountCheckedRules(emptyLookup);
  lookupIssue.mockRejectedValueOnce(Object.assign(new Error("The permit lookup timed out."), { code: "timeout" }));
  await search(renewalIssue);
  expect($("#finder-rule-checks .rule-problem").textContent).toContain("PoD card lookup failed: the permit service didn't respond in time");
  expect($("#finder-rule-checks").querySelector("blockquote")).toBeNull();
});

it("re-checks in place when the request type changes and keeps the draft text", async () => {
  const anyRule = { ...renewPodRule, id: "RULE-0011", title: "Any issue", topic: "any" } satisfies Rule;
  const { lookupIssue } = mountCheckedRules(mockPermitLookup(validPod), [renewPodRule, anyRule]);
  await search("Help with my request 784-0000-0000000-0");
  const select = $<HTMLSelectElement>("#finder-rule-checks select");
  expect(select.value).toBe("");
  expect($("#finder-rule-checks").textContent).toContain("Choose the request type");
  expect($("#finder-rule-checks").textContent).toContain("Any issue");
  expect($("#finder-rule-checks").textContent).not.toContain("Renew a PoD card");
  const draft = $<HTMLTextAreaElement>("#finder-add-resolution");
  draft.value = "My draft.";

  select.focus();
  select.value = "pod-renew";
  select.dispatchEvent(new Event("change"));
  expect($("#finder-rule-checks").textContent).toContain("Renew a PoD card");
  expect($("#finder-rule-checks").textContent).toContain("Any issue");
  expect(document.activeElement).toBe($("#finder-rule-checks select"));
  expect(draft.value).toBe("My draft.");
  expect(api.find).toHaveBeenCalledTimes(1);
  expect(lookupIssue).toHaveBeenCalledTimes(1);
});

it("shows one missing-ID hint after lookup, even with several rules", async () => {
  let finish!: (value: IssueLookupResponse) => void;
  mountCheckedRules(new Promise((resolve) => { finish = resolve; }), [renewPodRule, { ...renewPodRule, id: "RULE-0011" }]);
  await search("I want to renew my PoD card");
  expect($("#finder-rule-checks").textContent).toContain("Rule checks run once the permit lookup finishes…");
  finish(emptyLookup);
  await vi.waitFor(() => expect($("#finder-rule-checks .hint").textContent).toContain("Add the customer's Emirates ID or application ID"));
  expect($("#finder-rule-checks").querySelectorAll(".hint")).toHaveLength(1);
  expect($("#finder-rule-checks").querySelector(".rule-problem")).toBeNull();
});

it("shows only one missing-ID hint when an any-topic rule could reply without data", async () => {
  const unconditional = ruleFixture({
    id: "RULE-0012", title: "Any issue", topic: "any",
    steps: [{ summary: "Always", when: [], reply: "We can help.", replySource: "quoted" }],
  });
  mountCheckedRules(emptyLookup, [renewPodRule, { ...renewPodRule, id: "RULE-0011" }, unconditional]);
  await search("I want to renew my PoD card");
  await vi.waitFor(() => expect($("#finder-rule-checks .hint").textContent).toContain("Add the customer's Emirates ID or application ID"));
  const section = $("#finder-rule-checks");
  expect(section.querySelectorAll(".hint")).toHaveLength(1);
  expect(section.querySelector(".rule-problem")).toBeNull();
  expect(section.querySelector(".rule-match")).toBeNull();
  expect(section.querySelector(".rule-not-applying")).toBeNull();
});

it("shows one result per application, orders non-matches last, and copies all replies", async () => {
  const permit = (id: string, renewable: boolean): Permit => ({
    zhoApplicationId: id, beneficiaryEmiratesId: sampleId, summary: { zhoApplicationId: id }, details: { data: { isRenewable: renewable } },
  });
  const renewable = ruleFixture({
    title: "Renew parking permit", topic: "permit-renew",
    steps: [{ summary: "Renewable", when: [{ kind: "equals", field: "permit.isRenewable", value: true }],
      reply: "Please renew permit {permit.zhoApplicationId}.", replySource: "quoted" }],
  });
  const first = mockPermitLookup(validPod, [permit("A-3", false), permit("A-1", true), permit("A-2", true)]);
  const duplicate = mockPermitLookup(validPod, [permit("a-1", true)]);
  mountCheckedRules({ ...first, found: 2, lookups: [...first.lookups, ...duplicate.lookups] }, [renewable]);
  await search("I want to renew my parking permit");
  const section = $("#finder-rule-checks");
  const replies = [...section.querySelectorAll("blockquote")].map((quote) => quote.textContent);
  expect(replies).toEqual(["Please renew permit A-1.", "Please renew permit A-2."]);
  expect(section.lastElementChild?.querySelector("summary")?.textContent).toContain("Application A-3 — doesn't apply");
  expect(section.querySelector("details")?.open).toBe(false);

  expectCopied("Copy responses", replies.join("\n\n"));
});

it("shows matching rules with why they apply, and adds a rule's message to the resolution draft", async () => {
  const rules: RuleMatches = {
    threshold: 0.45,
    textMatches: [{ rule: ruleFixture({}), score: 0.66, semantic: 0.74, keyword: 0.5, sharedTerms: ["dubai", "plate"], serviceMatch: false }],
    checked: [], aiOnly: [],
  };
  api.find.mockResolvedValue(result({ rules }));
  await search("Cannot add Dubai plate");

  const section = $("#finder-rules");
  expect(section.querySelector("h4")!.textContent).toBe("Matching rules (AI check) (1)");
  expect(section.textContent).toContain("RULE-0001");
  expect(section.textContent).toContain('The issue matches "Customer cannot add a Dubai plate" (score 66% against a threshold of 45%; meaning similarity 0.74; shared terms: dubai, plate).');
  expect(section.querySelector("blockquote")!.textContent).toBe("Only Abu Dhabi vehicles can be added.");

  // NOT_FOUND opens the add form; the message is appended to what's already typed.
  $<HTMLTextAreaElement>("#finder-add-resolution").value = "Checked the account.";
  [...section.querySelectorAll("button")].find((button) => button.textContent === "Add to resolution")!.click();
  expect($<HTMLTextAreaElement>("#finder-add-resolution").value).toBe("Checked the account.\n\nOnly Abu Dhabi vehicles can be added.");
  expect($("#finder-feedback").textContent).toContain("RULE-0001");
});

it("waits for the permit lookup before running AI checks", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  let finish: (value: unknown) => void = () => undefined;
  const permitApi = { lookupIssue: vi.fn(() => new Promise((resolve) => (finish = resolve))) };
  const ruleApi = { list: vi.fn(), add: vi.fn(), edit: vi.fn(), deactivate: vi.fn(),
    check: vi.fn(async (_issue: string, ruleId: string) => ({ ruleId, applies: "yes", reason: "isRequestOpen is true.", response: "Still being processed.", model: "qwen2.5:14b" })) };
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi, permitApi as unknown as PermitApi, ruleApi as unknown as RuleApi);
  const openRequest = ruleFixture({ id: "RULE-0002", title: "Open request", appliesWhen: null, message: "Still being processed.", aiData: ["permit"] });
  api.find.mockResolvedValue(result({ applicationIds: ["PSMCD-000000001"], rules: { threshold: 0.45, textMatches: [], checked: [], aiOnly: [openRequest] } }));
  await search("Permit PSMCD-000000001 is stuck");

  expect($("#finder-rules").textContent).toContain("Rules with an AI check run once the permit lookup finishes");
  expect(ruleApi.check).not.toHaveBeenCalled();
  finish({ found: 0, lookups: [], applicationsFound: 1, applications: [{ applicationId: "PSMCD-000000001", source: "pattern", result: {
    applicationId: "PSMCD-000000001", pod: {},
    permit: { zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: null, summary: null,
      details: { data: { success: true, data: { zhoApplicationId: "PSMCD-000000001", isRequestOpen: "true" } } } },
  } }] });
  await vi.waitFor(() => expect($("#finder-rules").textContent).toContain("Matching rules (AI check) (1)"));
  expect($("#finder-rules").textContent).toContain("AI (qwen2.5:14b): applies. isRequestOpen is true.");
});

it("runs the AI check for rules that pass customer data, showing the verdict and the AI's response", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  const permitApi = { lookupIssue: vi.fn(async () => ({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, permits: [],
    pod: { "784000000000000": { data: { success: true, data: { expiryDate: "2025/01/01", medicalAttachment: { base64: "QUJD" } } } } },
  } }], applicationsFound: 0, applications: [] })) };
  let finish: (value: RuleCheck) => void = () => undefined;
  const ruleApi = { list: vi.fn(), add: vi.fn(), edit: vi.fn(), deactivate: vi.fn(),
    check: vi.fn((_issue: string, ruleId: string) => new Promise<RuleCheck>((resolve) => (finish = resolve))) };
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi, permitApi as unknown as PermitApi, ruleApi as unknown as RuleApi);
  const expired = ruleFixture({ id: "RULE-0003", title: "Expired PoD card", appliesWhen: null, message: "Renew the PoD card first.", aiData: ["pod"] });
  api.find.mockResolvedValue(result({ masked: { emiratesIds: 1, plates: 0, phones: 0, emails: 0 }, rules: { threshold: 0.45, textMatches: [], checked: [], aiOnly: [expired] } }));
  await search("My permit renewal fails, EID 784-0000-0000000-0");

  await vi.waitFor(() => expect($("#finder-rules").textContent).toContain("The local AI is checking this rule"));
  expect(ruleApi.check).toHaveBeenCalledWith("My permit renewal fails, EID 784-0000-0000000-0", "RULE-0003",
    [{ source: "pod", label: "PoD card for 784000000000000", record: { expiryDate: "2025/01/01" }, status: "found" }]);
  finish({ ruleId: "RULE-0003", applies: "yes", reason: "expiryDate 2025/01/01 is before today.", response: "Your PoD card expired on 2025/01/01; renew it first.", model: "qwen2.5:14b" });
  await vi.waitFor(() => expect($("#finder-rules").textContent).toContain("Matching rules (AI check) (1)"));
  const section = $("#finder-rules");
  expect(section.textContent).toContain("AI (qwen2.5:14b): applies. expiryDate 2025/01/01 is before today.");
  expect(section.querySelector(".ai-response")!.textContent).toBe("Your PoD card expired on 2025/01/01; renew it first.");
  [...section.querySelectorAll("button")].find((button) => button.textContent === "Add AI response")!.click();
  expect($<HTMLTextAreaElement>("#finder-add-resolution").value).toBe("Your PoD card expired on 2025/01/01; renew it first.");
});

it("lists a rule the AI says doesn't apply last, without counting it", async () => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  const permitApi = { lookupIssue: vi.fn(async () => ({ found: 0, lookups: [], applicationsFound: 1, applications: [{ applicationId: "PSMCD-000000001", result: {
    applicationId: "PSMCD-000000001", pod: {},
    permit: { zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: null, summary: null, details: { data: { success: true, data: { isRequestOpen: "false" } } } },
  } }] })) };
  const ruleApi = { list: vi.fn(), add: vi.fn(), edit: vi.fn(), deactivate: vi.fn(),
    check: vi.fn(async (_issue: string, ruleId: string) => ({ ruleId, applies: "no", reason: "isRequestOpen is false.", response: "", model: "qwen2.5:14b" })) };
  mountResolutionFinder($("#workspace"), api as unknown as ResolutionApi, permitApi as unknown as PermitApi, ruleApi as unknown as RuleApi);
  const open = ruleFixture({ id: "RULE-0004", title: "Open request", appliesWhen: null, message: "Still processing.", aiData: ["permit"] });
  api.find.mockResolvedValue(result({ applicationIds: ["PSMCD-000000001"], rules: { threshold: 0.45, textMatches: [], checked: [], aiOnly: [open] } }));
  await search("PSMCD-000000001");
  await vi.waitFor(() => expect($("#finder-rules").textContent).toContain("doesn't apply"));
  expect($("#finder-rules h4").textContent).toBe("Matching rules (AI check) (0)");
  expect($("#finder-rules .rule-not-applying")).toBeTruthy();
  expect([...$("#finder-rules").querySelectorAll("button")].map((button) => button.textContent)).toEqual([]);
});
