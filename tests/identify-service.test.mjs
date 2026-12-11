import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { openSourceResolutionStore } from "../src/server/source-resolution-store.mjs";
import { createIdentifyService } from "../src/server/identify-service.ts";

let directory, store;
afterEach(async () => { store?.close(); if (directory) await rm(directory, { recursive: true, force: true }); store = null; directory = null; });
async function setup(models) {
  directory = await mkdtemp(join(tmpdir(), "identify-service-"));
  store = openSourceResolutionStore(join(directory, "sources.sqlite"));
  store.save([
    { text: "Issue type: Permit renewal\nWhen: renewal fails\nCheck: permit expiry\nOutcome: Renew permit\nExplanation: Renew the permit online.", fields: { issueType: "Permit renewal", when: "renewal fails", check: "permit expiry", outcome: "Renew permit", explanation: "Renew the permit online." } },
    { text: "Issue type: Vehicle change\nWhen: plate rejected\nCheck: plate category\nOutcome: Correct the plate", fields: null },
  ], "agent");
  return createIdentifyService(store, models);
}

it("ranks active Source resolutions and caches embeddings", async () => {
  const models = { embedModel: () => "test", embedTexts: vi.fn(async (texts) => texts.map((text) => text.includes("Vehicle") ? [0, 1] : [1, 0])), summaryModel: () => "local", checkSourceResolutionFit: vi.fn(async () => ({ fits: "yes", reason: "Matches." })) };
  const service = await setup(models);
  const result = await service.find("Permit renewal fails");
  expect(result.mode).toBe("HYBRID");
  expect(result.candidates[0].id).toBe("SRC-0001");
  expect(result.candidates[0].fields.check).toBe("permit expiry");
  expect(store.active().every((entry) => entry.vector)).toBe(true);
  await service.find("Permit renewal fails");
  expect(models.embedTexts.mock.calls[1][0]).toHaveLength(1);
});

it("falls back to key terms and masks the fit-check issue and reason", async () => {
  const models = { embedModel: () => "test", embedTexts: vi.fn(async () => { throw new Error("offline"); }), summaryModel: () => "local", checkSourceResolutionFit: vi.fn(async () => ({ fits: "no", reason: "Call 050 123 4567." })) };
  const service = await setup(models);
  const result = await service.find("Permit renewal fails for 784-0000-0000000-0");
  expect(result.mode).toBe("KEYWORD_ONLY");
  expect(result.candidates[0].id).toBe("SRC-0001");
  const verdict = await service.checkFit("Permit renewal fails for 784-0000-0000000-0", "SRC-0001");
  expect(models.checkSourceResolutionFit.mock.calls[0][0]).toContain("[EMIRATES_ID]");
  expect(models.checkSourceResolutionFit.mock.calls[0][0]).not.toContain("784-0000-0000000-0");
  expect(verdict.reason).toBe("Call [PHONE].");
});

