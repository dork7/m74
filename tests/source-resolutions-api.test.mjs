import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { inputLimits } from "../src/limits.ts";
import { importReasons } from "../src/server/resolution-import.ts";
import { readData, readError } from "./api-helpers.mjs";

// Synthetic text only: an invented Emirates ID and invented resolutions.
const inventedEmiratesId = "784-0000-0000000-0";
const route = "/api/source-resolutions";

let directory;
let portal;
let base;
let cookie;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "source-resolutions-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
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

const list = async () => (await readData(await fetch(`${base}${route}`, { headers: { Cookie: cookie } }))).resolutions;

const pasted = [
  `Issue type: Renew permit\nWhen: the permit has expired for Emirates ID ${inventedEmiratesId}\nCheck: permit status\nOutcome: Reply to the customer\nExplanation: The customer can apply again online once the earlier request is closed.`,
  "Hello, thank you",
  "The permit download works again after clearing the browser cache and signing in.",
].join("\n\n");

it("refuses signed-out reads and writes", async () => {
  expect((await readError(await fetch(`${base}${route}`))).error).toBe("Sign in to use Agent workspace.");
  const refused = await post(route, { action: "preview", text: pasted }, false);
  expect(refused.status).toBe(401);
  expect((await readError(refused)).error).toBe("Sign in to use Agent workspace.");
});

it("previews masked entries with their status and stores nothing", async () => {
  const preview = await readData(await post(route, { action: "preview", text: pasted }));
  expect(preview.counts).toMatchObject({ toSave: 2, skipped: 1, flagged: 1 });
  expect(preview.entries[0].text).toContain("[EMIRATES_ID]");
  expect(JSON.stringify(preview)).not.toContain(inventedEmiratesId);
  expect(preview.entries[1]).toMatchObject({ status: "skipped", reason: importReasons.empty });
  expect(await list()).toEqual([]);
});

it("refuses an over-limit or empty paste with a fixed message", async () => {
  const message = `Paste resolutions (up to ${inputLimits.resolutionImport.toLocaleString("en")} characters).`;
  const tooLong = await post(route, { action: "preview", text: "a".repeat(inputLimits.resolutionImport + 1) });
  expect(tooLong.status).toBe(400);
  expect((await readError(tooLong)).error).toBe(message);
  expect((await readError(await post(route, { action: "save", text: "  " }))).error).toBe(message);
  expect(await list()).toEqual([]);
});

it("saves the server's masked preview, attributed to the signed-in account, then deactivates with attribution", async () => {
  // Entries sent by the browser are ignored: the server previews the text again and stores only its masked result.
  const saved = await post(route, { action: "save", text: pasted, excluded: [], entries: [{ text: inventedEmiratesId }] });
  expect(saved.status).toBe(201);
  expect((await readData(saved)).ids).toEqual(["SRC-0001", "SRC-0002"]);
  const [download, permit] = await list();
  expect(permit).toMatchObject({ id: "SRC-0001", active: true, createdBy: "Administrator (Admin)", fields: { issueType: "Renew permit" } });
  expect(permit.text).toContain("[EMIRATES_ID]");
  expect(JSON.stringify([download, permit])).not.toContain(inventedEmiratesId);

  // The same paste again: everything is now a duplicate, so nothing is marked to save.
  expect((await readError(await post(route, { action: "save", text: pasted }))).error).toBe("No resolutions are marked to save.");

  expect((await readData(await post(route, { action: "deactivate", id: "SRC-0002" }))).id).toBe("SRC-0002");
  expect((await list())[0]).toMatchObject({ id: "SRC-0002", active: false, deactivatedBy: "Administrator (Admin)" });
  expect((await readError(await post(route, { action: "deactivate", id: "SRC-0002" }))).error).toBe("Source resolution unavailable or already inactive.");
  expect((await readError(await post(route, { action: "deactivate", id: "RES-0001" }))).error).toBe("Invalid source resolution ID.");
});

it("saves only the entries the agent kept ticked", async () => {
  const text = "Ask the customer to upload a clear copy of the medical report.\n\nThe parking card replacement is issued once the old card is reported lost.";
  expect((await readError(await post(route, { action: "save", text, excluded: [5] }))).error).toBe("Choose valid entries to leave out.");
  const { ids } = await readData(await post(route, { action: "save", text, excluded: [0] }));
  expect(ids).toEqual(["SRC-0003"]);
  expect((await list())[0].text).toBe("The parking card replacement is issued once the old card is reported lost.");
  expect((await readError(await post(route, { action: "remove" }))).error).toBe("Invalid source resolution action.");
});
