import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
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

it("validates rules: a title and description, or a legacy message with an AI check", async () => {
  const cases = [
    [{ message: "m", appliesWhen: "x" }, "title"],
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
  expect(dubai.appliesWhen).toContain("Dubai A 12345");
  expect(dubai.message).toContain("050 123 4567");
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

it("derives permit data from a description without a message or data checkbox", async () => {
  const created = await post("/api/rules", { action: "add", title: "Permit modification",
    appliesWhen: "If the customer wants to modify the parking permit and isEditable is false, explain that modification is unavailable." });
  expect(created.status).toBe(201);
  const { id } = await readData(created);
  const saved = (await list()).find((rule) => rule.id === id);
  expect(saved).toMatchObject({ message: "", aiData: ["permit"] });
  const noIdentifier = await post("/api/rules", { action: "add", title: "Opening hours",
    appliesWhen: "If the customer asks about office hours, explain the published schedule." });
  const { id: plainId } = await readData(noIdentifier);
  expect((await list()).find((rule) => rule.id === plainId)).toMatchObject({ message: "", aiData: [] });
  expect((await post("/api/rules", { action: "check", issue: "What are your office hours?", ruleId: plainId, records: [] })).status).toBe(503);
  const noId = await post("/api/rules", { action: "test", title: "Permit modification",
    appliesWhen: "If the permit is not editable, say so.", issue: "I want to modify my permit." });
  expect(noId.status).toBe(400);
  expect((await readError(noId)).error).toContain("sample issue");
  const twoIds = await post("/api/rules", { action: "test", title: "Permit modification",
    appliesWhen: "If the permit is not editable, say so.", issue: "Emirates IDs 784-0000-0000000-0 and 784-0000-0000000-1 need changes." });
  expect(twoIds.status).toBe(400);
  expect((await readError(twoIds)).error).toContain("exactly one");
  const separateId = await post("/api/rules", { action: "test", title: "Permit modification",
    appliesWhen: "If the permit is not editable, say so.", issue: "I want to modify my permit.", applicationId: "PSMCD-000000001" });
  expect(separateId.status).toBe(400);
  expect((await readError(separateId)).error).toContain("in the sample issue");
});

it("saves a rule description longer than the former 1,000-character limit", async () => {
  const description = "If the permit is expired, show its expiry date and explain the available options. ".repeat(20);
  expect(description.length).toBeGreaterThan(1000);
  const added = await post("/api/rules", { action: "add", title: "Detailed expiry guidance", appliesWhen: description });
  expect(added.status).toBe(201);
  const { id } = await readData(added);
  expect((await list()).find((rule) => rule.id === id)?.appliesWhen).toBe(description.trim());
});

it("refuses to translate when the local AI is down, with a fixed message", async () => {
  const response = await post("/api/rules", { action: "translate", title: "Renew PoD", appliesWhen: 'If no card is found, say "No card."' });
  expect(response.status).toBe(503);
  expect((await readError(response)).code).toBe("model-unavailable");
});

it("saves confirmed steps, lists them, and keeps the rule out of text matching", async () => {
  const appliesWhen = 'If no PoD card is found, say "We couldn\'t find a PoD card."';
  const steps = [{ summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "We couldn't find a PoD card.", replySource: "quoted" }];
  const added = await post("/api/rules", { action: "add", title: "Renew PoD card", appliesWhen, topic: "pod-renew", steps });
  expect(added.status).toBe(201);
  const { id } = await readData(added);
  expect((await list()).find((rule) => rule.id === id)).toMatchObject({ topic: "pod-renew", steps });
  const search = await post("/api/resolutions", { action: "find", issue: "I want to renew my PoD card, no PoD card is found" });
  const { rules } = await readData(search);
  expect(rules.textMatches.map((match) => match.rule.id)).not.toContain(id);
  expect(rules.checked.map((rule) => rule.id)).toContain(id);
});

it("refuses a save whose quoted reply differs from the description", async () => {
  const steps = [{ summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "We could not locate a card.", replySource: "quoted" }];
  const response = await post("/api/rules", { action: "add", title: "Bad", appliesWhen: 'Say "We couldn\'t find a PoD card."', topic: "pod-renew", steps });
  expect(response.status).toBe(400);
  expect((await readError(response)).error).toMatch(/quoted reply was changed/);
});

it("refuses steps with an unknown field or no topic", async () => {
  const bad = [{ summary: "x", when: [{ kind: "equals", field: "pod.colour", value: "red" }], reply: "x", replySource: "drafted" }];
  expect((await readError(await post("/api/rules", { action: "add", title: "Bad", appliesWhen: "x", topic: "any", steps: bad }))).error)
    .toBe("Translate the rule again before saving.");
  const good = [{ summary: "x", when: [], reply: "x", replySource: "drafted" }];
  expect((await readError(await post("/api/rules", { action: "add", title: "Bad", appliesWhen: "x", steps: good }))).error)
    .toBe("Choose what this rule handles.");
});