it("matches on the simplified problem, and re-embeds when it changes", async () => {
  // Each text embeds to a vector by topic, so only the simplified problem can match a "vehicle" issue.
  const models = { embedModel: () => "test", summaryModel: () => "local", checkSourceResolutionFit: vi.fn(),
    embedTexts: vi.fn(async (texts) => texts.map((text) => (/can't add (a )?vehicle/i.test(text) ? [0, 1] : [1, 0]))),
    simplifySourceResolution: vi.fn(async () => ({ matchText: "Customer can't add a vehicle to the parking permit." })) };
  const service = await setup(models);
  await service.find("Customer can't add vehicle");
  expect(store.active().every((entry) => entry.vector)).toBe(true);
  const result = await service.simplifySaved("SRC-0002");
  expect(result.matchText).toBe("Customer can't add a vehicle to the parking permit.");
  // The stored resolution text is unchanged; only the match text and the cached embedding change.
  const updated = store.get("SRC-0002");
  expect(updated.text).toContain("Vehicle change");
  expect(updated.vector).toBeNull();
  const found = await service.find("Customer can't add vehicle");
  expect(found.candidates[0].id).toBe("SRC-0002");
  expect(found.candidates[0].matchText).toBe("Customer can't add a vehicle to the parking permit.");
});

it("masks the text sent to simplify and the problem the model returns", async () => {
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(),
    simplifySourceResolution: vi.fn(async () => ({ matchText: "Customer 784-0000-0000000-0 can't renew." })) };
  const service = await setup(models);
  const result = await service.simplify("Renew for 784-0000-0000000-0, call 050 123 4567.");
  expect(models.simplifySourceResolution.mock.calls[0][0]).toBe("Renew for [EMIRATES_ID], call [PHONE].");
  expect(result).toEqual({ matchText: "Customer [EMIRATES_ID] can't renew.", model: "local" });
  await expect(service.simplifySaved("SRC-0099")).rejects.toThrow("no-resolution");
});

it("keeps the analysed best match only when its own card check didn't reject it", async () => {
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(), simplifySourceResolution: vi.fn(),
    analyzeIdentification: vi.fn(async () => ({ issueProblem: "Renewal fails for 784-0000-0000000-0.", bestId: "SRC-0001", analysis: "SRC-0001 answers renewal.", needed: "Add one." })) };
  const service = await setup(models);
  const kept = await service.analyze("Renewal fails for 784-0000-0000000-0", [{ id: "SRC-0001", fits: "yes", reason: "Same." }, { id: "SRC-0002", fits: "no", reason: "Plates." }]);
  expect(kept).toMatchObject({ bestId: "SRC-0001", needed: "", overruled: false, issueProblem: "Renewal fails for [EMIRATES_ID]." });
  const [issue, candidates] = models.analyzeIdentification.mock.calls[0];
  expect(issue).toContain("[EMIRATES_ID]");
  expect(candidates.map((item) => item.id)).toEqual(["SRC-0001", "SRC-0002"]);
  expect(candidates[0].text).toContain("Renew the permit online.");

  const overruled = await service.analyze("Renewal fails", [{ id: "SRC-0001", fits: "no", reason: "Different." }]);
  expect(overruled).toMatchObject({ bestId: null, needed: "Add one.", overruled: true });
  await expect(service.analyze("Renewal fails", [{ id: "SRC-0099", fits: "yes", reason: "" }])).rejects.toThrow("no-resolution");
});

const podLookup = (pod) => ({ found: 1, applicationsFound: 0, applications: [], vehicles: [],
  lookups: [{ emiratesId: "784-1990-1234567-1", result: { emiratesId: "784199012345671", permits: [], pod: { "784199012345671": { data: { success: true, data: pod } } } } }] });

it("checks a resolution against minimized records and confirms each cited value", async () => {
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(), simplifySourceResolution: vi.fn(),
    checkResolutionWithData: vi.fn(async () => ({ claim: "The PoD card is expired.", claimAbout: "pod", verdict: "supports", summary: "R2 expired; call 050 123 4567.",
      findings: [{ record: "R2", field: "expiryDate", value: "16/04/2025", meaning: "R2 is expired." }, { record: "R2", field: "statusEn", value: "Cancelled", meaning: "Made up." }] })) };
  const service = await setup(models);
  const result = await service.checkWithData("Card for 784-1990-1234567-1 can't renew", "SRC-0001",
    podLookup({ expiryDate: "16/04/2025", statusEn: "Active", fullNameEn: "Sample Person" }), "2026-12-11");
  const [issue, text, , data] = models.checkResolutionWithData.mock.calls[0];
  expect(issue).toContain("[EMIRATES_ID]");
  expect(text).toContain("Renew the permit online.");
  expect(data).toContain('"expiryDate":"16/04/2025 (before today)"');
  expect(`${issue}${data}`).not.toMatch(/784|Sample Person/);
  expect(result).toMatchObject({ verdict: "supports", overruled: false, summary: "PoD card for [EMIRATES_ID] expired; call [PHONE]." });
  expect(result.findings.map(({ label, confirmed }) => ({ label, confirmed }))).toEqual([
    { label: "PoD card for 784199012345671", confirmed: true }, { label: "PoD card for 784199012345671", confirmed: false }]);
  expect(result.lookups).toEqual([{ label: "Parking permit", source: "permit", status: "not-found" }, { label: "PoD card for 784199012345671", source: "pod", status: "found" }]);
});

