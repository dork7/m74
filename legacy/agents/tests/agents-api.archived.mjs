import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData } from "./api-helpers.mjs";

let directory;
let portal;
let upstream;
let base;
let adminCookie;
let agentCookie;
const upstreamCalls = [];
const description = "Call the PoD parking permit API. Check whether the permit is expired and whether it can be edited or modified.";

beforeAll(async () => {
  upstream = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    upstreamCalls.push(url.pathname);
    const body = url.pathname.endsWith("getAuthToken") ? { token: "test-token" }
      : url.pathname.endsWith("parkingPermitLandingPage") ? { result: [{ zhoApplicationId: "PPOD-202600001", isEditable: "true" }] }
      : url.pathname.endsWith("getParkingPermitRequest") ? { success: true, data: { zhoApplicationId: "PPOD-202600001",
        expiryDate: "2020/01/01", isEditable: "true", beneficiaryFullNameEn: "PRIVATE NAME" } }
      : { success: false, data: {} };
    response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));
  directory = await mkdtemp(join(tmpdir(), "agents-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", `http://127.0.0.1:${upstream.address().port}/zho`);
  vi.stubEnv("TAMM_USERNAME", "portal");
  vi.stubEnv("TAMM_PASSWORD", "secret");
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({ config: { root: directory, logger: { warn() {} } },
    middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal });
  await ready;
  await new Promise((resolve) => portal.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${portal.address().port}`;
  adminCookie = (await call("/api/auth", { action: "signIn", username: "Admin", password: "admin123" })).headers.get("set-cookie").split(";")[0];
  await call("/api/users", { action: "create", username: "AgentOne", displayName: "Agent One", role: "agent", password: "temporary-password" }, adminCookie);
  agentCookie = (await call("/api/auth", { action: "signIn", username: "AgentOne", password: "temporary-password" })).headers.get("set-cookie").split(";")[0];
  await call("/api/auth", { action: "changePassword", currentPassword: "temporary-password", newPassword: "permanent-password" }, agentCookie);
});

afterAll(async () => {
  await new Promise((resolve) => portal.close(resolve));
  await new Promise((resolve) => upstream.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function call(path, payload, cookie = "") {
  return fetch(`${base}${path}`, payload === undefined ? { headers: { Cookie: cookie } } : {
    method: "POST", headers: { "Content-Type": "application/json", Origin: base, Cookie: cookie }, body: JSON.stringify(payload),
  });
}

it("tests an unsaved description against the API, then saves and routes the configured agent", async () => {
  expect((await call("/api/agents", { action: "test", name: "PoD parking permit agent", description, applicationId: "PPOD-202600001" })).status).toBe(401);
  expect((await call("/api/agent-definitions", undefined, agentCookie)).status).toBe(403);
  expect((await call("/api/agents", { action: "test", name: "PoD parking permit agent", description, applicationId: "PPOD-202600001" }, agentCookie)).status).toBe(403);

  const tested = await readData(await call("/api/agents", {
    action: "test", name: "PoD parking permit agent", description, applicationId: "PPOD-202600001",
  }, adminCookie));
  expect(tested.permits[0].checks.map(({ outcome }) => outcome)).toEqual(["expired", "editable"]);
  expect(tested.permits[0].checks[0].evidence).toEqual([{ source: "parking permit", field: "expiryDate", value: "2020-01-01" }]);
  expect(JSON.stringify(tested)).not.toContain("PRIVATE NAME");
  expect((await readData(await call("/api/agent-definitions", undefined, adminCookie))).agents).toEqual([]);
  const saved = await readData(await call("/api/agent-definitions", { action: "add", name: "PoD parking permit agent", description }, adminCookie));
  expect(saved.checks).toEqual(["permitExpired", "permitEditable"]);
  const issue = "Is my PoD parking permit expired, and can I modify it? PPOD-202600001";
  const plan = await readData(await call("/api/agents", { action: "plan", issue }, agentCookie));
  expect(plan).toMatchObject({ status: "ready", agentId: saved.id, agent: saved.name });
  const result = await readData(await call("/api/agents", { action: "run", issue, agentId: saved.id }, agentCookie));
  expect(result.permits[0].checks.map(({ outcome }) => outcome)).toEqual(["expired", "editable"]);
  expect(upstreamCalls.filter((path) => path.endsWith("getParkingPermitRequest")).length).toBe(2);
});

it("uses a landing-page lookup for an Emirates ID and keeps agent definitions admin-only", async () => {
  const issue = "Parking permit for 784000000000001";
  const result = await readData(await call("/api/agents", { action: "run", issue, emiratesId: "784000000000001" }, agentCookie));
  expect(result.permits).toHaveLength(1);
  expect(result.permits[0].checks.map(({ outcome }) => outcome)).toEqual(["expired", "editable"]);
  expect(upstreamCalls.some((path) => path.endsWith("parkingPermitLandingPage"))).toBe(true);
  expect((await call("/api/agent-definitions", { action: "add", name: "Another agent", description }, agentCookie)).status).toBe(403);
});
