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

it("validates rules: a title, a message, and a description or a condition with a valid field and value", async () => {
  const cases = [
    [{ message: "m", appliesWhen: "x" }, "title"],
    [{ title: "t", appliesWhen: "x" }, "message"],
    [{ title: "t", message: "m" }, "Describe when the rule applies"],
    [{ title: "t", message: "m", condition: { source: "bank", field: "x", operator: "equals", value: "1" } }, "Parking permit or PoD card"],
    [{ title: "t", message: "m", condition: { source: "pod", field: "expiry date!", operator: "isEmpty" } }, "field name"],
    [{ title: "t", message: "m", condition: { source: "pod", field: "expiryDate", operator: "before" } }, "compares"],
    [{ title: "t", message: "m", condition: { source: "pod", field: "expiryDate", operator: "equals" } }, "value to compare"],
    [{ title: "t", message: "m", condition: { source: "permit", field: "x", operator: "equals", value: "784-0000-0000000-0" } }, "can't be an Emirates ID"],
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
  const condition = { source: "pod", field: "expiryDate", operator: "dateBeforeToday", value: "ignored" };
  const second = await readData(await post("/api/rules", { action: "add", title: "Expired PoD card", message: "Renew the PoD card first.", condition }));

  const [expired, dubai] = await list();
  expect(dubai).toMatchObject({ id, createdBy: "Administrator (Admin)", active: true, condition: null });
  expect(dubai.appliesWhen).toContain("[PLATE]");
  expect(dubai.message).toContain("[PHONE]");
  // Operators that take no value don't store one.
  expect(expired.condition).toEqual({ source: "pod", field: "expiryDate", operator: "dateBeforeToday" });

  const edited = await readData(await post("/api/rules", { action: "edit", id: second.id, title: "Expired PoD card", message: "Renew it.", condition }));
  expect(edited).toMatchObject({ message: "Renew it.", updatedBy: "Administrator (Admin)" });
  expect((await post("/api/rules", { action: "deactivate", id: second.id })).status).toBe(200);
  expect((await post("/api/rules", { action: "edit", id: second.id, title: "x", message: "y", condition })).status).toBe(404);
  expect((await post("/api/rules", { action: "deactivate", id: "RES-0001" })).status).toBe(400);

  expect((await post("/api/rules", { action: "add", title: "t", message: "m", appliesWhen: "x" }, false)).status).toBe(401);
  expect((await fetch(`${base}/api/rules`)).status).toBe(401);
});

it("returns matching rules with every search, and condition-only rules for the browser to check", async () => {
  await post("/api/rules", { action: "add", title: "Open request", message: "Your request is still being processed.",
    condition: { source: "permit", field: "isRequestOpen", operator: "equals", value: "true" } });
  const found = await readData(await post("/api/resolutions", {
    action: "find", issue: "Dear Team, I cannot add my Dubai registered vehicle plate to the parking permit.",
  }));
  expect(found.rules.textMatches.map((match) => match.rule.id)).toEqual(["RULE-0001"]);
  expect(found.rules.textMatches[0].sharedTerms).toEqual(expect.arrayContaining(["dubai", "plate"]));
  expect(found.rules.threshold).toBe(0.5);
  expect(found.rules.conditional.map((rule) => rule.title)).toEqual(["Open request"]);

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
