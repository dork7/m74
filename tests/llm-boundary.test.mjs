// Audits what reaches a language model: runs every model path through the real API with a fake
// Ollama that records each request, and a fake permit service returning marker values.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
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
    if (request.url === "/api/chat" && payload.format?.properties?.claim) {
      return json({ message: { content: JSON.stringify({ claim: "The permit is expired.", claimAbout: "permit", verdict: "supports", summary: "R1 expired; customer gave 050 123 4567.",
        findings: [{ record: "R1", field: "expiryDate", value: "2025/01/31", meaning: "Expired." }] }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.bestId) {
      return json({ message: { content: JSON.stringify({ issueProblem: "Renewal fails; customer gave 050 123 4567.", bestId: "none", analysis: "None fit; customer gave 050 123 4567.", needed: "A renewal resolution." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.fits) {
      return json({ message: { content: JSON.stringify({ fits: "no", reason: "Different problem; the customer gave 050 123 4567." }) } });
    }
    if (request.url === "/api/chat" && payload.format?.properties?.problem) {
      return json({ message: { content: JSON.stringify({ problem: "Customer can't renew; they gave 050 123 4567." }) } });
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

it("masks Source resolution identification and fit-check model traffic", async () => {
  const issue = `Unable to renew permit for ${raw.emiratesId}; call ${raw.phone} or ${raw.email}.`;
  const source = `Issue type: Permit renewal\nWhen: The customer cannot renew a permit\nCheck: permit status is expired\nOutcome: Ask the customer to renew\nExplanation: Call ${raw.phone} regarding ${raw.emiratesId}.`;
  const preview = await readData(await post("/api/source-resolutions", { action: "preview", text: source }));
  expect(preview.entries.length).toBeGreaterThan(0);
  const saved = await readData(await post("/api/source-resolutions", { action: "save", text: source, excluded: [] }));
  const start = modelRequests.length;
  const found = await readData(await post("/api/identify", { action: "find", issue }));
  expect(found.candidates[0].id).toBe(saved.ids[0]);
  const verdict = await readData(await post("/api/identify", { action: "checkFit", issue, id: saved.ids[0] }));
  expect(verdict.reason).toContain("[PHONE]");
  const analysis = await readData(await post("/api/identify", { action: "analyze", issue,
    verdicts: [{ id: saved.ids[0], fits: verdict.fits, reason: `Mentions ${raw.emiratesId}.` }] }));
  expect(analysis.analysis).toBe("None fit; customer gave [PHONE].");
  expect(analysis.bestId).toBeNull();
  const traffic = modelRequests.slice(start).map((entry) => entry.body).join("\n");
  for (const value of [raw.emiratesId, raw.phone, raw.email, ...permitMarkers]) expect(traffic).not.toContain(value);
  expect(traffic).toContain("[EMIRATES_ID]");
  expect(traffic).toContain("[PHONE]");
});

it("masks Source resolution simplify traffic and stored problems", async () => {
  const source = `Renew the permit for ${raw.emiratesId}; call ${raw.phone} or ${raw.email}.`;
  const start = modelRequests.length;
  const simplified = await readData(await post("/api/source-resolutions", { action: "simplify", text: source }));
  expect(simplified.matchText).toBe("Customer can't renew; they gave [PHONE].");
  const saved = await readData(await post("/api/source-resolutions", { action: "save", text: source, excluded: [],
    matchTexts: { 0: `Customer ${raw.emiratesId} can't renew.` } }));
  const stored = await readData(await post("/api/source-resolutions", { action: "simplifySaved", id: saved.ids[0] }));
  expect(stored.matchText).toBe("Customer can't renew; they gave [PHONE].");
  const traffic = modelRequests.slice(start).map((entry) => entry.body).join("\n");
  for (const value of [raw.emiratesId, raw.phone, raw.email, ...permitMarkers]) expect(traffic).not.toContain(value);
  expect(traffic).toContain("[EMIRATES_ID]");
});

it("masks agent-typed problems before they are stored", async () => {
  const source = "Renew the parking permit online through the TAMM app.";
  const saved = await readData(await post("/api/source-resolutions", { action: "save", text: source, excluded: [],
    matchTexts: { 0: `Customer ${raw.emiratesId} can't renew.` } }));
  const response = await fetch(`${base}/api/source-resolutions`, { headers: cookie ? { Cookie: cookie } : {} });
  const { resolutions } = await readData(response);
  const entry = resolutions.find((item) => item.id === saved.ids[0]);
  expect(entry.matchText).toBe("Customer [EMIRATES_ID] can't renew.");
});

it("minimizes customer records before the data check reaches the model", async () => {
  const saved = await readData(await post("/api/source-resolutions", { action: "save", text: "The parking permit is expired, so the customer must renew it before modifying.", excluded: [] }));
  const issue = `Can't modify permit for ${raw.emiratesId}, plate ${raw.plate}, call ${raw.phone} or ${raw.email}.`;
  const start = modelRequests.length;
  const result = await readData(await post("/api/identify", { action: "checkData", issue, id: saved.ids[0] }));
  expect(result.verdict).toBe("supports");
  expect(result.findings[0]).toMatchObject({ field: "expiryDate", value: "2025/01/31", confirmed: true });
  const traffic = modelRequests.slice(start).map((entry) => entry.body).join("\n");
  for (const value of [raw.emiratesId, raw.emiratesIdCompact, raw.phone, raw.email, ...permitMarkers, "VEHICLE-OWNER-MARKER", "CHASSIS-MARKER"]) {
    expect(traffic).not.toContain(value);
  }
  expect(traffic).toContain("2025/01/31 (before today)");
  expect(traffic).toContain("[PROVIDED]");
});
