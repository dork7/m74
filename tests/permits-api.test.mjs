import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { installLocalApi } from "../vite.config.mjs";
import { readData } from "./api-helpers.mjs";
import { lookupRecords, recordsForAi } from "../src/rules.ts";
import { checkSubjects, evaluateRule, problemMessage } from "../src/rule-steps.ts";

// Invalid fixture IDs (year 0000); never real Emirates IDs.
const applicant = "784000000000000";
const second = "784000000000003";
const failedLanding = "784000000000021";
const failedDetails = "784000000000022";
const failedApplication = "PSMCD-000000021";
const missingApplication = "PSMCD-000000022";
let directory;
let portal;
let upstream;
let base;
let cookie;
const upstreamCalls = [];

beforeAll(async () => {
  upstream = createServer((request, response) => {
    const url = new URL(request.url, "http://x");
    upstreamCalls.push(url.pathname + url.search);
    const json = (body) => response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(body));
    if (url.pathname.endsWith("getAuthToken")) return json({ token: "t" });
    if (url.pathname.endsWith("parkingPermitLandingPage")) {
      if (url.searchParams.get("emiratesId") === "784000000000020") {
        return json({ result: [{ zhoApplicationId: "PSMCD-000000009", beneficiaryEmiratesId: "784000000000005" }] });
      }
      if (url.searchParams.get("emiratesId") === failedLanding) return response.writeHead(502).end();
      if (url.searchParams.get("emiratesId") === failedDetails) {
        return json({ result: [{ zhoApplicationId: "SUMMARY-ONLY", beneficiaryEmiratesId: failedDetails, isEditable: true }] });
      }
      return url.searchParams.get("emiratesId") === applicant
        ? json({ result: [{ zhoApplicationId: "ZHO-1", beneficiaryEmiratesId: "784000000000001", status: "Approved" }] })
        : json({ result: [] });
    }
    if (url.pathname.endsWith("getParkingPermitRequest")) {
      const id = url.searchParams.get("zhoApplicationId");
      if (id === failedApplication) return response.writeHead(502).end();
      if (id === "SUMMARY-ONLY") return response.writeHead(200).end("not JSON");
      if (id === missingApplication) return response.writeHead(404).end();
      return id.startsWith("PSMCD-")
        ? json({ success: true, data: { zhoApplicationId: id, beneficiaryEmiratesId: "784000000000005" } })
        : json({ result: { permitNumber: "P-1" } });
    }
    if (url.pathname.endsWith("getPODDetails")) {
      if (url.searchParams.get("emiratesId") === second) return response.writeHead(404).end();
      return json({ result: { podType: "Sample" } });
    }
    if (url.pathname.endsWith("ADPolice/vehicle/platecombination")) {
      return url.searchParams.get("plateNumber") === "11111"
        ? json({ success: true, data: { plateNumber: 11111, vehicleLicenseEndDate: "01/01/2027" } })
        : json({ success: false, data: {}, error: { descEn: "No vehicle found" } });
    }
    response.writeHead(404).end();
  });
  await new Promise((resolve) => upstream.listen(0, "127.0.0.1", resolve));

  directory = await mkdtemp(join(tmpdir(), "permits-api-"));
  vi.stubEnv("PORTAL_DATA_DIR", directory);
  vi.stubEnv("PORTAL_OLLAMA_PORT", "9");
  vi.stubEnv("PORTAL_ADMIN_PASSWORD", undefined);
  vi.stubEnv("TAMM_BASE_URL", `http://127.0.0.1:${upstream.address().port}/tamm/zho`);
  vi.stubEnv("TAMM_USERNAME", "portal");
  vi.stubEnv("TAMM_PASSWORD", "secret");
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
  await new Promise((resolve) => upstream.close(resolve));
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

const issue = `Dear Team, unable to add my Dubai plate to the parking permit. EID 784-0000-0000000-0 and my son's ${second}.`;

it("looks up every Emirates ID in an issue while search and saved resolutions only see the masked text", async () => {
  const found = await readData(await post("/api/resolutions", { action: "find", issue }));
  expect(found.masked.emiratesIds).toBe(2);
  expect(found.maskedIssue).not.toMatch(/784/);

  const lookup = await post("/api/permits", { action: "lookupIssue", issue });
  expect(lookup.status).toBe(200);
  const { found: count, lookups } = await readData(lookup);
  expect(count).toBe(2);
  expect(lookups.map((entry) => [entry.emiratesId, entry.result.permits.length])).toEqual([[applicant, 1], [second, 0]]);
  expect(lookups[0].result.permits[0].details.data.result.permitNumber).toBe("P-1");
  expect(lookups[0].result.pod["784000000000001"].data.result.podType).toBe("Sample");

  await post("/api/resolutions", { action: "add", issue, resolution: "Dubai vehicles are not allowed." });
  const saved = await readData(await fetch(`${base}/api/resolutions`, { headers: { Cookie: cookie } }));
  expect(saved.issues[0].issue).not.toMatch(/784/);
  expect(saved.issues[0].issue).toContain("[EMIRATES_ID]");
});

it("makes no upstream calls when the issue has no Emirates ID, and caps lookups at three", async () => {
  upstreamCalls.length = 0;
  const none = await readData(await post("/api/permits", { action: "lookupIssue", issue: "No identifiers here" }));
  // Ollama is unreachable in this test, so only the pattern match runs.
  expect(none).toEqual({ found: 0, lookups: [], applicationsFound: 0, applications: [], vehicles: [], aiCheck: "unavailable" });
  expect(upstreamCalls).toEqual([]);

  const many = ["784000000000010", "784000000000011", "784000000000012", "784000000000013"].join(" ");
  const capped = await readData(await post("/api/permits", { action: "lookupIssue", issue: many }));
  expect(capped.found).toBe(4);
  expect(capped.lookups).toHaveLength(3);
});

it("looks up application IDs in an issue: request details, then the beneficiary's PoD details", async () => {
  upstreamCalls.length = 0;
  const { found, applicationsFound, applications } = await readData(await post("/api/permits", {
    action: "lookupIssue", issue: "Permit psmcd-000000001 is stuck, also PSMCD-000000002",
  }));
  expect([found, applicationsFound]).toEqual([0, 2]);
  expect(applications.map((entry) => entry.applicationId)).toEqual(["PSMCD-000000001", "PSMCD-000000002"]);
  expect(applications[0].result.permit.details.data.data.zhoApplicationId).toBe("PSMCD-000000001");
  expect(Object.keys(applications[0].result.pod)).toEqual(["784000000000005"]);
  expect(upstreamCalls.some((call) => call.includes("parkingPermitLandingPage"))).toBe(false);
  expect(upstreamCalls.filter((call) => call.includes("getPODDetails")).length).toBe(2);
});

it("doesn't fetch an application again when an Emirates ID lookup in the same issue already returned it", async () => {
  const response = await readData(await post("/api/permits", { action: "lookupIssue", issue: "EID 784000000000020, permit PSMCD-000000009" }));
  expect(response.lookups[0].result.permits.map((permit) => permit.zhoApplicationId)).toEqual(["PSMCD-000000009"]);
  expect(response.applicationsFound).toBe(1);
  expect(response.applications).toEqual([]);
});

it("can look up an application by its usual pattern with model extraction disabled", async () => {
  const response = await readData(await post("/api/permits", {
    action: "lookupIssue", issue: "Permit PSMCD-000000001 is stuck", useAi: false,
  }));
  expect(response.aiCheck).toBe("skipped");
  expect(response.applications[0]).toMatchObject({ applicationId: "PSMCD-000000001", source: "pattern", result: { pod: {} } });
});

it("looks up the vehicles whose plate combination is written in the issue at AD Police", async () => {
  upstreamCalls.length = 0;
  const issue = `Cannot add the car. {"trafficNumber": "1000000001", "plateNumber": "11111", "plateColorCode": 1, "plateSourceCode": 1, "plateKindCode": 1}
    second: plateNumber: 22222, plateColorCode: 2, plateSourceCode: 1, plateKindCode: 1`;
  const { vehicles } = await readData(await post("/api/permits", { action: "lookupIssue", issue }));
  expect(vehicles.map(({ plateNumber, trafficNumber }) => [plateNumber, trafficNumber])).toEqual([["11111", "1000000001"], ["22222", null]]);
  expect(vehicles[0].registration.data.data.vehicleLicenseEndDate).toBe("01/01/2027");
  expect(vehicles[1].registration.data.success).toBe(false);
  expect(upstreamCalls.filter((call) => call.includes("platecombination"))).toEqual([
    "/tamm/zho/ADPolice/vehicle/platecombination?plateNumber=11111&plateSourceCode=1&plateKindCode=1&plateColorCode=1",
    "/tamm/zho/ADPolice/vehicle/platecombination?plateNumber=22222&plateSourceCode=1&plateKindCode=1&plateColorCode=2",
  ]);

  // Search and saved text only see the masked plate and traffic numbers.
  const found = await readData(await post("/api/resolutions", { action: "find", issue }));
  expect(found.maskedIssue).not.toMatch(/11111|22222|1000000001/);
  expect(found.plateLookups).toBe(2);
});

it("requires sign-in and a non-empty issue", async () => {
  const saved = cookie;
  cookie = "";
  expect((await post("/api/permits", { action: "lookupIssue", issue })).status).toBe(401);
  cookie = saved;
  expect((await post("/api/permits", { action: "lookupIssue", issue: " " })).status).toBe(400);
});

const permitAbsent = [{
  summary: "No parking permit", when: [{ kind: "found", source: "permit", value: false }],
  reply: "No parking permit was found.", replySource: "drafted",
}];

it.each([
  [failedLanding, "upstream-error"],
  [failedDetails, "invalid-response"],
  [failedApplication, "upstream-error"],
])("keeps a permit lookup failure and its code for %s", async (id, code) => {
  const response = await readData(await post("/api/permits", { action: "lookupIssue", issue: `Permit inquiry for ${id}` }));
  const records = lookupRecords(response);
  const permit = records.find((record) => record.source === "permit");
  expect(permit).toMatchObject({ status: "failed", code, record: {} });
  expect(permit.record).not.toHaveProperty("isEditable");
  if (id === failedDetails) expect(permit.beneficiaryId).toBe(failedDetails);
  const [subject] = checkSubjects(records);
  expect(evaluateRule(permitAbsent, subject, "2026-12-10")).toMatchObject({
    status: "cannot-check", problem: { source: "permit", reason: "lookup-failed", code },
  });
  expect(recordsForAi({ aiData: ["permit"] }, records)).toEqual([]);
});

it.each([second, missingApplication])("lets a confirmed absence satisfy permit found=false for %s", async (id) => {
  const response = await readData(await post("/api/permits", { action: "lookupIssue", issue: `Permit inquiry for ${id}` }));
  const records = lookupRecords(response);
  expect(records.find((record) => record.source === "permit")).toMatchObject({ status: "not-found", record: { found: false } });
  const [subject] = checkSubjects(records);
  expect(subject.permitCount).toBe(0);
  expect(evaluateRule(permitAbsent, subject, "2026-12-10")).toMatchObject({ status: "reply", text: "No parking permit was found." });
  expect(recordsForAi({ aiData: ["permit"] }, records)).toEqual([]);
});

it("preserves a failed Emirates ID lookup for PoD checks alongside another person's missing card", async () => {
  const response = await readData(await post("/api/permits", { action: "lookupIssue", issue: `PoD lookup for ${second} and ${failedLanding}` }));
  const records = lookupRecords(response);
  const [missing, failed] = checkSubjects(records);
  const steps = [{
    summary: "No PoD card", when: [{ kind: "found", source: "pod", value: false }],
    reply: "No PoD card was found.", replySource: "drafted",
  }];
  expect(evaluateRule(steps, missing, "2026-12-10")).toMatchObject({ status: "reply" });
  const result = evaluateRule(steps, failed, "2026-12-10");
  expect(result).toMatchObject({ status: "cannot-check", problem: { source: "pod", reason: "lookup-failed", code: "upstream-error" } });
  expect(problemMessage(result.problem, "Check card")).not.toContain(failedLanding);
  expect(recordsForAi({ aiData: ["pod"] }, records)).toEqual([
    { source: "pod", label: `PoD card for ${second}`, status: "not-found", record: { found: false } },
  ]);
});
