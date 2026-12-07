import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData, readError } from "./api-helpers.mjs";

let directory;
let server;
let base;
const logged = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "auth-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", "9");
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", "");
  vi.stubEnv("TAMM_USERNAME", "");
  vi.stubEnv("TAMM_PASSWORD", "");
  const middlewares = [];
  server = createServer((request, response) => middlewares[0](request, response, () => response.writeHead(404).end()));
  const { ready } = installLocalApi({
    config: { root: directory, logger: { warn: (text) => logged.push(text) } },
    middlewares: { use: (fn) => middlewares.push(fn) },
    httpServer: server,
  });
  await ready;
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  vi.unstubAllEnvs();
  await rm(directory, { recursive: true, force: true });
});

function call(path, payload, cookie = "", origin = base) {
  return fetch(`${base}${path}`, payload === undefined ? { headers: { Cookie: cookie } } : {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: origin, Cookie: cookie },
    body: JSON.stringify(payload),
  });
}

async function signIn(username, password) {
  const response = await call("/api/auth", { action: "signIn", username, password });
  return { response, cookie: response.headers.get("set-cookie")?.split(";")[0] ?? "", body: await response.json() };
}



describe("portal sign-in", () => {
  let admin = "";

  it("creates the default Admin with password admin123, usable without a forced change", async () => {
    const temporary = "admin123";
    expect(logged.join("\n")).toContain('default password "admin123"');

    const { response, cookie, body } = await signIn("admin", temporary);
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toMatch(/HttpOnly; SameSite=Strict; Path=\//);
    expect(body).toMatchObject({ success: true });
    expect(body.data.user).toMatchObject({ username: "Admin", role: "admin", mustChangePassword: false });

    expect((await call("/api/resolutions", undefined, cookie)).status).toBe(200);
    expect((await call("/api/auth", { action: "changePassword", currentPassword: temporary, newPassword: "short" }, cookie)).status).toBe(400);
    expect((await call("/api/auth", { action: "changePassword", currentPassword: "wrong-password", newPassword: "a-new-admin-password" }, cookie)).status).toBe(400);
    const changed = await call("/api/auth", { action: "changePassword", currentPassword: temporary, newPassword: "a-new-admin-password" }, cookie);
    expect((await readData(changed)).user.mustChangePassword).toBe(false);
    expect((await call("/api/resolutions", undefined, cookie)).status).toBe(200);
    admin = cookie;
  });

  it("keeps customer chat open but the workspace APIs closed when signed out", async () => {
    expect((await call("/api/auth")).status).toBe(200);
    expect((await readData(await call("/api/auth"))).user).toBeNull();
    for (const path of ["/api/resolutions", "/api/users", "/api/permits"]) {
      expect((await call(path)).status).toBe(401);
    }
    const chat = await call("/api/chat", { message: "How do I check my application status?", sessionId: crypto.randomUUID() });
    expect(chat.status).toBe(200);
  });

  it("rejects wrong passwords and locks out repeated attempts", async () => {
    expect((await signIn("Admin", "not-the-password")).response.status).toBe(401);
    expect((await signIn("nobody", "not-the-password")).response.status).toBe(401);
    for (let i = 0; i < 4; i++) await signIn("nobody", "not-the-password");
    expect((await signIn("nobody", "not-the-password")).response.status).toBe(429);
    expect((await call("/api/auth", { action: "signIn", username: "Admin", password: "x" }, "", "http://evil.example")).status).toBe(403);
  });

  it("lets an admin add an agent, who saves resolutions under their own name", async () => {
    const created = await call("/api/users", { action: "create", username: "sara.k", displayName: "Sara K", role: "agent" }, admin);
    expect(created.status).toBe(201);
    const { user, temporaryPassword } = await readData(created);
    expect(user).toMatchObject({ username: "sara.k", role: "agent", mustChangePassword: true, createdBy: "Admin" });
    expect((await call("/api/users", { action: "create", username: "SARA.K", displayName: "Dup", role: "agent" }, admin)).status).toBe(400);

    const agent = await signIn("sara.k", temporaryPassword);
    await call("/api/auth", { action: "changePassword", currentPassword: temporaryPassword, newPassword: "sara-chosen-password" }, agent.cookie);
    expect((await call("/api/users", undefined, agent.cookie)).status).toBe(403);

    const saved = await call("/api/resolutions", { action: "add", issue: "Cannot add Dubai plate", resolution: "Not allowed." }, agent.cookie);
    expect(saved.status).toBe(201);
    const list = await readData(await call("/api/resolutions", undefined, admin));
    expect(list.issues[0].createdBy).toBe("Sara K (sara.k)");

    expect((await call("/api/users", { action: "setDisabled", username: "sara.k", disabled: true }, admin)).status).toBe(200);
    expect((await call("/api/resolutions", undefined, agent.cookie)).status).toBe(401);
    expect((await signIn("sara.k", "sara-chosen-password")).response.status).toBe(401);
    // Attribution survives disabling the account.
    expect((await readData(await call("/api/resolutions", undefined, admin))).issues[0].createdBy).toBe("Sara K (sara.k)");

    expect((await call("/api/users", { action: "setDisabled", username: "sara.k", disabled: false }, admin)).status).toBe(200);
    const reset = await readData(await call("/api/users", { action: "resetPassword", username: "sara.k" }, admin));
    expect(reset.user.mustChangePassword).toBe(true);
    expect((await signIn("sara.k", reset.temporaryPassword)).response.status).toBe(200);
  });

  it("protects the last admin and the admin's own account", async () => {
    expect((await call("/api/users", { action: "setDisabled", username: "Admin", disabled: true }, admin)).status).toBe(400);
    expect((await call("/api/users", { action: "setRole", username: "Admin", role: "agent" }, admin)).status).toBe(400);
    expect((await call("/api/users", { action: "create", username: "x", displayName: "X", role: "agent" }, admin)).status).toBe(400);
  });

  it("answers permit lookups only for signed-in users and reports a missing configuration", async () => {
    expect((await call("/api/permits", { action: "lookup", emiratesId: "784000000000000" })).status).toBe(401);
    const response = await call("/api/permits", { action: "lookup", emiratesId: "784000000000000" }, admin);
    expect(response.status).toBe(503);
    expect((await readError(response)).code).toBe("not-configured");
    expect((await call("/api/permits", { action: "other" }, admin)).status).toBe(400);
  });

  it("signs out and invalidates the session", async () => {
    const response = await call("/api/auth", { action: "signOut" }, admin);
    expect(response.headers.get("set-cookie")).toContain("Max-Age=0");
    expect((await call("/api/resolutions", undefined, admin)).status).toBe(401);
  });
});
