// Audits what reaches a language model: runs every model path through the real API with a fake
// Ollama that records each request, and a fake permit service returning marker values.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { statesDateOrTime } from "../src/server/date-sentences.ts";
import { readData, readError } from "./api-helpers.mjs";

const raw = {
  emiratesId: "784-0000-0000000-0", // invalid fixture
  emiratesIdCompact: "784000000000000",
  plate: "Dubai A 12345",
  phone: "050 123 4567",
  email: "sample.person@example.ae",
};
const permitMarkers = ["PERMIT-MARKER-NAME", "POD-MARKER-CARD", "784000000000009"];

let directory;
let portal;
let ollama;
let zho;
let base;
let cookie;
const modelRequests = [];

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

beforeAll(async () => {
  ollama = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    modelRequests.push({ path: request.url, body });
    const payload = JSON.parse(body);
    const json = (value) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (request.url === "/api/embed") return json({ embeddings: payload.input.map((text) => [1, text.length % 7, 0.5]) });
    if (request.url === "/api/chat" && payload.format?.properties?.applies) {
      return json({ message: { content: JSON.stringify({ applies: "yes", reason: "expiryDate 2025/01/31 is before today.", response: "Your PoD card has expired." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.suggestion) {
      return json({ message: { content: JSON.stringify({ suggestion: "We called you on [PHONE]." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.steps) {
      const invalid = payload.messages.at(-1).content.includes("Bad translation");
      const conditions = invalid ? [null] : [{ kind: "found", field: "pod", value: "false" }];
      return json({ message: { content: JSON.stringify({
        topic: "pod-renew", unsupported: [],
        steps: [{ summary: "No card", conditions, reply: "No card.", quoted: true }],
      }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.sentences?.items?.properties?.dated) {
      // The date check: this fake agrees with code.
      const sentences = payload.messages.at(-1).content.split("\n");
      return json({ message: { content: JSON.stringify({ sentences: sentences.map((text, index) => ({
        number: index + 1, dated: statesDateOrTime(text.replace(/^\d+\. /, "")) ? "yes" : "no", reason: "Fake judgement.",
      })) }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.sentences) {
      const sentences = payload.messages.at(-1).content.split("\n");
      return json({ message: { content: JSON.stringify({ sentences: sentences.map((text, index) => ({
        number: index + 1, conditions: /\bIf\b/.test(text) ? [{ words: "nothing is found", check: "PoD card found" }] : [],
      })) }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.applicationIds) {
      // The application ID check: one real ID in an unusual format, one invented ID, and a case number.
      return json({ message: { content: JSON.stringify({ applicationIds: ["ppod 000000007", "FAKE-123456789", "CD0878112"] }) } });
    }
    if (request.url === "/api/chat") {
      return json({ message: { content: payload.format ? JSON.stringify({ introduction: "guidance" }) : "Matches [RES-0001]." } });
    }
    response.writeHead(404).end();
  });
  zho = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    const json = (value) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(value));
    if (url.pathname.endsWith("getAuthToken")) return json({ token: "t" });
    if (url.pathname.endsWith("parkingPermitLandingPage")) {
      return json({ success: true, data: { data: [{ zhoApplicationId: "Z-1", referenceNumber: "R-1", beneficiaryEmiratesId: permitMarkers[2], beneficiaryFullNameEn: permitMarkers[0] }] } });
    }
    if (url.pathname.endsWith("getParkingPermitRequest")) {
      const zhoApplicationId = url.searchParams.get("zhoApplicationId");
      return json({ success: true, data: { zhoApplicationId, beneficiaryEmiratesId: permitMarkers[2], beneficiaryFullNameEn: permitMarkers[0] } });
    }
    if (url.pathname.endsWith("getPODDetails")) return json({ success: true, data: { podCardNo: permitMarkers[1] } });
    response.writeHead(404).end();
  });
  const [ollamaPort, zhoPort] = [await listen(ollama), await listen(zho)];

  directory = await mkdtemp(join(tmpdir(), "llm-boundary-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", String(ollamaPort));
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", `http://127.0.0.1:${zhoPort}/zho`);
  vi.stubEnv("TAMM_USERNAME", "portal");
  vi.stubEnv("TAMM_PASSWORD", "secret");
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal,
  });
  await ready;
  base = `http://127.0.0.1:${await listen(portal)}`;
  const signIn = await post("/api/auth", { action: "signIn", username: "Admin", password: "admin123" });
  cookie = signIn.headers.get("set-cookie").split(";")[0];
});

afterAll(async () => {
  for (const server of [portal, ollama, zho]) await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(path, payload) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...(cookie ? { Cookie: cookie } : {}) },
    body: JSON.stringify(payload),
  });
}

it("sends only masked text to local models, and never sends permit service data", async () => {
  const issue = `Dear Team, Incident created from Case: CD0878112 - unable to add my Dubai vehicle plate to the parking permit. `
    + `EID ${raw.emiratesId}, plate ${raw.plate}, call ${raw.phone} or ${raw.email}. Application PSMCD-000000001, old application ppod 000000007.`;

  // A rule written with raw identifiers: embedded for matching, masked first.
  expect((await post("/api/rules", { action: "add", title: `Plate ${raw.plate} rejected`,
    appliesWhen: `Dubai vehicle plate ${raw.plate} cannot be added for ${raw.emiratesId}`, message: `Call ${raw.phone} or ${raw.email}.` })).status).toBe(201);
  expect((await post("/api/resolutions", { action: "find", issue })).status).toBe(200);
  const { id } = await readData(await post("/api/resolutions", { action: "add", issue, resolution: `Dubai vehicles aren't allowed. Called ${raw.phone}.` }));
  expect((await post("/api/resolutions", { action: "find", issue: `Dubai plate rejected for ${raw.emiratesIdCompact}` })).status).toBe(200);
  expect((await post("/api/resolutions", { action: "explain", issue, referenceIds: [id] })).status).toBe(200);
  expect((await post("/api/resolutions", { action: "edit", id, resolution: `Not allowed. Email ${raw.email}.` })).status).toBe(200);
  // Suggested wording for a draft written with every kind of identifier.
  const draft = `Called ${raw.phone} and emailed ${raw.email} about ${raw.emiratesId} (${raw.emiratesIdCompact}), plate ${raw.plate}.`;
  expect((await post("/api/resolutions", { action: "suggestWording", text: draft })).status).toBe(200);
  const lookup = await readData(await post("/api/permits", { action: "lookupIssue", issue }));
  expect(lookup.lookups[0].result.permits).toHaveLength(1);
  expect(Object.keys(lookup.applications[0].result.pod)).toEqual([permitMarkers[2]]);
  expect(lookup.aiCheck).toBe("used");
  expect(lookup.applications.map(({ applicationId, source }) => [applicationId, source]))
    .toEqual([["PSMCD-000000001", "pattern"], ["PPOD-000000007", "ai"]]);
  // A rule's AI check, sent the full records the browser holds (as a careless client might): only minimized data reaches the model.
  const { id: aiRuleId } = await readData(await post("/api/rules", { action: "add", title: "Expired PoD card", message: "Renew the card first.", aiData: ["pod", "permit"] }));
  const records = [
    { source: "permit", label: "Application PSMCD-000000001", record: { ...lookup.applications[0].result.permit.details.data.data, expiryDate: "2025/01/31",
      medicalReportAttachment: { name: "ATTACHMENT-MARKER.pdf", base64: "QVRUQUNITUVOVC1NQVJLRVI=" }, requestorMobileNumber: raw.phone } },
    { source: "pod", label: `PoD card for ${permitMarkers[2]}`, record: { podCardNo: permitMarkers[1], fullNameEn: permitMarkers[0], expiryDate: "2026/01/01", email: raw.email } },
  ];
  const verdict = await readData(await post("/api/rules", { action: "check", issue, ruleId: aiRuleId, records }));
  expect(verdict).toMatchObject({ ruleId: aiRuleId, applies: "yes", response: "Your PoD card has expired.", model: "qwen2.5:14b" });
  const chat = await readData(await post("/api/chat", {
    message: `Can I get an accessible copy of a document? Sample ID ${raw.emiratesId}`,
    sessionId: crypto.randomUUID(), profileId: "DEMO-POD-01", provider: "ollama",
  }));
  expect(chat.providerStatus).toBe("used");

  const embeds = modelRequests.filter((request) => request.path === "/api/embed");
  const chats = modelRequests.filter((request) => request.path === "/api/chat");
  // Resolutions: save, second search, edit (the first search runs on an empty store, so nothing is embedded).
  // Rules: saving the rule, and the rule match query of each search.
  expect(embeds.length).toBe(6);
  // explain summary, suggested wording, application ID check, rule AI check, customer chat
  expect(chats.map((request) => JSON.parse(request.body).model)).toEqual(["qwen2.5:14b", "qwen2.5:14b", "qwen2.5:14b", "qwen2.5:14b", "qwen2.5:0.5b"]);

  const everything = modelRequests.map((request) => request.body).join("\n");
  for (const value of [...Object.values(raw), "12345", "0501234567", ...permitMarkers, "ATTACHMENT-MARKER", "QVRUQUNITUVOVC1NQVJLRVI="]) {
    expect(everything, `model traffic contains ${value}`).not.toContain(value);
  }
  expect(everything).toContain("[EMIRATES_ID");
  expect(everything).toContain("[PLATE]");
  // Case numbers are kept by design (ADR 0001), so they do reach the summary model.
  expect(chats[0].body).toContain("CD0878112");
  // The rule's AI check gets the fields a rule needs, from both chosen sources.
  expect(chats[3].body).toContain("2025/01/31");
  expect(chats[3].body).toContain("2026/01/01");
  // Suggested wording gets the draft with every identifier masked.
  expect(JSON.parse(chats[1].body).messages.at(-1).content)
    .toBe("Draft:\nCalled [PHONE] and emailed [EMAIL] about [EMIRATES_ID] ([EMIRATES_ID]), plate [PLATE].");
});

it("translates only masked rule text and the field catalogue, without saving anything", async () => {
  const list = async () => readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }));
  const previous = await list();
  const firstRequest = modelRequests.length;
  const response = await post("/api/rules", {
    action: "translate", title: `PoD check for ${raw.plate}`,
    appliesWhen: `If no card is found for ${raw.emiratesId} or ${raw.emiratesIdCompact}, call ${raw.phone} or email ${raw.email}. Say "No card."`,
    records: [{ source: "pod", label: permitMarkers[2], record: { podCardNo: permitMarkers[1] } }],
    issue: permitMarkers[0],
  });
  expect(response.status).toBe(200);
  expect(await readData(response)).toEqual({
    topic: "pod-renew", unsupported: [], dateQuestion: [], model: "qwen2.5:14b",
    steps: [{ summary: "No card", when: [{ kind: "found", source: "pod", value: false }], reply: "No card.", replySource: "quoted" }],
  });
  const sent = modelRequests.slice(firstRequest);
  expect(sent.map((request) => request.path)).toEqual(["/api/chat", "/api/chat", "/api/chat"]);
  for (const { body } of sent) {
    for (const value of [...Object.values(raw), ...permitMarkers]) expect(body).not.toContain(value);
  }
  const [dates, conditions, translation] = sent.map(({ body }) => JSON.parse(body).messages);
  // The date check is its own call: masked title and sentences, no field catalogue, no translation instructions.
  expect(dates[1].content).toBe('1. PoD check for [PLATE]\n2. If no card is found for [EMIRATES_ID] or [EMIRATES_ID], call [PHONE] or email [EMAIL].\n3. Say "No card."');
  expect(dates[0].content).toContain("depends on a date or a time");
  expect(dates[0].content).not.toContain("pod.expiryDate");
  expect(conditions[0].content).toContain("pod.expiryDate (date): PoD card expiry date");
  expect(conditions[1].content).toBe('1. If no card is found for [EMIRATES_ID] or [EMIRATES_ID], call [PHONE] or email [EMAIL].\n2. Say "No card."');
  const messages = translation;
  expect(messages[0].content).toContain("pod.expiryDate (date): PoD card expiry date");
  for (const example of [
    '{"kind":"found","field":"pod","value":"false"}',
    '{"kind":"equals","field":"permit.isRequestOpen","value":"true"}',
    '{"kind":"permitCount","value":"2"}',
    '{"kind":"atLeast","field":"permit.editCount","value":"2"}',
    '{"kind":"atLeast","field":"permit.editCount","value":"5"}',
    '{"kind":"atMost","field":"permit.editCount","value":"3"}',
  ]) expect(messages[0].content).toContain(example);
  // Date and time conditions are blocked for now: the model is told so and offered no date condition kind or check.
  expect(messages[0].content).toContain("Dates and times can't be checked");
  expect(messages[0].content).not.toContain("beforeToday");
  expect(JSON.stringify(JSON.parse(sent[1].body).format)).not.toContain("beforeToday");
  expect(JSON.stringify(JSON.parse(sent[0].body).format)).not.toContain("expiryDate");
  expect(messages[0].content).toContain('"reply":"Please apply for a PoD card.","quoted":false}');
  expect(messages[0].content).toContain(`"reply":"We couldn't find a PoD card.","quoted":true}`);
  expect(messages[1].content).toBe('Rule:\nPoD check for [PLATE]. If no card is found for [EMIRATES_ID] or [EMIRATES_ID], call [PHONE] or email [EMAIL]. Say "No card."');
  expect(await list()).toEqual(previous);
});

it("lists a rule with a date condition after only the masked date check, without translating it", async () => {
  const before = modelRequests.length;
  const appliesWhen = `If the PoD card of ${raw.emiratesId} expired more than 90 days ago, reply "Apply for a new card."`;
  const response = await post("/api/rules", { action: "translate", title: "PoD renewal", appliesWhen });
  expect(response.status).toBe(200);
  expect(await readData(response)).toEqual({
    topic: "any", steps: [], dateQuestion: [], model: "qwen2.5:14b",
    unsupported: ['If the PoD card of [EMIRATES_ID] expired more than 90 days ago, reply "Apply for a new card."'],
  });
  const sent = modelRequests.slice(before);
  expect(sent).toHaveLength(1);
  expect(JSON.parse(sent[0].body).format.properties.sentences.items.properties.dated).toBeTruthy();
  expect(sent[0].body).not.toContain(raw.emiratesId);
});

it("stores confirmed steps with identifiers masked, and sends only the masked date check on add or edit", async () => {
  const before = modelRequests.length;
  const draft = (reply) => ({
    title: "PoD check", appliesWhen: `If no card is found, say "${reply}"`, topic: "pod-renew",
    steps: [{ summary: `Lookup for ${raw.emiratesId}`, when: [{ kind: "found", source: "pod", value: false }], reply, replySource: "quoted" }],
  });
  const { id } = await readData(await post("/api/rules", { action: "add", ...draft(`Call ${raw.phone}.`) }));
  const result = await readData(await post("/api/rules", { action: "edit", id, ...draft(`Email ${raw.email}.`) }));
  expect(result.steps[0]).toMatchObject({ summary: "Lookup for [EMIRATES_ID]", reply: "Email [EMAIL]." });
  expect(result.dateCheck).toBe("not-dated");
  const sent = modelRequests.slice(before);
  expect(sent.map(({ body }) => Boolean(JSON.parse(body).format.properties.sentences.items.properties.dated))).toEqual([true, true]);
  for (const { body } of sent) for (const value of Object.values(raw)) expect(body).not.toContain(value);
});

it("saves a described reply that the model wrongly called quoted", async () => {
  const draft = { title: "PoD check", appliesWhen: "If nothing is found, tell the customer to apply." };
  const { topic, steps } = await readData(await post("/api/rules", { action: "translate", ...draft }));
  expect(steps).toMatchObject([{ reply: "No card.", replySource: "drafted" }]);
  expect((await post("/api/rules", { action: "add", ...draft, topic, steps })).status).toBe(201);
});

it("returns a fixed 502 for a malformed model translation", async () => {
  const response = await post("/api/rules", { action: "translate", title: "Bad translation", appliesWhen: "If no card is found, ask the customer to apply." });
  expect(response.status).toBe(502);
  expect(await readError(response)).toEqual({
    success: false,
    error: "The local AI's translation didn't fit the allowed checks. Try rewording the rule, then translate again.",
    code: "invalid-response",
  });
});

it("keeps failed records out of legacy model requests and still sends confirmed no-card results", async () => {
  const { id } = await readData(await post("/api/rules", { action: "add", title: "PoD check", message: "Check for a card.", aiData: ["pod"] }));
  const failed = { source: "pod", status: "failed", code: "timeout", label: "FAILED-LOOKUP-LABEL", record: { expiryDate: "FAILED-LOOKUP-VALUE" } };
  const missing = { source: "pod", status: "not-found", label: `PoD card for ${permitMarkers[2]}`, record: { found: false } };
  const input = { action: "check", issue: "I need a PoD card.", ruleId: id };
  const before = modelRequests.length;
  expect((await post("/api/rules", { ...input, records: [failed] })).status).toBe(400);
  expect(modelRequests).toHaveLength(before);
  expect((await post("/api/rules", { ...input, records: [failed, missing] })).status).toBe(200);
  expect(modelRequests).toHaveLength(before + 1);
  const sent = JSON.parse(modelRequests.at(-1).body).messages.at(-1).content;
  expect(sent).toContain('{"found":false}');
  expect(sent).not.toContain("FAILED-LOOKUP");
  expect(sent).not.toContain(permitMarkers[2]);
});
