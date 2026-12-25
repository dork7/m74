import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { probedDateRules, probedOrdinaryRules } from "./date-probe-wordings.ts";
import { inputLimits } from "../src/limits.ts";
import { openRuleStore } from "../src/server/rule-store.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory;
let portal;
let base;
let cookie;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "rules-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  // Nothing listens on port 9, so matching falls back to key terms.
  vi.stubEnv("PORTAL_OLLAMA_PORT", "9");
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", undefined);
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal,
  });
  await ready;
  await new Promise((resolve) => portal.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portal.address().port}`;
  const signIn = await post("/api/auth", { action: "signIn", username: "Admin", password: "admin123" });
  cookie = signIn.headers.get("set-cookie").split(";")[0];
});

afterAll(async () => {
  await new Promise((resolve) => portal.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(path, payload, withCookie = true) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...(withCookie && cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
}

const list = async () => (await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }))).rules;

it("validates rules: a title, a message, and a description or an AI check", async () => {
  const cases = [
    [{ message: "m", appliesWhen: "x" }, "title"],
    [{ title: "t", appliesWhen: "x" }, "message"],
    [{ title: "t", message: "m" }, "Describe when the rule applies"],
    // Permit data conditions were removed: a condition alone no longer makes a valid rule.
    [{ title: "t", message: "m", condition: { source: "pod", field: "expiryDate", operator: "isEmpty" } }, "Describe when the rule applies"],
    [{ title: "t", message: "m", aiData: ["bank"] }, "Parking permit and/or PoD card"],
  ];
  for (const [rule, message] of cases) {
    const response = await post("/api/rules", { action: "add", ...rule });
    expect(response.status, JSON.stringify(rule)).toBe(400);
    expect((await readError(response)).error).toContain(message);
  }
});

it("saves rules masked and attributed, edits and deactivates them, and requires sign-in", async () => {
  const added = await post("/api/rules", {
    action: "add", title: "Dubai plates can't be added",
    appliesWhen: "Customer cannot add a Dubai registered vehicle plate such as Dubai A 12345 to the parking permit",
    message: "Only Abu Dhabi registered vehicles can be added. Call 050 123 4567 for help.", service: "POD Parking Permit",
  });
  expect(added.status).toBe(201);
  const { id } = await readData(added);
  expect(id).toBe("RULE-0001");
  const aiData = ["pod", "pod"];
  const second = await readData(await post("/api/rules", { action: "add", title: "Expired PoD card", message: "Renew the PoD card first.", aiData }));

  const [expired, dubai] = await list();
  expect(dubai).toMatchObject({ id, createdBy: "Administrator (Admin)", active: true, aiData: [] });
  expect(dubai).not.toHaveProperty("condition");
  expect(dubai.appliesWhen).toContain("[PLATE]");
  expect(dubai.message).toContain("[PHONE]");
  expect(expired.aiData).toEqual(["pod"]);

  const edited = await readData(await post("/api/rules", { action: "edit", id: second.id, title: "Expired PoD card", message: "Renew it.", aiData }));
  expect(edited).toMatchObject({ message: "Renew it.", updatedBy: "Administrator (Admin)" });
  expect((await post("/api/rules", { action: "deactivate", id: second.id })).status).toBe(200);
  expect((await post("/api/rules", { action: "edit", id: second.id, title: "x", message: "y", aiData })).status).toBe(404);
  expect((await post("/api/rules", { action: "deactivate", id: "RES-0001" })).status).toBe(400);

  expect((await post("/api/rules", { action: "add", title: "t", message: "m", appliesWhen: "x" }, false)).status).toBe(401);
  expect((await fetch(`${base}/api/rules`)).status).toBe(401);
});

it("returns matching rules with every search, and AI-only rules for the browser to have checked", async () => {
  await post("/api/rules", { action: "add", title: "Open request", message: "Your request is still being processed.", aiData: ["permit"] });
  const found = await readData(await post("/api/resolutions", {
    action: "find", issue: "Dear Team, I cannot add my Dubai registered vehicle plate to the parking permit.",
  }));
  expect(found.rules.textMatches.map((match) => match.rule.id)).toEqual(["RULE-0001"]);
  expect(found.rules.textMatches[0].sharedTerms).toEqual(expect.arrayContaining(["dubai", "plate"]));
  expect(found.rules.threshold).toBe(0.5);
  expect(found.rules.aiOnly.map((rule) => rule.title)).toEqual(["Open request"]);

  const unrelated = await readData(await post("/api/resolutions", { action: "find", issue: "The payment page shows an error." }));
  expect(unrelated.rules.textMatches).toEqual([]);
});

it("does not text-match a rule from shared ticket framing and service words", async () => {
  const added = await readData(await post("/api/rules", {
    action: "add", title: "PoD permit eligibility", message: "Review the card status.",
    appliesWhen: "The user has reported a technical issue on the TAMM platform. A PoD parking permit is blocked because the eligibility card has expired.",
  }));
  const found = await readData(await post("/api/resolutions", {
    action: "find", issue: "The user would like to report a technical issue on the TAMM platform. The PoD parking permit download opens a blank white page.",
  }));
  expect(found.rules.textMatches.map(({ rule }) => rule.id)).not.toContain(added.id);
});

it("validates AI check requests and reports when the local AI is unavailable", async () => {
  const { id } = await readData(await post("/api/rules", { action: "add", title: "PoD check", message: "Renew it.", aiData: ["pod"] }));
  const records = [{ source: "pod", label: "PoD card", record: { expiryDate: "2025/01/01" } }];
  expect((await post("/api/rules", { action: "add", title: "t", message: "m", aiData: ["bank"] })).status).toBe(400);
  expect((await post("/api/rules", { action: "check", issue: "x", ruleId: id, records: "nope" })).status).toBe(400);
  expect((await post("/api/rules", { action: "check", issue: "x", ruleId: id, records: [{ source: "bank", label: "x", record: {} }] })).status).toBe(400);
  // RULE-0001 has no AI check.
  expect((await post("/api/rules", { action: "check", issue: "x", ruleId: "RULE-0001", records })).status).toBe(404);
  const noData = await post("/api/rules", { action: "check", issue: "x", ruleId: id, records: [{ source: "permit", label: "x", record: { a: 1 } }] });
  expect(noData.status).toBe(400);
  expect((await readError(noData)).error).toContain("No customer data");
  // Ollama isn't reachable in this test.
  const unavailable = await post("/api/rules", { action: "check", issue: "x", ruleId: id, records });
  expect(unavailable.status).toBe(503);
  expect((await readError(unavailable)).error).toContain("local AI");
  expect((await post("/api/rules", { action: "check", issue: "x", ruleId: id, records }, false)).status).toBe(401);
});

it("keeps translation behind sign-in and reports unavailable Ollama with a fixed message", async () => {
  const draft = { action: "translate", title: "Renew PoD", appliesWhen: 'If no card is found, say "No card."' };
  expect((await post("/api/rules", draft, false)).status).toBe(401);
  expect((await post("/api/rules", { ...draft, appliesWhen: "" })).status).toBe(400);
  const response = await post("/api/rules", draft);
  expect(response.status).toBe(503);
  expect(await readError(response)).toMatchObject({ code: "model-unavailable", error: expect.stringContaining("Saved rules keep working.") });
});

const unclearQuotes = "The quotation marks in the rule don't pair up, so it's unclear where a reply ends. Put each reply in its own “ ” marks, then translate again.";

it("says when quotation marks don't pair up, before calling the model", async () => {
  const response = await post("/api/rules", { action: "translate", title: "Renew PoD", appliesWhen: 'If no card is found, say "No card.' });
  expect(response.status).toBe(400);
  expect((await readError(response)).error).toBe(unclearQuotes);
});

it("says how long a quoted reply is when it is over the limit, before calling the model", async () => {
  const draft = (length) => ({ action: "translate", title: "Renew PoD", appliesWhen: `If no card is found, say "No card." If a card is found, say “${"a".repeat(length)}”` });
  const tooLong = await post("/api/rules", draft(3860));
  expect(tooLong.status).toBe(400);
  expect((await readError(tooLong)).error).toBe("A quoted reply is too long: 3,860 characters. Shorten it to 2,000 or fewer, then translate again.");
  // 503 means the text passed validation: Ollama isn't reachable in this test.
  expect((await post("/api/rules", draft(2000))).status).toBe(503);
});

const confirmed = {
  title: "Renew a PoD card",
  appliesWhen: 'If no PoD card is found, say “We couldn’t find a PoD card.”',
  topic: "pod-renew",
  steps: [{ summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn’t find a PoD card.", replySource: "quoted" }],
};

// Ollama is down in this file, so the date check asks about every sentence: a rule with steps is saved only once the
// agent answers that it doesn't depend on a date or time. rule-date-check-api.test.mjs runs the check with a model.
const answeredNo = { dateAnswer: "no" };
const dateAnswerNeeded = "Answer whether this rule depends on a date or time before saving. Translate the rule again to see the question.";

it("saves and edits confirmed steps and reports them only as checked rules, even when Ollama is down", async () => {
  expect((await readError(await post("/api/rules", { action: "add", ...confirmed }))).error).toBe(dateAnswerNeeded);
  const added = await post("/api/rules", { action: "add", ...confirmed, ...answeredNo, aiData: ["pod"] });
  expect(added.status).toBe(201);
  const { id } = await readData(added);
  expect((await list()).find((rule) => rule.id === id)).toMatchObject({ ...confirmed, aiData: [], dateCheck: "answered-no" });

  const updated = {
    ...confirmed, appliesWhen: 'If no PoD card is found, say "Please apply for a PoD card."',
    steps: [{ ...confirmed.steps[0], reply: "Please apply for a PoD card." }],
  };
  const edited = await post("/api/rules", { action: "edit", id, ...updated, ...answeredNo });
  expect(edited.status).toBe(200);
  expect(await readData(edited)).toMatchObject({ id, ...updated });
  const legacyEdit = await post("/api/rules", { action: "edit", id, title: "Changed", message: "Legacy message", appliesWhen: "Renew a PoD card" });
  expect(legacyEdit.status).toBe(400);

  const found = await readData(await post("/api/resolutions", { action: "find", issue: "I need to renew a PoD card." }));
  expect(found.rules.checked).toEqual(expect.arrayContaining([expect.objectContaining({ id, ...updated })]));
  expect(found.rules.textMatches.map(({ rule }) => rule.id)).not.toContain(id);
  expect(found.rules.aiOnly.map((rule) => rule.id)).not.toContain(id);
  expect((await post("/api/rules", { action: "check", issue: "Renew my card", ruleId: id, records: [] })).status).toBe(404);
  expect((await post("/api/rules", { action: "deactivate", id })).status).toBe(200);
  const after = await readData(await post("/api/resolutions", { action: "find", issue: "I need to renew a PoD card." }));
  expect(after.rules.checked.map((rule) => rule.id)).not.toContain(id);
});

it("saves a non-date rule with the quoted reply word for word", async () => {
  const reply = "You can renew your permit online.";
  const rule = {
    title: "Permit renewal", appliesWhen: `If the permit can be renewed, reply "${reply}"`, topic: "permit-renew",
    steps: [{ summary: "Renewable", when: [{ kind: "equals", field: "permit.isRenewable", value: true }], reply, replySource: "quoted" }],
  };
  const added = await post("/api/rules", { action: "add", ...rule, ...answeredNo });
  expect(added.status).toBe(201);
  const { id } = await readData(added);
  expect((await list()).find((saved) => saved.id === id)).toMatchObject(rule);
  const changed = await post("/api/rules", { action: "add", ...rule, ...answeredNo, steps: [{ ...rule.steps[0], reply: "Renew online." }] });
  expect((await readError(changed)).error).toBe("A quoted reply was changed in translation. Translate the rule again.");
});

it("refuses to save an English draft in place of a short Arabic quote", async () => {
  const appliesWhen = 'إذا لم يتم العثور على تصريح، قل "أعد التقديم"';
  const rule = { title: "Permit", appliesWhen, topic: "permit-apply",
    steps: [{ summary: "No permit", when: [{ kind: "found", source: "permit", value: false }], reply: "Please renew your permit.", replySource: "drafted" }] };
  const added = await post("/api/rules", { action: "add", ...rule, ...answeredNo });
  expect((await readError(added)).error).toBe("A quoted reply was changed in translation. Translate the rule again.");
  const kept = await post("/api/rules", { action: "add", ...rule, ...answeredNo, steps: [{ ...rule.steps[0], reply: "أعد التقديم", replySource: "quoted" }] });
  expect(kept.status).toBe(201);
});

const datesBlocked = "Rules with a date or time condition can't be saved for now. Remove the date from the rule, then translate again.";

it.each([
  ["a step that compares a date", { kind: "beforeToday", field: "pod.expiryDate" }],
  ["a date compared with a fixed day", { kind: "equals", field: "pod.expiryDate", value: "2026-12-10" }],
  ["a date-like value in another field", { kind: "equals", field: "permit.permitStatus", value: "30 days" }],
])("refuses to save %s on add and on edit, whatever the date answer", async (_name, condition) => {
  const rule = { title: "PoD renewal", appliesWhen: 'If a PoD card is found, reply "Renew your card."', topic: "pod-renew",
    steps: [{ summary: "Card", when: [{ kind: "found", source: "pod", value: true }, condition], reply: "Renew your card.", replySource: "quoted" }] };
  const { id } = await readData(await post("/api/rules", { action: "add", ...confirmed, ...answeredNo }));
  for (const answer of [{}, answeredNo, { dateAnswer: "yes" }]) {
    expect((await readError(await post("/api/rules", { action: "add", ...rule, ...answer }))).error).toBe(datesBlocked);
    expect((await readError(await post("/api/rules", { action: "edit", id, ...rule, ...answer }))).error).toBe(datesBlocked);
  }
});

/** Refused unanswered and when answered Yes, with steps that leave the date out. */
async function expectAskedAndRefused(title, appliesWhen) {
  // The rule's own quote as the reply, so only the date check can refuse it.
  const quote = /["“]([^"”]+)["”]/.exec(appliesWhen)?.[1];
  const rule = { title, appliesWhen, topic: "pod-renew",
    steps: [{ summary: "Card", when: [{ kind: "found", source: "pod", value: true }], reply: quote ?? "Renew.", replySource: quote ? "quoted" : "drafted" }] };
  const unanswered = await post("/api/rules", { action: "add", ...rule });
  expect(unanswered.status).toBe(400);
  const { error } = await readError(unanswered);
  // An apostrophe read as a quotation mark ("in '19") stops any save before the date check.
  if (error === unclearQuotes) return;
  expect(error).toBe(dateAnswerNeeded);
  expect((await readError(await post("/api/rules", { action: "add", ...rule, dateAnswer: "yes" }))).error).toBe(datesBlocked);
}

it.each([
  ["a rule that states a date", "PoD renewal", 'If the PoD card expired more than 90 days ago, reply "Renew your card."'],
  ["an Arabic date condition", "PoD renewal", 'إذا انتهت صلاحية البطاقة منذ أكثر من ٩٠ يومًا، قل "Renew your card."'],
  ["a title with a date condition", "Expired PoD card", 'If a PoD card is found, reply "Renew your card."'],
  ["a date wording code misses", "PoD renewal", 'If the permit isn\'t yet effective, reply "Please wait."'],
])("with the local AI unreachable, never saves %s unanswered or answered Yes", async (_name, title, appliesWhen) => {
  await expectAskedAndRefused(title, appliesWhen);
});

it.each(probedDateRules)("with the local AI unreachable, never saves the probed date rule %s unanswered or answered Yes", async (appliesWhen) => {
  await expectAskedAndRefused("Permit", appliesWhen);
});

it.each(probedOrdinaryRules)("doesn't refuse the ordinary rule %s for a date once the agent answers No", async (appliesWhen) => {
  const rule = { title: "Permit", appliesWhen, topic: "permit-renew", ...answeredNo,
    steps: [{ summary: "Renewable", when: [{ kind: "equals", field: "permit.isRenewable", value: true }], reply: "Renew.", replySource: "drafted" }] };
  const response = await post("/api/rules", { action: "add", ...rule });
  if (response.status !== 201) expect((await readError(response)).error).not.toMatch(/date or time/);
});

it("refuses a date answer that isn't Yes or No", async () => {
  const response = await post("/api/rules", { action: "add", ...confirmed, dateAnswer: "maybe" });
  expect((await readError(response)).error).toBe("Translate the rule again before saving.");
});

it("refuses missing topics, changed quotes and invalid steps on both add and edit", async () => {
  const { id } = await readData(await post("/api/rules", { action: "add", ...confirmed, ...answeredNo }));
  const badRequests = [
    [{ topic: undefined }, "Choose what this rule handles."],
    [{ appliesWhen: undefined }, "Enter a rule description."],
    [{ steps: [{ ...confirmed.steps[0], reply: "We could not locate a card." }] }, "A quoted reply was changed in translation. Translate the rule again."],
    [{ steps: [{ ...confirmed.steps[0], reply: "We could not locate a card.", replySource: "drafted" }] }, "A quoted reply was changed in translation. Translate the rule again."],
    [{ steps: [{ ...confirmed.steps[0], reply: "We couldn't find a PoD card." }] }, "A quoted reply was changed in translation. Translate the rule again."],
    [{ appliesWhen: "If no PoD card is found, say “We couldn’t find a PoD card." }, unclearQuotes],
    [{ steps: [{ ...confirmed.steps[0], when: [{ kind: "equals", field: "pod.colour", value: "red" }] }] }, "Translate the rule again before saving."],
    [{ steps: [] }, "Translate the rule again before saving."],
  ];
  for (const action of ["add", "edit"]) {
    for (const [fields, error] of badRequests) {
      const result = await post("/api/rules", { action, id, ...confirmed, ...answeredNo, ...fields });
      expect(result.status).toBe(400);
      expect((await readError(result)).error).toBe(error);
    }
  }
  expect((await list()).find((rule) => rule.id === id)).toMatchObject(confirmed);
});

it("refuses confirmed steps that become too long after masking on add and edit", async () => {
  const { id } = await readData(await post("/api/rules", { action: "add", ...confirmed, ...answeredNo }));
  const base = { ...confirmed, ...answeredNo, appliesWhen: "If no PoD card is found, explain what to do next." };
  const cases = [
    { ...confirmed.steps[0], summary: `${"x".repeat(192)} plate 7`, replySource: "drafted" },
    { ...confirmed.steps[0], reply: `${"x".repeat(1992)} plate 7`, replySource: "drafted" },
  ];
  for (const action of ["add", "edit"]) {
    for (const step of cases) {
      const response = await post("/api/rules", { action, id, ...base, steps: [step] });
      expect(response.status).toBe(400);
      expect((await readError(response)).error).toBe("Translate the rule again before saving.");
    }
  }
  expect((await list()).find((rule) => rule.id === id)).toMatchObject(confirmed);
});

it("migrates an existing rules table in place and reads stored steps after reopening", () => {
  const path = join(directory, "migration.sqlite");
  const legacy = openRuleStore(path);
  const id = legacy.add({ title: "Legacy", message: "Renew the card.", aiData: ["pod"] });
  legacy.close();
  const db = new DatabaseSync(path);
  db.exec("ALTER TABLE rules DROP COLUMN topic; ALTER TABLE rules DROP COLUMN steps");
  db.close();
  const migrated = openRuleStore(path);
  expect(migrated.list()).toMatchObject([{ id, title: "Legacy", message: "Renew the card.", aiData: ["pod"], topic: null, steps: null }]);
  migrated.update(id, { ...confirmed, message: "" }, undefined, "Admin");
  migrated.close();
  const reopened = openRuleStore(path);
  try {
    expect(reopened.list()).toMatchObject([{ id, ...confirmed }]);
  } finally {
    reopened.close();
  }
});

it("accepts an older rule's description and message together, and says what is too long", async () => {
  const draft = { action: "translate", title: "Renew PoD", appliesWhen: `${"a".repeat(1000)}\n\nReply “${"b".repeat(inputLimits.ruleMessage)}”` };
  // 503 means the text passed validation: Ollama isn't reachable in this test.
  expect((await post("/api/rules", draft)).status).toBe(503);
  const tooLong = await post("/api/rules", { ...draft, appliesWhen: "a".repeat(inputLimits.ruleAppliesWhen + 1) });
  expect(tooLong.status).toBe(400);
  expect((await readError(tooLong)).error).toBe("The rule description is too long: 4,001 characters. Shorten it to 4,000 or fewer, then translate again.");
  const longTitle = await post("/api/rules", { ...draft, title: "a".repeat(inputLimits.ruleTitle + 1) });
  expect((await readError(longTitle)).error).toBe("The title is too long: 121 characters. Shorten it to 120 or fewer, then translate again.");
  const missing = await post("/api/rules", { ...draft, title: " " });
  expect((await readError(missing)).error).toBe("Enter a title and a rule description first.");
});

it("keeps the service when an older rule is confirmed", async () => {
  const service = "POD Parking Permit";
  const { id } = await readData(await post("/api/rules", { action: "add", title: "Older rule", message: "Renew it.", aiData: ["pod"], service }));
  const edited = await post("/api/rules", { action: "edit", id, ...confirmed, ...answeredNo, service });
  expect(await readData(edited)).toMatchObject({ id, ...confirmed, service });
  expect((await list()).find((rule) => rule.id === id)).toMatchObject({ ...confirmed, service });
});