it("sets aside a data verdict with no confirmed evidence, and skips the model with no records", async () => {
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(), simplifySourceResolution: vi.fn(),
    checkResolutionWithData: vi.fn(async () => ({ claim: "Expired.", claimAbout: "pod", verdict: "contradicts", summary: "Valid.", findings: [{ record: "R2", field: "expiryDate", value: "2030/01/01", meaning: "Valid." }] })) };
  const service = await setup(models);
  const result = await service.checkWithData("Renewal fails", "SRC-0001", podLookup({ expiryDate: "16/04/2025" }), "2026-12-11");
  expect(result).toMatchObject({ verdict: "cannot-check", overruled: true });
  const empty = await service.checkWithData("Renewal fails", "SRC-0001", { found: 0, applicationsFound: 0, applications: [], vehicles: [], lookups: [] });
  expect(empty).toMatchObject({ verdict: "no-data", findings: [], lookups: [] });
  expect(models.checkResolutionWithData).toHaveBeenCalledTimes(1);
  await expect(service.checkWithData("Renewal fails", "SRC-0099", podLookup({}))).rejects.toThrow("no-resolution");
});

it("lets supporting customer data outweigh a text-only rejection, and contradicting data rule a pick out", async () => {
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(), simplifySourceResolution: vi.fn(),
    analyzeIdentification: vi.fn(async () => ({ issueProblem: "Can't add vehicle.", bestId: "SRC-0002", analysis: "The data settled it.", needed: "Add one." })) };
  const service = await setup(models);
  const supported = await service.analyze("Unable to connect to AD Police", [
    { id: "SRC-0001", fits: "no", reason: "Different." },
    { id: "SRC-0002", fits: "no", reason: "Connectivity.", data: { verdict: "supports", summary: "Vehicle not found at AD Police; call 050 123 4567." } }]);
  expect(supported).toMatchObject({ bestId: "SRC-0002", overruled: false });
  expect(models.analyzeIdentification.mock.calls[0][1][1].data).toEqual({ verdict: "supports", summary: "Vehicle not found at AD Police; call [PHONE]." });
  const contradicted = await service.analyze("Unable to connect to AD Police", [
    { id: "SRC-0002", fits: "yes", reason: "Same.", data: { verdict: "contradicts", summary: "Vehicle found." } }]);
  expect(contradicted).toMatchObject({ bestId: null, overruled: true, needed: "Add one." });
});

it("doesn't accept evidence from a different kind of record than the claim is about", async () => {
  // A vehicle not found at AD Police says nothing about whether a permit is linked.
  const models = { embedModel: () => "test", summaryModel: () => "local", embedTexts: vi.fn(), checkSourceResolutionFit: vi.fn(), simplifySourceResolution: vi.fn(),
    checkResolutionWithData: vi.fn(async () => ({ claim: "No permit is linked.", claimAbout: "permit", verdict: "supports", summary: "Nothing found.",
      findings: [{ record: "R1", field: "found", value: "false", meaning: "No vehicle record." }] })) };
  const service = await setup(models);
  const lookup = { found: 0, applicationsFound: 0, applications: [], lookups: [],
    vehicles: [{ plateNumber: "99480", trafficNumber: null, registration: { error: "not-found" } }] };
  const result = await service.checkWithData("Can't add vehicle 99480", "SRC-0001", lookup, "2026-12-11");
  expect(result.findings[0]).toMatchObject({ label: "Vehicle 99480", confirmed: false });
  expect(result).toMatchObject({ verdict: "cannot-check", overruled: true });
});
