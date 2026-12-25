// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { formatDateTime, missingDate } from "../src/format-date";
import { inputLimits } from "../src/limits";
import type { IssueLookupResponse, PermitApi } from "../src/permits";
import type { Rule, RuleApi, RuleTranslation } from "../src/rules";
import { mountRules } from "../src/workspace-rules-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const stored: Rule = {
  topic: null, steps: null, dateCheck: null, id: "RULE-0001", title: "Expired PoD card", appliesWhen: null, message: "Renew the PoD card first.", service: null,
  aiData: ["pod"], active: true,
  createdAt: "2026-12-01T00:00:00.000Z", createdBy: "Administrator (Admin)", updatedAt: null, updatedBy: null, deactivatedAt: null, deactivatedBy: null,
};
/** The description limit before replies moved into the description. */
const maxOlderDescription = 1000;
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
  field.dispatchEvent(new Event("input", { bubbles: true }));
};

const translation: RuleTranslation = {
  topic: "pod-renew", model: "test", unsupported: [], dateQuestion: [],
  steps: [
    { summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "Renew the PoD card first.", replySource: "quoted" },
    { summary: "Card type", when: [{ kind: "oneOf", field: "pod.disabilityTypeId", values: [5] }],
      reply: "Kindly renew your card.", replySource: "drafted" },
  ],
};
const click = (selector: string) => $<HTMLButtonElement>(selector).click();
const saveDisabled = () => $<HTMLButtonElement>("#rule-save").disabled;

async function translate() {
  click("#rule-translate");
  await vi.waitFor(() => expect($("#rule-steps-preview").textContent).toContain("When no PoD card was found"));
}

