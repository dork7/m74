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
