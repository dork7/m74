import { createServer } from "node:http";
import { afterAll, beforeAll, beforeEach, describe as group, expect, it } from "vitest";
import { describe } from "../scripts/tamm-probe.mjs";
import { createTammClient, findPermits, findToken, normalizeEmiratesId, readTammConfig } from "../src/server/tamm-client.mjs";

// Invalid fixture IDs (year 0000); never real Emirates IDs.
const applicant = "784000000000000";
const [beneficiaryA, beneficiaryB] = ["784000000000001", "784000000000002"];
const basic = Buffer.from("portal:secret").toString("base64");

let server;
let base;
let calls;
let landing;
let tokenStatus;
let failDetailsFor;

beforeAll(async () => {
  server = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    calls.push({ path: url.pathname, query: Object.fromEntries(url.searchParams), auth: request.headers.authorization, token: request.headers.authheader });
    const json = (status, body) => response.writeHead(status, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (request.headers.authorization !== `Basic ${basic}`) return json(401, { error: "bad basic" });
    if (url.pathname === "/zho/getAuthToken") {
      const count = calls.filter((call) => call.path === url.pathname).length;
      return tokenStatus === 500 ? json(500, {}) : json(200, { data: { token: `token-${count}` }, expires_in: 3600 });
    }
    if (request.headers.authheader === "token-1" && calls.some((call) => call.forceExpire)) return json(401, {});
    if (!request.headers.authheader?.startsWith("token-")) return json(401, {});
    if (url.pathname === "/zho/parkingPermitLandingPage") return landing === 404 ? json(404, {}) : json(200, landing);
    if (url.pathname === "/zho/getParkingPermitRequest") {
      const id = url.searchParams.get("zhoApplicationId");
      if (id === "PSMCD-000000001") {
        return json(200, { success: true, data: { zhoApplicationId: id, itcReferenceNumber: "R-1", beneficiaryEmiratesId: beneficiaryB, vehicleDetails: [
          { trafficNumber: "1000000001", plateNumber: "11111", plateColor: "67", plateSource: "1", plateKind: "1" },
          { trafficNumber: "1000000002", plateNumber: "11111", plateColor: "67", plateSource: "1", plateKind: "1" },
          { plateNumber: "", plateColor: "1" },
        ] } });
      }
      if (id === "PSMCD-000000404") return json(200, { success: false, data: {}, error: { code: "404", descEn: "No records found" } });
      return id === failDetailsFor ? json(500, {}) : json(200, { result: { zhoApplicationId: id, permitStatus: "Approved", attachments: [{ name: "report.pdf", content: "A".repeat(300) }] } });
    }
    if (url.pathname === "/zho/ADPolice/vehicle/platecombination") return json(200, { success: true, data: { plateNumber: Number(url.searchParams.get("plateNumber")) } });
    if (url.pathname === "/zho/getPODDetails") return json(200, { result: { emiratesId: url.searchParams.get("emiratesId"), name: "Sample Person" } });
    return json(404, {});
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}/zho`;
});

afterAll(() => new Promise((resolve) => server.close(resolve)));

beforeEach(() => {
  calls = [];
  tokenStatus = 200;
  failDetailsFor = null;
  landing = { status: "Success", result: { permits: [
    { zhoApplicationId: "ZHO-1", beneficiaryEmiratesId: beneficiaryA, status: "Approved" },
    { zhoApplicationId: "ZHO-2", beneficiaryEmiratesId: beneficiaryA, status: "Expired" },
    { zhoApplicationId: "ZHO-3", beneficiaryEmiratesId: beneficiaryB, status: "Pending" },
  ] } };
});

const credentials = { TAMM_USERNAME: "portal", TAMM_PASSWORD: "secret" };
const client = () => createTammClient(readTammConfig({ TAMM_BASE_URL: `${base}/`, ...credentials }));

group("TAMM client", () => {
  it("builds the Basic value from username and password, refusing plain HTTP except on loopback and missing values", () => {
    expect(readTammConfig({ TAMM_BASE_URL: "https://zahubdev.za.gov.ae/tamm/zho/", TAMM_USERNAME: " portal ", TAMM_PASSWORD: "p@ss#wörd: 1" }))
      .toEqual({ baseUrl: "https://zahubdev.za.gov.ae/tamm/zho", basicAuth: Buffer.from("portal:p@ss#wörd: 1").toString("base64"), timeoutMs: 20000 });
    expect(readTammConfig({ TAMM_BASE_URL: "http://zahubdev.za.gov.ae/tamm/zho", ...credentials })).toBeNull();
    expect(readTammConfig({ TAMM_BASE_URL: "https://x", TAMM_USERNAME: "portal", TAMM_PASSWORD: "" })).toBeNull();
    expect(readTammConfig({ TAMM_BASE_URL: "https://x", TAMM_USERNAME: "", TAMM_PASSWORD: "secret" })).toBeNull();
    expect(readTammConfig({ TAMM_BASE_URL: "https://x", TAMM_USERNAME: "a:b", TAMM_PASSWORD: "secret" })).toBeNull();
  });

  it("validates Emirates IDs and finds tokens and permits in any response shape", () => {
    expect(normalizeEmiratesId("784-0000-0000000-0")).toBe("784000000000000");
    expect(normalizeEmiratesId("123")).toBeNull();
    expect(findToken("abc")).toBe("abc");
    expect(findToken({ Data: { AuthToken: "xyz" } })).toBe("xyz");
    expect(findToken({ nothing: true })).toBeNull();
    expect(findPermits({ zhoApplicationId: "single" }).length).toBe(1);
    expect(findPermits({ a: [{ ZhoApplicationID: "1" }, { zhoApplicationId: "1" }, { b: { zhoApplicationId: "2" } }] }).length).toBe(2);
  });

  it("looks up multiple permits, fetching each permit's details and each distinct beneficiary's PoD details once", async () => {
    const result = await client().lookup("784-0000-0000000-0");
    expect(result.permits.map((permit) => [permit.zhoApplicationId, permit.details.data.result.permitStatus]))
      .toEqual([["ZHO-1", "Approved"], ["ZHO-2", "Approved"], ["ZHO-3", "Approved"]]);
    expect(Object.keys(result.pod)).toEqual([beneficiaryA, beneficiaryB]);
    expect(calls.filter((call) => call.path.endsWith("getPODDetails"))).toHaveLength(2);
    expect(calls.filter((call) => call.path.endsWith("getAuthToken"))).toHaveLength(1);
    expect(calls.every((call) => call.auth === `Basic ${basic}`)).toBe(true);
    expect(calls.find((call) => call.path.endsWith("getParkingPermitRequest")).query).toEqual({ IsAttachmentRequired: "1", zhoApplicationId: "ZHO-1" });
    expect(calls.find((call) => call.path.endsWith("parkingPermitLandingPage")).query).toEqual({ emiratesId: applicant, isRequestOpen: "1" });
  });

  it("looks up an application ID's request details, then the PoD details of its beneficiary", async () => {
    const result = await client().lookupApplication("psmcd-000000001");
    expect(result.applicationId).toBe("PSMCD-000000001");
    expect(result.permit).toMatchObject({ zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: beneficiaryB, summary: null });
    expect(result.permit.details.data.data.itcReferenceNumber).toBe("R-1");
    expect(Object.keys(result.pod)).toEqual([beneficiaryB]);
    expect(calls.find((call) => call.path.endsWith("getParkingPermitRequest")).query).toEqual({ IsAttachmentRequired: "1", zhoApplicationId: "PSMCD-000000001" });
    expect(calls.find((call) => call.path.endsWith("getPODDetails")).query).toEqual({ emiratesId: beneficiaryB });
    expect(calls.some((call) => call.path.endsWith("parkingPermitLandingPage"))).toBe(false);
  });

  it("looks up each permit vehicle's AD Police registration once per plate, skipping incomplete plates", async () => {
    const result = await client().lookupApplication("PSMCD-000000001");
    expect(result.permit.vehicles.map(({ plateNumber, trafficNumber, registration }) => [plateNumber, trafficNumber, registration?.data?.data?.plateNumber ?? null]))
      .toEqual([["11111", "1000000001", 11111], ["11111", "1000000002", 11111], ["", null, null]]);
    const plateCalls = calls.filter((call) => call.path.endsWith("platecombination"));
    expect(plateCalls.map((call) => call.query)).toEqual([{ plateNumber: "11111", plateSourceCode: "1", plateKindCode: "1", plateColorCode: "67" }]);
    expect(plateCalls[0].token).toMatch(/^token-/);
  });

  it("looks up a plate combination written in an issue, and refuses an incomplete one", async () => {
    const vehicle = await client().lookupVehicle({ plateNumber: "11111", plateColorCode: "1", plateSourceCode: "1", plateKindCode: "1", trafficNumber: "1000000001" });
    expect(vehicle).toMatchObject({ plateNumber: "11111", trafficNumber: "1000000001", registration: { data: { data: { plateNumber: 11111 } } } });
    await expect(client().lookupVehicle({ plateNumber: "11111" })).rejects.toMatchObject({ code: "invalid-plate" });
  });

  it("returns no PoD lookup when the application isn't found, and refuses malformed application IDs", async () => {
    const result = await client().lookupApplication("PSMCD-000000404");
    expect(result.permit.details.data.success).toBe(false);
    expect(result.pod).toEqual({});
    expect(calls.some((call) => call.path.endsWith("getPODDetails"))).toBe(false);
    await expect(client().lookupApplication("ZHO-1")).rejects.toMatchObject({ code: "invalid-application-id" });
  });

  it("handles a single permit and reports a failing detail call next to that permit", async () => {
    landing = { zhoApplicationId: "ZHO-9", beneficiaryEmiratesId: beneficiaryB };
    failDetailsFor = "ZHO-9";
    const result = await client().lookup(applicant, { attachments: false });
    expect(result.permits).toHaveLength(1);
    expect(result.permits[0].details).toEqual({ error: "upstream-error" });
    expect(result.pod[beneficiaryB].data.result.name).toBe("Sample Person");
    expect(calls.find((call) => call.path.endsWith("getParkingPermitRequest")).query.IsAttachmentRequired).toBe("0");
  });

  it("with no permits (empty list or 404), still fetches the PoD details of the person looked up", async () => {
    for (const empty of [{ status: "Success", result: [] }, 404]) {
      calls = [];
      landing = empty;
      const result = await client().lookup(applicant);
      expect(result.permits).toEqual([]);
      expect(Object.keys(result.pod)).toEqual([applicant]);
      expect(calls.filter((call) => call.path.endsWith("getPODDetails")).map((call) => call.query.emiratesId)).toEqual([applicant]);
    }
  });

  it("refuses an invalid Emirates ID without calling the service, and reports configuration and auth problems", async () => {
    await expect(client().lookup("12345")).rejects.toMatchObject({ code: "invalid-emirates-id" });
    expect(calls).toEqual([]);
    await expect(createTammClient(null).lookup(applicant)).rejects.toMatchObject({ code: "not-configured" });
    const wrong = createTammClient(readTammConfig({ TAMM_BASE_URL: base, TAMM_USERNAME: "portal", TAMM_PASSWORD: "wrong" }));
    await expect(wrong.lookup(applicant)).rejects.toMatchObject({ code: "auth-failed", status: 401 });
    tokenStatus = 500;
    await expect(client().lookup(applicant)).rejects.toMatchObject({ code: "upstream-error" });
  });

  it("gets a new token once when the service rejects the cached one", async () => {
    const tamm = client();
    await tamm.token();
    calls.push({ forceExpire: true });
    await tamm.landingPage(applicant);
    expect(calls.filter((call) => call.path?.endsWith("getAuthToken"))).toHaveLength(2);
    expect(calls.filter((call) => call.path?.endsWith("parkingPermitLandingPage")).map((call) => call.token)).toEqual(["token-1", "token-2"]);
  });

  it("reports an unreachable service and a timeout with safe codes", async () => {
    const closed = createTammClient(readTammConfig({ TAMM_BASE_URL: "http://127.0.0.1:9/zho", ...credentials }));
    await expect(closed.lookup(applicant)).rejects.toMatchObject({ code: "unreachable" });
    const slow = createTammClient(readTammConfig({ TAMM_BASE_URL: base, ...credentials, TAMM_TIMEOUT_MS: "1" }), {
      fetchImpl: (_url, { signal }) => new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    });
    await expect(slow.lookup(applicant)).rejects.toMatchObject({ code: "timeout" });
  });
});

it("describes response structure without printing personal values", () => {
  const text = describe({ status: "Success", result: [{ emiratesId: beneficiaryA, name: "Sample Person", issueDate: "2026-01-02T00:00:00Z", permitStatus: "Approved", file: "A".repeat(300) }, { mobile: "0501234567" }] });
  expect(text).toContain('status: string ("Success")');
  expect(text).toContain("array(2) of");
  expect(text).toContain("emiratesId: string <Emirates ID>");
  expect(text).toContain("name: string (13 chars)");
  expect(text).toContain("issueDate: string <date>");
  expect(text).toContain('permitStatus: string ("Approved")');
  expect(text).toContain("file: string <base64, 300 chars>");
  expect(text).toContain("mobile: string <phone>");
  expect(text).not.toMatch(/Sample Person|784000000000001|0501234567/);
});

it("re-reads .env values on every load while shell variables keep priority", async () => {
  const { mkdtemp, writeFile, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { loadEnvFile } = await import("../src/server/tamm-client.mjs");
  const directory = await mkdtemp(join(tmpdir(), "env-load-"));
  const keys = ["PORTAL_TEST_FROM_FILE", "PORTAL_TEST_SHELL"];
  globalThis.__portalShellEnvKeys.add("PORTAL_TEST_SHELL");
  process.env.PORTAL_TEST_SHELL = "from-shell";
  try {
    await writeFile(join(directory, ".env"), "PORTAL_TEST_FROM_FILE=\nPORTAL_TEST_SHELL=from-file\n");
    loadEnvFile(directory);
    expect(process.env.PORTAL_TEST_FROM_FILE).toBe("");
    // Filling in .env after a first load (the bug: empty values used to stick until a full restart).
    await writeFile(join(directory, ".env"), "PORTAL_TEST_FROM_FILE='filled in'\nPORTAL_TEST_SHELL=from-file\n");
    loadEnvFile(directory);
    expect(process.env.PORTAL_TEST_FROM_FILE).toBe("filled in");
    expect(process.env.PORTAL_TEST_SHELL).toBe("from-shell");
  } finally {
    for (const key of keys) delete process.env[key];
    globalThis.__portalShellEnvKeys.delete("PORTAL_TEST_SHELL");
    await rm(directory, { recursive: true, force: true });
  }
});
