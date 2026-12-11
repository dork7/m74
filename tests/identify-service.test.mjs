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
