// Suggested wording through the real API, with a fake local Ollama whose reply each test sets.
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory;
let portal;
let ollama;
let base;
let cookie;
let modelReply;
const modelRequests = [];

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

beforeAll(async () => {
  ollama = createServer(async (request, response) => {
    let body = "";
    for await (const chunk of request) body += chunk;
    modelRequests.push(JSON.parse(body));
    if (modelReply === null) return void response.writeHead(404).end();
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ message: { content: JSON.stringify({ suggestion: modelReply }) } }));
  });
  directory = await mkdtemp(join(tmpdir(), "suggest-wording-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", String(await listen(ollama)));
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal,
  });
  await ready;
  base = `http://127.0.0.1:${await listen(portal)}`;
  const signIn = await post({ action: "signIn", username: "Admin", password: "admin123" }, "/api/auth");
  cookie = signIn.headers.get("set-cookie").split(";")[0];
});

beforeEach(() => {
  modelRequests.length = 0;
});

afterAll(async () => {
  for (const server of [portal, ollama]) await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(payload, path = "/api/resolutions", headers = {}) {
  return fetch(`${base}${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...(cookie ? { Cookie: cookie } : {}), ...headers },
    body: JSON.stringify(payload),
  });
}

const draft = "Dear Customer, kindly be informed that the customer's request PPOD-202504681 was renewed on 15/04/2025 and the fee of AED35000 was paid. Called 0501234567.";

it("returns suggested wording with its remaining warnings, from the masked draft only", async () => {
  modelReply = "Your request PPOD-202504681 was renewed on 15 April 2025, and the fee of AED 35,000 has been paid. We called you on [PHONE]. Kindly check the app.";
  const response = await post({ action: "suggestWording", text: draft });
  expect(response.status).toBe(200);
  const result = await readData(response);
  expect(result).toMatchObject({ suggestion: modelReply, model: "qwen2.5:14b" });
  expect(result.warnings.map((warning) => warning.rule)).toEqual(["formalPhrase"]);

  const sent = modelRequests[0].messages.at(-1).content;
  expect(sent).toContain("[PHONE]");
  expect(sent).not.toContain("0501234567");
  expect(sent).toContain("PPOD-202504681");
  expect(modelRequests[0].messages[0].content).toContain("British English");
});

it("refuses a suggestion that adds a date, reference or amount the draft doesn't have", async () => {
  for (const invented of [
    "Your request PPOD-202504681 was renewed on 16 April 2025.",
    "Your request PPOD-202504999 was renewed.",
    "Your fee of AED 3,500 was paid.",
    "Apply online: https://www.tamm.abudhabi/other",
    "We called you on [EMAIL].",
  ]) {
    modelReply = invented;
    const response = await post({ action: "suggestWording", text: draft });
    expect(response.status, invented).toBe(422);
    expect(await readError(response)).toMatchObject({ code: "suggestion-added-details", error: expect.stringContaining("added details") });
  }
});

it("masks identifiers the model writes into a suggestion", async () => {
  modelReply = "We called you on [PHONE]. Your Emirates ID is 784-1990-1234567-1.";
  const response = await post({ action: "suggestWording", text: "Called 0501234567 about Emirates ID 784-1990-1234567-1." });
  expect((await readData(response)).suggestion).toBe("We called you on [PHONE]. Your Emirates ID is [EMIRATES_ID].");
});

it("explains when the local model is unavailable, with a fixed message", async () => {
  modelReply = null;
  const response = await post({ action: "suggestWording", text: draft });
  expect(response.status).toBe(503);
  expect(await readError(response)).toMatchObject({ code: "wording-unavailable", error: expect.stringContaining("Fix buttons still work") });
});

it("rejects an empty or over-long draft and a signed-out request without calling the model", async () => {
  expect((await post({ action: "suggestWording", text: "  " })).status).toBe(400);
  expect((await post({ action: "suggestWording", text: "x".repeat(2001) })).status).toBe(400);
  expect((await post({ action: "suggestWording", text: draft }, "/api/resolutions", { Cookie: "" })).status).toBe(401);
  expect(modelRequests).toHaveLength(0);
});
