import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory;
let server;
let base;
let cookie = "";

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "resolution-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", "9"); // Nothing listens here, so the API runs in keyword-only mode.
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", "initial-test-password");
  const middlewares = [];
  server = createServer((request, response) => {
    middlewares[0](request, response, () => response.writeHead(404).end());
  });
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: server,
  });
  await ready;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
  const signIn = await fetch(`${base}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base },
    body: JSON.stringify({ action: "signIn", username: "Admin", password: "initial-test-password" }),
  });
  cookie = signIn.headers.get("set-cookie").split(";")[0];
  await fetch(`${base}/api/auth`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie },
    body: JSON.stringify({ action: "changePassword", currentPassword: "initial-test-password", newPassword: "changed-test-password" }),
  });
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(payload, headers = {}) {
  return fetch(`${base}/api/resolutions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie, ...headers },
    body: JSON.stringify(payload),
  });
}

const issue = "Incident created from Case: CD0878112 - unable to add my Dubai vehicle plate number to the parking permit application. plate : S-90569-DUBAI";

it("saves an issue, finds it again, lists it, and deactivates it", async () => {
  const empty = await readData(await post({ action: "find", issue }));
  expect(empty.outcome).toBe("NOT_FOUND");
  expect(empty.redactions).toEqual([{ kind: "plates", value: "S-90569-DUBAI", token: "[PLATE]", count: 1 }]);

  const added = await post({ action: "add", issue, resolution: "Dubai vehicles are not allowed by the business rules.", service: "POD Parking Permit", incident: "inc33234" });
  expect(added.status).toBe(201);
  const { id, embedded } = await readData(added);
  expect(id).toBe("RES-0001");
  expect(embedded).toBe(false);

  const found = await readData(await post({ action: "find", issue: "Cannot add a Dubai vehicle plate to my parking permit" }));
  expect(found).toMatchObject({ outcome: "SUGGESTED", mode: "KEYWORD_ONLY", suggestion: { id, sourceCase: "CD0878112", incident: "INC33234" } });

  const listed = await readData(await fetch(`${base}/api/resolutions`, { headers: { Cookie: cookie } }));
  expect(listed.issues[0].createdBy).toBe("Administrator (Admin)");
  expect(listed.services).toEqual(["POD Parking Permit"]);
  expect(listed.issues[0].issue).not.toContain("S-90569");
  expect(listed.issues[0].issue).toContain("CD0878112");

  const edited = await post({ action: "edit", id, resolution: "Dubai vehicles are not allowed; suggest registering in another emirate." });
  expect(edited.status).toBe(200);
  expect((await readData(edited)).updatedAt).toEqual(expect.any(String));
  const afterEdit = await readData(await fetch(`${base}/api/resolutions`, { headers: { Cookie: cookie } }));
  expect(afterEdit.issues[0].updatedBy).toBe("Administrator (Admin)");
  expect(afterEdit.issues[0].resolution).toBe("Dubai vehicles are not allowed; suggest registering in another emirate.");
  expect((await post({ action: "edit", id, resolution: "" })).status).toBe(400);
  expect((await post({ action: "edit", id: "RES-9999", resolution: "x" })).status).toBe(404);

  expect((await post({ action: "deactivate", id })).status).toBe(200);
  expect((await post({ action: "edit", id, resolution: "x" })).status).toBe(404);
  const afterDeactivate = await readData(await fetch(`${base}/api/resolutions`, { headers: { Cookie: cookie } }));
  expect(afterDeactivate.issues[0]).toMatchObject({ active: false, deactivatedBy: "Administrator (Admin)" });
  expect((await post({ action: "deactivate", id })).status).toBe(404);
  expect((await readData(await post({ action: "find", issue }))).references).toEqual([]);
});

it("wraps every response in the { success, data } / { success: false, error } envelope", async () => {
  const ok = await (await post({ action: "find", issue: "Payment failed" })).json();
  expect(ok).toMatchObject({ success: true, data: { outcome: expect.any(String) } });
  expect(ok).not.toHaveProperty("error");
  const failed = await (await post({ action: "find", issue: " " })).json();
  expect(failed).toEqual({ success: false, error: expect.stringContaining("Paste the customer issue") });
});

it("rejects invalid input, other origins, and oversized bodies", async () => {
  expect((await post({ action: "find", issue: "   " })).status).toBe(400);
  expect((await post({ action: "find", issue: "x".repeat(4001) })).status).toBe(400);
  expect((await post({ action: "add", issue, resolution: "" })).status).toBe(400);
  expect((await post({ action: "add", issue, resolution: "ok", sourceCase: "not a case" })).status).toBe(400);
  const badIncident = await post({ action: "add", issue, resolution: "ok", incident: "INC12" });
  expect(badIncident.status).toBe(400);
  expect((await badIncident.json()).error).toContain("INC33234");
  expect((await post({ action: "explain", issue, referenceIds: ["RES-1"] })).status).toBe(400);
  expect((await post({ action: "deactivate", id: "DEMO-RULE-01" })).status).toBe(400);
  expect((await post({ action: "unknown", issue })).status).toBe(400);
  expect((await post({ action: "find", issue }, { Origin: "http://evil.example" })).status).toBe(403);
  expect((await post({ action: "find", issue: "x".repeat(17000) })).status).toBe(413);
});

it("reports an unavailable AI summary without failing the lookup", async () => {
  await post({ action: "add", issue, resolution: "Dubai vehicles are not allowed." });
  const response = await post({ action: "explain", issue, referenceIds: ["RES-0002"] });
  expect(response.status).toBe(503);
  expect((await readError(response)).error).toContain("references and evidence above still apply");
});

it("validates the AI fit check, and reports it unavailable without a local model", async () => {
  const { id } = await readData(await post({ action: "add", issue, resolution: "Dubai vehicles are not allowed." }));
  expect((await post({ action: "checkFit", issue, id: "RES-1" })).status).toBe(400);
  expect((await post({ action: "checkFit", issue: "", id })).status).toBe(400);
  expect((await post({ action: "checkFit", issue, id: "RES-9999" })).status).toBe(404);
  const response = await post({ action: "checkFit", issue, id });
  expect(response.status).toBe(503);
  expect((await readError(response)).error).toBe("The AI check is unavailable.");
});
