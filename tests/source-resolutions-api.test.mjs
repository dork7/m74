import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory, portal, base, cookie;
beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "source-resolution-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  const middlewares = [];
  portal = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({ config: { root: directory, logger: { warn() {} } }, middlewares: { use: (fn) => middlewares.push(fn) }, httpServer: portal });
  await ready;
  await new Promise((resolve) => portal.listen(0, "127.0.0.1", resolve));
  base = "http://127.0.0.1:" + portal.address().port;
  const signed = await post({ action: "signIn", username: "Admin", password: "admin123" }, "/api/auth", false);
  cookie = signed.headers.get("set-cookie").split(";")[0];
});
afterAll(async () => {
  if (portal?.listening) await new Promise((resolve) => portal.close(resolve));
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});
function post(payload, path = "/api/source-resolutions", signed = true) {
  return fetch(base + path, { method: "POST", headers: { "Content-Type": "application/json", Origin: base, ...(signed ? { Cookie: cookie } : {}) }, body: JSON.stringify(payload) });
}

it("requires sign-in, previews without storage, saves server-masked text, and deactivates with attribution", async () => {
  expect((await post({ action: "preview", text: "Renew the permit online." }, undefined, false)).status).toBe(401);
  expect((await fetch(base + "/api/source-resolutions")).status).toBe(401);
  const text = "Issue type: Permit\nWhen: The applicant has an expired permit.\nCheck: Emirates ID 784-1990-1234567-1 and CD1234567.\nOutcome: Renew the permit online.\nExplanation: Submit the application again.";
  const preview = await readData(await post({ action: "preview", text }));
  expect(preview.entries[0].text).toContain("[EMIRATES_ID]");
  expect((await readData(await fetch(base + "/api/source-resolutions", { headers: { Cookie: cookie } }))).resolutions).toEqual([]);
  const saved = await readData(await post({ action: "save", text, excluded: [], entries: [{ text: "UNMASKED" }] }));
  expect(saved.ids).toEqual(["SRC-0001"]);
  const entries = (await readData(await fetch(base + "/api/source-resolutions", { headers: { Cookie: cookie } }))).resolutions;
  expect(entries[0]).toMatchObject({ id: "SRC-0001", createdBy: "Administrator (Admin)", active: true, fields: { issueType: "Permit" } });
  expect(entries[0].text).toContain("[EMIRATES_ID]");
  expect(entries[0].text).not.toContain("784-1990-1234567-1");
  expect((await post({ action: "save", text, excluded: [] })).status).toBe(400);
  expect((await post({ action: "deactivate", id: saved.ids[0] })).status).toBe(200);
  const inactive = (await readData(await fetch(base + "/api/source-resolutions", { headers: { Cookie: cookie } }))).resolutions[0];
  expect(inactive).toMatchObject({ active: false, deactivatedBy: "Administrator (Admin)" });
  expect((await readError(await post({ action: "deactivate", id: saved.ids[0] }))).error).toContain("inactive");
});
