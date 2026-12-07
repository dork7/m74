import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";

let directory;
let server;
let base;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "resolution-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", "9"); // Nothing listens here, so the API runs in keyword-only mode.
  const middlewares = [];
  server = createServer((request, response) => {
    middlewares[0](request, response, () => response.writeHead(404).end());
  });
  installLocalApi({ config: { root: directory }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: server });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function post(payload, headers = {}) {
  return fetch(`${base}/api/resolutions`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: base, ...headers },
    body: JSON.stringify(payload),
  });
}

const issue = "Incident created from Case: CD0878112 - unable to add my Dubai vehicle plate number to the parking permit application. plate : S-90569-DUBAI";

it("saves an issue, finds it again, lists it, and deactivates it", async () => {
  const empty = await (await post({ action: "find", issue })).json();
  expect(empty.outcome).toBe("NOT_FOUND");

  const added = await post({ action: "add", issue, resolution: "Dubai vehicles are not allowed by the business rules.", service: "POD Parking Permit" });
  expect(added.status).toBe(201);
  const { id, embedded } = await added.json();
  expect(id).toBe("RES-0001");
  expect(embedded).toBe(false);

  const found = await (await post({ action: "find", issue: "Cannot add a Dubai vehicle plate to my parking permit" })).json();
  expect(found).toMatchObject({ outcome: "SUGGESTED", mode: "KEYWORD_ONLY", suggestion: { id, sourceCase: "CD0878112" } });

  const listed = await (await fetch(`${base}/api/resolutions`)).json();
  expect(listed.services).toEqual(["POD Parking Permit"]);
  expect(listed.issues[0].issue).not.toContain("S-90569");
  expect(listed.issues[0].issue).toContain("CD0878112");

  const edited = await post({ action: "edit", id, resolution: "Dubai vehicles are not allowed; suggest registering in another emirate." });
  expect(edited.status).toBe(200);
  expect((await edited.json()).updatedAt).toEqual(expect.any(String));
  const afterEdit = await (await fetch(`${base}/api/resolutions`)).json();
  expect(afterEdit.issues[0].resolution).toBe("Dubai vehicles are not allowed; suggest registering in another emirate.");
  expect((await post({ action: "edit", id, resolution: "" })).status).toBe(400);
  expect((await post({ action: "edit", id: "RES-9999", resolution: "x" })).status).toBe(404);

  expect((await post({ action: "deactivate", id })).status).toBe(200);
  expect((await post({ action: "edit", id, resolution: "x" })).status).toBe(404);
  expect((await post({ action: "deactivate", id })).status).toBe(404);
  expect((await (await post({ action: "find", issue })).json()).references).toEqual([]);
});

it("rejects invalid input, other origins, and oversized bodies", async () => {
  expect((await post({ action: "find", issue: "   " })).status).toBe(400);
  expect((await post({ action: "find", issue: "x".repeat(4001) })).status).toBe(400);
  expect((await post({ action: "add", issue, resolution: "" })).status).toBe(400);
  expect((await post({ action: "add", issue, resolution: "ok", sourceCase: "not a case" })).status).toBe(400);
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
  expect((await response.json()).error).toContain("references and evidence above still apply");
});