it("shows legacy rules as needing confirmation and confirmed rules with their topic and steps", async () => {
  api.list.mockResolvedValue({ rules: [stored, { ...stored, id: "RULE-0002", ...translation, dateCheck: "not-dated" }] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("Needs confirming"));
  const [legacy, confirmed] = $("#rules-library").querySelectorAll("article");
  expect(legacy.textContent).toContain(`${formatDateTime(stored.createdAt)} · by Administrator (Admin)`);
  expect(confirmed.textContent).toContain("PoD card · Renew");
  expect(confirmed.textContent).toContain("When no PoD card was found");
  expect(confirmed.textContent).not.toContain("Needs confirming");
});

it("warns on a stored older rule with a date step, and only on that one", async () => {
  const dated = { ...stored, id: "RULE-0003", ...translation, steps: [...translation.steps,
    { summary: "Expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Renew.", replySource: "drafted" }] } satisfies Rule;
  api.list.mockResolvedValue({ rules: [dated, { ...stored, id: "RULE-0002", ...translation, dateCheck: "not-dated" }] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0003"));
  const [withDate, without] = $("#rules-library").querySelectorAll("article");
  expect(withDate.querySelector('[role="note"]')?.textContent).toContain("has a date condition, which isn't checked for now");
  expect(without.querySelector('[role="note"]')).toBeNull();
});

it("translates and previews steps, checks drafted wording, and saves the confirmed translation", async () => {
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Renew PoD card");
  type("#rule-applies-when", 'If no PoD card was found, say "Renew the PoD card first." Otherwise, ask them to renew if expired.');
  expect(saveDisabled()).toBe(true);
  await translate();
  expect(api.translate).toHaveBeenCalledWith({
    title: "Renew PoD card",
    appliesWhen: 'If no PoD card was found, say "Renew the PoD card first." Otherwise, ask them to renew if expired.',
  });
  expect($<HTMLSelectElement>("#rule-topic").value).toBe("pod-renew");
  expect($("#rule-steps-preview").textContent).toContain('Reply “Renew the PoD card first.”');
  expect($("#rule-steps-preview").textContent).toContain("Drafted by AI · check the wording");
  expect($("#rule-steps-preview .style-warning").textContent).toContain('"Kindly" is formal');
  click("#rule-save");
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toContain("Saved as RULE-0002"));
  expect(api.add).toHaveBeenCalledWith({ ...api.translate.mock.calls[0][0], topic: "pod-renew", steps: translation.steps });
  expect($<HTMLInputElement>("#rule-title").value).toBe("");
  expect(saveDisabled()).toBe(true);
});

it.each(["#rule-title", "#rule-applies-when"])("invalidates the translation when %s is edited", async (field) => {
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Renew");
  type("#rule-applies-when", "Test rule.");
  await translate();
  expect(saveDisabled()).toBe(false);
  type(field, "Edited");
  expect($("#rule-steps-preview").textContent).toBe("");
  expect(saveDisabled()).toBe(true);
  $("#rule-form").dispatchEvent(new Event("submit", { cancelable: true }));
  expect(api.add).not.toHaveBeenCalled();
});

it("discards a translation that arrives after the draft changed", async () => {
  let complete!: (value: RuleTranslation) => void;
  api.translate.mockReturnValue(new Promise<RuleTranslation>((resolve) => { complete = resolve; }));
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Renew");
  type("#rule-applies-when", "Test rule.");
  click("#rule-translate");
  type("#rule-applies-when", "Edited.");
  complete(translation);
  await new Promise((resolve) => setTimeout(resolve));
  expect($("#rule-steps-preview").textContent).toBe("");
  expect(saveDisabled()).toBe(true);
});

describe("the date question", () => {
  const sentence = 'If the plate is 4/77, reply "Use the plate service."';
  const asked: RuleTranslation = { ...translation, dateQuestion: [{ sentence, reason: "Code found date or time wording, but the local AI disagrees. The local AI: 4/77 is a plate." }] };
  const question = () => document.querySelector<HTMLElement>('#rule-steps-preview [role="group"]');
  const answer = (label: string) => [...$("#rule-steps-preview").querySelectorAll("button")].find((button) => button.textContent === label)!.click();

  async function translateAsked() {
    api.translate.mockResolvedValue(asked);
    mountRules($("#workspace"), api as unknown as RuleApi);
    type("#rule-title", "Plates");
    type("#rule-applies-when", sentence);
    click("#rule-translate");
    await vi.waitFor(() => expect(question()).not.toBeNull());
  }

  it("asks, names the sentence and why, and keeps Save disabled with no steps until answered", async () => {
    await translateAsked();
    expect(question()!.getAttribute("aria-labelledby")).toBe("rule-date-question");
    expect($("#rule-date-question").textContent).toBe("Does this rule depend on a date or time?");
    expect(question()!.querySelector("li")!.textContent).toContain(sentence);
    expect(question()!.querySelector("li .hint")!.textContent).toContain("4/77 is a plate");
    expect($("#rule-steps-preview").textContent).not.toContain("When no PoD card was found");
    expect(saveDisabled()).toBe(true);
    $("#rule-form").dispatchEvent(new Event("submit", { cancelable: true }));
    expect(api.add).not.toHaveBeenCalled();
  });

  it("shows the steps after No and saves the rule with the answer", async () => {
    await translateAsked();
    answer("No");
    expect(question()).toBeNull();
    expect($('#rule-steps-preview [role="note"]').textContent).toContain("Does this rule depend on a date or time? No.");
    expect($("#rule-steps-preview").textContent).toContain("When no PoD card was found");
    expect(saveDisabled()).toBe(false);
    click("#rule-save");
    await vi.waitFor(() => expect(api.add).toHaveBeenCalled());
    expect(api.add.mock.calls[0][0]).toMatchObject({ title: "Plates", appliesWhen: sentence, dateAnswer: "no", steps: translation.steps });
  });

  it("lists the sentence as unsupported after Yes, keeps Save disabled, and lets the agent change the answer", async () => {
    await translateAsked();
    answer("Yes");
    const alert = $('#rule-steps-preview [role="alert"]');
    expect(alert.textContent).toContain("You said this rule depends on a date or time, which rules don't support for now.");
    expect(alert.querySelector("li")!.textContent).toBe(sentence);
    expect($("#rule-steps-preview").textContent).not.toContain("When no PoD card was found");
    expect(saveDisabled()).toBe(true);
    answer("Change answer");
    expect(question()).not.toBeNull();
    expect(saveDisabled()).toBe(true);
  });

  it("asks again after the rule is edited and translated again", async () => {
    await translateAsked();
    answer("No");
    type("#rule-applies-when", `${sentence} `);
    expect(saveDisabled()).toBe(true);
    click("#rule-translate");
    await vi.waitFor(() => expect(question()).not.toBeNull());
    expect(saveDisabled()).toBe(true);
  });

  it("doesn't ask when code and the local AI agree there is no date", async () => {
    api.translate.mockResolvedValue(translation);
    mountRules($("#workspace"), api as unknown as RuleApi);
    type("#rule-title", "Renew");
    type("#rule-applies-when", "Test rule.");
    await translate();
    expect(question()).toBeNull();
    click("#rule-save");
    await vi.waitFor(() => expect(api.add).toHaveBeenCalled());
    expect(api.add.mock.calls[0][0]).not.toHaveProperty("dateAnswer");
  });
});

it.each([
  [null, "Saved before rules were checked for dates"],
  ["unconfirmed", "This rule may depend on a date or time, so it isn't used."],
] as const)("marks a rule with steps whose date check is %s as needing confirming", async (dateCheck, note) => {
  api.list.mockResolvedValue({ rules: [{ ...stored, id: "RULE-0002", ...translation, dateCheck }, { ...stored, id: "RULE-0003", ...translation, dateCheck: "answered-no" }] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").querySelectorAll("article")).toHaveLength(2));
  const [unchecked, answered] = $("#rules-library").querySelectorAll("article");
  expect(unchecked.textContent).toContain("Needs confirming");
  expect(unchecked.querySelector('[role="note"]')!.textContent).toContain(note);
  expect(answered.textContent).not.toContain("Needs confirming");
});

it("alerts on unsupported sentences and keeps Save disabled", async () => {
  api.translate.mockResolvedValue({ ...translation, unsupported: ["If the customer sounds upset."] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Renew");
  type("#rule-applies-when", "If the customer sounds upset.");
  click("#rule-translate");
  await vi.waitFor(() => expect($('#rule-steps-preview [role="alert"] li').textContent).toBe("If the customer sounds upset."));
  expect($("#rule-steps-preview").textContent).not.toContain("When");
  expect(saveDisabled()).toBe(true);
});

it("lists date sentences, says dates aren't supported for now, and keeps Save disabled", async () => {
  const dated = 'If the PoD card expired more than 90 days ago, reply "Apply for a new card."';
  api.translate.mockResolvedValue({ topic: "any", model: "test", steps: [], unsupported: [dated], dateQuestion: [] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "PoD renewal");
  type("#rule-applies-when", dated);
  click("#rule-translate");
  await vi.waitFor(() => expect($('#rule-steps-preview [role="alert"] li').textContent).toBe(dated));
  expect($('#rule-steps-preview [role="alert"]').textContent).toContain("have a date or time condition, which rules don't support for now");
  expect(saveDisabled()).toBe(true);
  $("#rule-form").dispatchEvent(new Event("submit", { cancelable: true }));
  expect(api.add).not.toHaveBeenCalled();
});

it("keeps Save disabled for a translation with a date step, whatever the server sent", async () => {
  api.translate.mockResolvedValue({ ...translation, steps: [...translation.steps,
    { summary: "Expired", when: [{ kind: "beforeToday", field: "pod.expiryDate" }], reply: "Renew.", replySource: "drafted" }] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Renew");
  type("#rule-applies-when", "Test rule.");
  await translate();
  expect(saveDisabled()).toBe(true);
  $("#rule-form").dispatchEvent(new Event("submit", { cancelable: true }));
  expect(api.add).not.toHaveBeenCalled();
});

it("shows a general message when no sentence could be named, and keeps Save disabled", async () => {
  api.translate.mockResolvedValue({ ...translation, steps: [], unsupported: [] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Plates");
  type("#rule-applies-when", "If the plate is from Dubai, apologise.");
  click("#rule-translate");
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe(
    "Part of this rule can't be checked from permit or PoD data, but the local AI didn't say which sentence. Reword the rule and translate again."));
  expect($("#rule-steps-preview").textContent).toBe("");
  expect(saveDisabled()).toBe(true);
});

it("keeps the text in the form when the translation is refused", async () => {
  const message = "A quoted reply is too long: 3,860 characters. Shorten it to 2,000 or fewer, then translate again.";
  api.translate.mockRejectedValue(new Error(message));
  mountRules($("#workspace"), api as unknown as RuleApi);
  type("#rule-title", "Long reply");
  type("#rule-applies-when", "If no card is found, say “…”");
  click("#rule-translate");
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe(message));
  expect($<HTMLTextAreaElement>("#rule-applies-when").value).toBe("If no card is found, say “…”");
  expect(saveDisabled()).toBe(true);
});

it("edits a rule in the form and deactivates one after confirmation", async () => {
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0001"));
  click('[aria-label="Edit RULE-0001"]');
  expect($("#rule-form-title").textContent).toBe("Edit RULE-0001");
  expect($<HTMLTextAreaElement>("#rule-applies-when").value).toContain('“Renew the PoD card first.”');
  expect(saveDisabled()).toBe(true);
  await translate();
  click("#rule-save");
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ topic: "pod-renew", steps: translation.steps }));
  expect($("#rule-form-title").textContent).toBe("Add a rule");

  await vi.waitFor(() => expect($('[aria-label="Deactivate RULE-0001"]')).toBeTruthy());
  const deactivate = $<HTMLButtonElement>('[aria-label="Deactivate RULE-0001"]');
  deactivate.click();
  expect(api.deactivate).not.toHaveBeenCalled();
  deactivate.click();
  await vi.waitFor(() => expect(api.deactivate).toHaveBeenCalledWith("RULE-0001"));
});

it("tests translated steps on live lookup results without asking the model to check the rule", async () => {
  const response: IssueLookupResponse = {
    found: 3, applicationsFound: 0, applications: [],
    lookups: [
      { emiratesId: "B1", result: { emiratesId: "B1", landing: null, permits: [], pod: { B1: { data: { success: false } } } } },
      { emiratesId: "B2", result: { emiratesId: "B2", landing: null, permits: [], pod: { B2: { data: { DisabilityTypeId: 1, expiryDate: "2099-01-01" } } } } },
      { emiratesId: "B3", error: "The permit lookup timed out.", code: "timeout" },
    ],
  };
  const permits: PermitApi = { lookupIssue: vi.fn().mockResolvedValue(response) };
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi, permits);
  click("#rule-test");
  expect($("#rule-test-results").textContent).toContain("Translate the rule first.");
  type("#rule-title", "PoD card");
  type("#rule-applies-when", "Test rule.");
  await translate();
  type("#rule-test-issue", "A sample issue");
  click("#rule-test");
  await vi.waitFor(() => expect($("#rule-test-results blockquote").textContent).toBe("Renew the PoD card first."));
  expect($("#rule-test-results").textContent).toContain("Doesn't apply");
  expect($("#rule-test-results").textContent).toContain("PoD card lookup failed");
  expect(permits.lookupIssue).toHaveBeenCalledWith("A sample issue", { useAi: false });
  expect(api.check).not.toHaveBeenCalled();
  expect(api.translate).toHaveBeenCalledTimes(1);
});

it("translates and saves the longest older rule without losing any text", async () => {
  const appliesWhen = "A".repeat(maxOlderDescription);
  const message = "B".repeat(inputLimits.ruleMessage);
  api.list.mockResolvedValue({ rules: [{ ...stored, appliesWhen, message }] });
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0001"));
  click('[aria-label="Edit RULE-0001"]');
  const combined = `${appliesWhen}\n\nReply “${message}”`;
  const field = $<HTMLTextAreaElement>("#rule-applies-when");
  expect(field.value).toBe(combined);
  expect(combined.length).toBeLessThanOrEqual(field.maxLength);
  await translate();
  expect(api.translate).toHaveBeenCalledWith({ title: stored.title, appliesWhen: combined });
  click("#rule-save");
  await vi.waitFor(() => expect(api.edit).toHaveBeenCalled());
  expect(api.edit.mock.calls[0][1].appliesWhen).toBe(combined);
});

it.each([
  ["an older rule", { steps: null, topic: null }],
  ["a confirmed rule", { appliesWhen: "Test rule.", message: "", steps: translation.steps, topic: translation.topic }],
])("keeps the service of %s when it is edited, and leaves it out of the next new rule", async (_name, fields) => {
  api.list.mockResolvedValue({ rules: [{ ...stored, ...fields, service: "POD Parking Permit" }] });
  api.translate.mockResolvedValue(translation);
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").textContent).toContain("RULE-0001"));
  click('[aria-label="Edit RULE-0001"]');
  await translate();
  click("#rule-save");
  await vi.waitFor(() => expect($("#rule-form-feedback").textContent).toBe("RULE-0001 updated."));
  expect(api.edit).toHaveBeenCalledWith("RULE-0001", expect.objectContaining({ service: "POD Parking Permit" }));

  type("#rule-title", "New rule");
  type("#rule-applies-when", "Test rule.");
  await translate();
  click("#rule-save");
  await vi.waitFor(() => expect(api.add).toHaveBeenCalled());
  expect(api.add.mock.calls[0][0]).not.toHaveProperty("service");
});

it("shows a dash for rule dates that are missing or unreadable", async () => {
  api.list.mockResolvedValue({ rules: [
    { ...stored, createdAt: "", updatedAt: "not a date", updatedBy: "Sara K (sara.k)" },
    { ...stored, id: "RULE-0002", createdAt: null as unknown as string, active: false, deactivatedAt: "2026-99-99", deactivatedBy: "Administrator (Admin)" },
  ] });
  mountRules($("#workspace"), api as unknown as RuleApi);
  await vi.waitFor(() => expect($("#rules-library").querySelectorAll("article")).toHaveLength(2));
  const [edited, deactivated] = $("#rules-library").querySelectorAll("article");
  expect(edited.textContent).toContain(`${missingDate} · by Administrator (Admin)`);
  expect(edited.textContent).toContain(`${missingDate} · by Sara K (sara.k)`);
  expect(deactivated.textContent).toContain(`${missingDate} · by Administrator (Admin)`);
  expect($("#rules-library").textContent).not.toMatch(/1970|Invalid Date/);
});
