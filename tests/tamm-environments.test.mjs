// Staging / production settings and per-environment clients (src/server/tamm-environments.mjs).
// Invented hosts and credentials only; every request goes to a fake fetch.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createEnvironmentClients, readEnvironmentSettings, startingEnvironment, tammSettingKeys } from "../src/server/tamm-environments.mjs";
import * as pocClient from "../poc-rules/tamm-client.mjs";
import * as portalClient from "../src/server/tamm-client.mjs";

const stagingFile = "TAMM_BASE_URL=https://staging.test/zho\nTAMM_USERNAME=stage-user\nTAMM_PASSWORD=stage-pass\n";
const productionFile = "TAMM_BASE_URL=https://production.test/zho\nTAMM_USERNAME=prod-user\nTAMM_PASSWORD='prod#pass'\n";
const emiratesId = "784000000000001";

let root;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "tamm-env-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const write = (name, text) => writeFileSync(join(root, name), text);
const settings = (name, env = {}, shell = new Set()) => readEnvironmentSettings(root, name, { env, shell });

/** A fake ZHO: a different token per host and per token request, and a record of every request. */
function fakeFetch() {
  const requests = [];
  const issued = new Map();
  const fetchImpl = async (url, init) => {
    const { host, pathname } = new URL(url);
    requests.push({ host, path: pathname.replace(/^\/zho\//, ""), method: init.method, authHeader: init.headers.AuthHeader ?? null });
    if (pathname.endsWith("/getAuthToken")) {
      const count = (issued.get(host) ?? 0) + 1;
      issued.set(host, count);
      return new Response(JSON.stringify({ token: `${host}-token-${count}` }), { status: 200 });
    }
    return new Response(JSON.stringify({ success: true, data: [] }), { status: 200 });
  };
  return { fetchImpl, requests };
}

const clientsFor = (fetchImpl, { client = pocClient, env = {}, shell = new Set() } = {}) =>
  createEnvironmentClients({ root, readConfig: client.readTammConfig, createClient: client.createTammClient, env, shell, clientOptions: { fetchImpl } });

describe("starting environment", () => {
  it("is staging unless production is asked for", () => {
    expect(startingEnvironment(undefined)).toBe("staging");
    expect(startingEnvironment("")).toBe("staging");
    expect(startingEnvironment("prod")).toBe("staging");
    expect(startingEnvironment("production")).toBe("production");
    expect(startingEnvironment(" Production ")).toBe("production");
    expect(startingEnvironment("staging")).toBe("staging");
  });
});

describe("environment settings", () => {
  it("without .env.staging, staging reads the process environment as before; production stays empty", () => {
    const env = { TAMM_BASE_URL: "https://legacy.test/zho", TAMM_USERNAME: "legacy", TAMM_PASSWORD: "pw", OTHER: "ignored" };
    expect(settings("staging", env)).toEqual({ TAMM_BASE_URL: "https://legacy.test/zho", TAMM_USERNAME: "legacy", TAMM_PASSWORD: "pw" });
    expect(settings("production", env)).toEqual({});
  });

  it("reads .env.staging and .env.production, each on its own", () => {
    write(".env.staging", stagingFile);
    write(".env.production", productionFile);
    const loadedFromDotEnv = { TAMM_BASE_URL: "https://legacy.test/zho", TAMM_USERNAME: "legacy", TAMM_PASSWORD: "pw" };
    expect(settings("staging", loadedFromDotEnv)).toEqual({ TAMM_BASE_URL: "https://staging.test/zho", TAMM_USERNAME: "stage-user", TAMM_PASSWORD: "stage-pass" });
    expect(settings("production", loadedFromDotEnv)).toEqual({ TAMM_BASE_URL: "https://production.test/zho", TAMM_USERNAME: "prod-user", TAMM_PASSWORD: "prod#pass" });
  });

  it("lets shell variables override staging, never production", () => {
    write(".env.staging", stagingFile);
    write(".env.production", productionFile);
    const env = { TAMM_USERNAME: "from-shell", TAMM_PASSWORD: "shell-pass" };
    const shell = new Set(["TAMM_USERNAME", "TAMM_PASSWORD"]);
    expect(settings("staging", env, shell)).toMatchObject({ TAMM_USERNAME: "from-shell", TAMM_PASSWORD: "shell-pass" });
    expect(settings("production", env, shell)).toMatchObject({ TAMM_USERNAME: "prod-user", TAMM_PASSWORD: "prod#pass" });
  });

  it("treats values copied unchanged from the example files as missing", () => {
    write(".env.production", "TAMM_BASE_URL=https://production-zho-host.example/tamm/zho\nTAMM_USERNAME=production-username-here\nTAMM_PASSWORD=production-password-here\n");
    expect(settings("production")).toEqual({});
    expect(clientsFor(fakeFetch().fetchImpl).status().production.configured).toBe(false);
  });

  it("only knows the client's keys", () => {
    expect(tammSettingKeys).toEqual(["TAMM_BASE_URL", "TAMM_USERNAME", "TAMM_PASSWORD", "TAMM_TIMEOUT_MS"]);
    expect(() => settings("qa")).toThrow();
  });
});

describe("environment clients", () => {
  for (const [name, client] of [["Rules portal / Triage POC client", pocClient], ["Agent workspace client", portalClient]]) {
    it(`keeps tokens per environment and never mixes them (${name})`, async () => {
      write(".env.staging", stagingFile);
      write(".env.production", productionFile);
      const { fetchImpl, requests } = fakeFetch();
      const clients = clientsFor(fetchImpl, { client });
      await clients.clientFor("staging").landingPage(emiratesId);
      await clients.clientFor("production").landingPage(emiratesId);
      await clients.clientFor("staging").podDetails(emiratesId);
      await clients.clientFor("production").podDetails(emiratesId);

      const tokenCalls = requests.filter((r) => r.path === "getAuthToken");
      expect(tokenCalls.map((r) => r.host)).toEqual(["staging.test", "production.test"]);
      const lookups = requests.filter((r) => r.path !== "getAuthToken");
      for (const lookup of lookups) expect(lookup.authHeader).toBe(`${lookup.host}-token-1`);
      expect(lookups.map((r) => r.host)).toEqual(["staging.test", "production.test", "staging.test", "production.test"]);
      expect(clients.clientFor("staging").environment).toBe("staging");
      expect(clients.clientFor("production").environment).toBe("production");
    });
  }

  it("keeps a client (and its token) while its settings are unchanged, and replaces it when they change", async () => {
    write(".env.production", productionFile);
    const { fetchImpl, requests } = fakeFetch();
    const clients = clientsFor(fetchImpl);
    const first = clients.clientFor("production");
    expect(clients.clientFor("production")).toBe(first);
    await first.landingPage(emiratesId);
    write(".env.production", productionFile.replace("prod-user", "prod-user-2"));
    const second = clients.clientFor("production");
    expect(second).not.toBe(first);
    await second.landingPage(emiratesId);
    expect(requests.filter((r) => r.path === "getAuthToken")).toHaveLength(2);
  });

  it("says production settings are missing when production is chosen without .env.production", async () => {
    write(".env.staging", stagingFile);
    const { fetchImpl, requests } = fakeFetch();
    const clients = clientsFor(fetchImpl);
    expect(clients.status()).toEqual({ staging: { configured: true }, production: { configured: false } });
    const production = clients.clientFor("production");
    expect(production.configured).toBe(false);
    await expect(production.landingPage(emiratesId)).rejects.toMatchObject({ code: "production-not-configured" });
    await expect(production.lookup(emiratesId)).rejects.toMatchObject({ code: "production-not-configured" });
    expect(requests).toHaveLength(0);
    for (const messages of [pocClient.tammErrorMessages, portalClient.tammErrorMessages]) {
      expect(messages["production-not-configured"]).toMatch(/^Production settings missing: fill \.env\.production/);
    }
    // Staging without settings keeps the original message.
    rmSync(join(root, ".env.staging"));
    await expect(clientsFor(fetchImpl).clientFor("staging").landingPage(emiratesId)).rejects.toMatchObject({ code: "not-configured" });
  });

  it("makes only GET lookups on the known read-only endpoints, in production too", async () => {
    write(".env.production", productionFile);
    const { fetchImpl, requests } = fakeFetch();
    const production = clientsFor(fetchImpl).clientFor("production");
    await production.token();
    await production.landingPage(emiratesId);
    await production.permitRequest("PPSED-123456789", false);
    await production.podDetails(emiratesId);
    await production.vehicleRegistration({ plateNumber: "12345", plateSourceCode: "1", plateKindCode: "1", plateColorCode: "1" });
    await production.lookup(emiratesId);
    await production.lookupApplication("PPSED-123456789");
    expect(new Set(requests.map((r) => r.method))).toEqual(new Set(["GET"]));
    for (const { path } of requests) expect(pocClient.readOnlyPaths.has(path)).toBe(true);
    expect([...pocClient.readOnlyPaths]).toEqual([...portalClient.readOnlyPaths]);
  });
});
