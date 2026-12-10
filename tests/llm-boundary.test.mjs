// Audits what reaches a language model: runs every model path through the real API with a fake
// Ollama that records each request, and a fake permit service returning marker values.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { checkRule } from "../src/server/ollama-local.mjs";
import { readData } from "./api-helpers.mjs";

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
    if (request.url === "/api/chat" && payload.format?.properties?.steps) {
      return json({ message: { content: JSON.stringify({ topic: "pod-renew", unsupported: [],
        steps: [{ summary: "No card", conditions: [{ kind: "found", field: "pod", value: "false" }], reply: "No card.", quoted: true }] }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.description) {
      return json({ message: { content: JSON.stringify({ description: `You are a support agent. If isEditable is false for ${raw.emiratesId}, explain that modification is unavailable.` }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.decision) {
      if (payload.messages[0].content.includes("Title: Renewal denial test")) {
        return json({ message: { content: JSON.stringify({ decision: "skip", reason: "The PoD card is still valid, so renewal is not eligible yet.", response: "" }) } });
      }
      if (payload.messages[0].content.includes("Title: False expiry test")) {
        return json({ message: { content: JSON.stringify({ decision: "respond", reason: "isEditable is false.", response: "This permit expired, so it cannot be modified." }) } });
      }
      if (payload.messages[0].content.includes("Title: Missing date test")) {
        return json({ message: { content: JSON.stringify({ decision: "respond", reason: "isEditable is false and the permit expired.", response: "This permit can't be modified at this time." }) } });
      }
      if (payload.messages[0].content.includes("Title: Permit modification")) {
        return json({ message: { content: JSON.stringify({ decision: "respond", reason: `isEditable is false for ${raw.emiratesId} and expiryDate is 2025/01/31.`,
          response: `The permit for ${raw.emiratesId} cannot be modified. It expired on 2025/01/31.` }) } });
      }
      return json({ message: { content: JSON.stringify({ decision: "respond", reason: "expiryDate 2025/01/31 is before today.", response: "Your PoD card has expired." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.reason && !payload.format?.properties?.decision &&
        payload.messages[0].content.includes("Title: Renewal denial test")) {
      return json({ message: { content: JSON.stringify({ reason: "The PoD card is still valid until 2027/12/31.", response: "Renewal is not available yet. The card expires on 2027/12/31." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.reason && !payload.format?.properties?.decision &&
        payload.messages[0].content.includes("Title: Missing date test")) {
      return json({ message: { content: JSON.stringify({ reason: "The permit expired on 2025/01/01.", response: "This permit expired on 2025/01/01, so it cannot be modified." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.fits) {
      return json({ message: { content: JSON.stringify({ fits: "no", reason: "Different problem; the customer gave 050 123 4567." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.suggestion) {
      return json({ message: { content: JSON.stringify({ suggestion: "We called you on [PHONE]." }) } });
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
      return json({ success: true, data: { zhoApplicationId, beneficiaryEmiratesId: permitMarkers[2], beneficiaryFullNameEn: permitMarkers[0], isEditable: false, expiryDate: "2025/01/31" } });
    }
    if (url.pathname.endsWith("getPODDetails")) return json({ success: true, data: { podCardNo: permitMarkers[1] } });
    if (url.pathname.endsWith("platecombination")) return json({ success: true, data: { ownerEnglishName: "VEHICLE-OWNER-MARKER", chassisNumber: "CHASSIS-MARKER" } });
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

it("sends full rule data except attachments while masking other local model traffic", async () => {
  const issue = `Dear Team, Incident created from Case: CD0878112 - unable to add my Dubai vehicle plate to the parking permit. `
    + `EID ${raw.emiratesId}, plate ${raw.plate}, call ${raw.phone} or ${raw.email}. Application PSMCD-000000001, old application ppod 000000007. `
    + `Vehicle: {"trafficNumber": "1000000009", "plateNumber": "98765", "plateColorCode": 1, "plateSourceCode": 1, "plateKindCode": 1}`;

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
  expect(lookup.vehicles[0].registration.data.data.ownerEnglishName).toBe("VEHICLE-OWNER-MARKER");
  expect(lookup.applications.map(({ applicationId, source }) => [applicationId, source]))
    .toEqual([["PSMCD-000000001", "pattern"], ["PPOD-000000007", "ai"]]);
  // The rule check keeps customer fields, including Emirates IDs, while the server removes attachments.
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
  // The AI fit check of a saved resolution: the issue is masked, and the reason comes back masked.
  const fit = await readData(await post("/api/resolutions", { action: "checkFit", issue, id }));
  expect(fit).toEqual({ id, fits: "no", reason: "Different problem; the customer gave [PHONE].", model: "qwen2.5:14b" });

  const embeds = modelRequests.filter((request) => request.path === "/api/embed");
  const chats = modelRequests.filter((request) => request.path === "/api/chat");
  // Resolutions: save, second search, edit (the first search runs on an empty store, so nothing is embedded).
  // Rules: saving the rule, and the rule match query of each search.
  expect(embeds.length).toBe(6);
  // explain summary, suggested wording, application ID check, rule AI check, customer chat, AI fit check
  expect(chats.map((request) => JSON.parse(request.body).model)).toEqual(["qwen2.5:14b", "qwen2.5:14b", "qwen2.5:14b", "qwen2.5:14b", "qwen2.5:0.5b", "qwen2.5:14b"]);
  expect(JSON.parse(chats[5].body).messages.at(-1).content).toContain("[EMIRATES_ID]");

  const otherTraffic = modelRequests.filter((request) => request !== chats[3]).map((request) => request.body).join("\n");
  for (const value of [...Object.values(raw), "12345", "0501234567", ...permitMarkers, "ATTACHMENT-MARKER", "QVRUQUNITUVOVC1NQVJLRVI=",
    "98765", "1000000009", "VEHICLE-OWNER-MARKER", "CHASSIS-MARKER"]) {
    expect(otherTraffic, `other model traffic contains ${value}`).not.toContain(value);
  }
  const rulePrompt = chats[3].body;
  expect(JSON.parse(rulePrompt).messages[0].content).toContain("Rule instructions:\nTitle: Expired PoD card");
  expect(JSON.parse(rulePrompt).messages[1].content).toContain("Customer issue:");
  for (const value of [raw.plate, raw.phone, raw.email, raw.emiratesId, permitMarkers[0], permitMarkers[1], permitMarkers[2], "98765", "1000000009"]) {
    expect(rulePrompt, `rule model traffic includes ${value}`).toContain(value);
  }
  for (const value of ["ATTACHMENT-MARKER", "QVRUQUNITUVOVC1NQVJLRVI="]) {
    expect(rulePrompt, `rule model traffic contains ${value}`).not.toContain(value);
  }
  expect(otherTraffic).toContain("[PLATE]");
  // Case numbers are kept by design (ADR 0001), so they do reach the summary model.
  expect(chats[0].body).toContain("CD0878112");
  // The rule's AI check gets the fields a rule needs, from both chosen sources.
  expect(chats[3].body).toContain("2025/01/31");
  expect(chats[3].body).toContain("2026/01/01");
  // Suggested wording gets the draft with every identifier masked.
  expect(JSON.parse(chats[1].body).messages.at(-1).content)
    .toBe("Draft:\nCalled [PHONE] and emailed [EMAIL] about [EMIRATES_ID] ([EMIRATES_ID]), plate [PLATE].");
});

it("tests an unsaved permit rule using the Emirates ID in the issue without storing the result", async () => {
  const before = await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }));
  const start = modelRequests.length;
  const response = await post("/api/rules", {
    action: "test", title: "Permit modification", issue: `I want to modify my permit. Emirates ID ${raw.emiratesId}.`,
    appliesWhen: "If isEditable is false, say modification is unavailable. If expiryDate has passed, include the date.",
    aiData: ["permit"],
  });
  expect(response.status).toBe(200);
  const result = await readData(response);
  expect(result).toMatchObject({ ruleId: "draft", applies: "yes", records: 1,
    reason: `isEditable is false for ${raw.emiratesId} and expiryDate is 2025/01/31.`,
    response: `The permit for ${raw.emiratesId} cannot be modified. It expired on 2025/01/31.` });
  const after = await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }));
  expect(after.rules).toEqual(before.rules);
  const prompt = modelRequests.slice(start).map((request) => JSON.parse(request.body).messages.at(-1).content).join("\n");
  expect(prompt).toContain('"isEditable":false');
  expect(prompt).toContain('"expiryDate":"2025/01/31"');
  expect(prompt).toContain('"zhoApplicationId":"Z-1"');
  expect(prompt).toContain(permitMarkers[0]);
  expect(prompt).toContain(permitMarkers[2]);
  expect(prompt).toContain(raw.emiratesId);
});

it("rephrases a draft rule as an agent prompt without saving it", async () => {
  const before = await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }));
  const start = modelRequests.length;
  const draft = `When isEditable is false for ${raw.emiratesId}, explain that modification is unavailable.`;
  const response = await post("/api/rules", { action: "rephraseDescription", description: draft });
  expect(response.status).toBe(200);
  expect(await readData(response)).toEqual({ description: `You are a support agent. If isEditable is false for ${raw.emiratesId}, explain that modification is unavailable.`, model: "qwen2.5:14b" });
  const prompt = modelRequests.slice(start).find((request) => request.path === "/api/chat");
  expect(JSON.parse(prompt.body).messages).toEqual([
    expect.objectContaining({ role: "system", content: expect.stringContaining("system prompt") }),
    { role: "user", content: `Draft rule description:\n${draft}` },
  ]);
  const after = await readData(await fetch(`${base}/api/rules`, { headers: { Cookie: cookie } }));
  expect(after.rules).toEqual(before.rules);
});

it("recovers a denial branch and rejects an unsupported expiry claim", async () => {
  const denial = await checkRule({ title: "Renewal denial test", appliesWhen: "If the card is still valid, tell the customer renewal is not eligible yet.", message: "" },
    "I want to renew my PoD card.", 'PoD card:\n{"expiryDate":"2027/12/31"}', new Date("2026-12-08T00:00:00Z"));
  expect(denial).toMatchObject({ applies: "yes", response: "Renewal is not available yet. The card expires on 2027/12/31." });
  const unsupported = await checkRule({ title: "False expiry test", appliesWhen: "If isEditable is false, explain that modification is unavailable.", message: "" },
    "I want to modify my permit.", 'Permit:\n{"isEditable":false,"expiryDate":"2027/12/31"}', new Date("2026-12-08T00:00:00Z"));
  expect(unsupported).toMatchObject({ applies: "unclear", response: "" });
  const completed = await checkRule({ title: "Missing date test", appliesWhen: 'If isEditable=false, stop. If expiryDate is before today, use exactly: "This permit expired on [permit expiryDate]."', message: "" },
    "I want to modify my permit.", 'Permit:\n{"isEditable":false,"expiryDate":"2025/01/01"}', new Date("2026-12-08T00:00:00Z"));
  expect(completed).toMatchObject({ applies: "yes", response: "This permit expired on 2025/01/01, so it cannot be modified." });
  const exact = await checkRule({ title: "Missing date test", appliesWhen: 'If isEditable=false, stop. If expiryDate is before today, use exactly: "This permit expired on [permit expiryDate]."', message: "" },
    "I want to modify my permit.", 'Application X:\n{"isEditable":false,"expiryDate":"2025/01/01"}', new Date("2026-12-08T00:00:00Z"));
  expect(exact).toMatchObject({ applies: "yes", response: "This permit expired on 2025/01/01." });
});

it("sends only masked rule text and field names when translating a rule", async () => {
  modelRequests.length = 0;
  const response = await post("/api/rules", { action: "translate", title: "PoD check",
    appliesWhen: `If no card is found for ${raw.emiratesId} or ${raw.phone} or ${raw.email}, say "No card."` });
  expect(response.status).toBe(200);
  expect((await readData(response)).steps).toHaveLength(1);
  const sent = modelRequests.map((request) => request.body).join("\n");
  for (const value of [...Object.values(raw), ...permitMarkers]) expect(sent).not.toContain(value);
  expect(sent).toContain("pod.expiryDate");
});
