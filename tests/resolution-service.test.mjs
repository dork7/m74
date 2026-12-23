import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { openResolutionStore } from "../src/server/resolution-store.mjs";
import { createResolutionService } from "../src/server/resolution-service";

// Fake embeddings: one dimension per topic, so issues about the same topic are
// near-identical in meaning even when they share no words.
const topics = [
  ["dubai-plate", /dubai|دبي|car registered in another emirate/i],
  ["upload", /upload|attachment|medical report/i],
  ["payment", /payment|card|refund/i],
];
function fakeVector(text) {
  return [...topics.map(([, pattern]) => (pattern.test(text) ? 1 : 0)), 0.05];
}

let directory;
let store;
let models;

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), "resolution-service-"));
  store = openResolutionStore(join(directory, "resolved.sqlite"));
  models = {
    embedModel: () => "fake-embed",
    embedTexts: vi.fn(async (texts) => texts.map(fakeVector)),
    summaryModel: () => "fake-summary",
    summarizeMatch: vi.fn(async (_issue, references) => `Matches [${references[0].id}]. Call 050 123 4567.`),
  };
});

afterEach(async () => {
  store.close();
  await rm(directory, { recursive: true, force: true });
});

const dubaiIssue = "Incident created from Case: CD0878112 - unable to add my Dubai vehicle plate number in the parking permit application. plate : S-90569-DUBAI";
const dubaiResolution = "User cannot add Dubai based vehicles; the business rules do not allow it.";

describe("resolution service", () => {
  it("returns NOT_FOUND with no references when nothing is saved", async () => {
    const service = createResolutionService(store, models);
    const result = await service.find("Payment failed while renewing");
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.references).toEqual([]);
  });

  it("keeps a same-template, different-problem ticket as a near miss", async () => {
    const service = createResolutionService(store, models);
    await service.add({
      issue: "The user would like to report a technical issue on the TAMM platform. The PoD parking permit cannot accept a vehicle plate when attempting to submit, preventing the user from completing the application.",
      resolution: "Check the entered plate category.",
    });
    const result = await service.find("The user would like to report a technical issue on the TAMM platform. The PoD parking permit opens a blank white page when attempting to download, preventing the user from obtaining the file.");
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.suggestion).toBeNull();
    expect(result.references).toHaveLength(1);
    expect(result.references[0].hasProblemOverlap).toBe(false);
  });

  it("suggests a genuinely reworded problem with shared specific terms", async () => {
    const service = createResolutionService(store, models);
    const { id } = await service.add({
      issue: "The permit download opens a blank white page.", resolution: "Retry the download after refreshing the browser.",
    });
    const result = await service.find("Downloading the permit shows a blank page.");
    expect(result.outcome).toBe("SUGGESTED");
    expect(result.suggestion?.id).toBe(id);
  });

  it("saves masked text with vectors and suggests the stored resolution word for word for a reworded issue", async () => {
    const service = createResolutionService(store, models);
    const { id, embedded } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    await service.add({ issue: "Medical report upload fails", resolution: "Compress the PDF under 5 MB." });
    expect(embedded).toBe(true);
    const [saved] = store.list().filter((entry) => entry.id === id);
    expect(saved.issue).toContain("CD0878112");
    expect(saved.issue).not.toContain("S-90569");
    expect(saved.sourceCase).toBe("CD0878112");

    const result = await service.find("لا أستطيع إضافة لوحة سيارتي من دبي");
    expect(result.mode).toBe("HYBRID");
    expect(result.outcome).toBe("SUGGESTED");
    expect(result.suggestion?.id).toBe(id);
    expect(result.suggestion?.resolution).toBe(dubaiResolution);
    expect(result.suggestion?.sharedTerms).toEqual(expect.arrayContaining(["plate", "dubai"]));
    expect(result.references[1].score).toBeLessThan(result.threshold);
  });

  it("reports conflicting resolutions instead of choosing one", async () => {
    const service = createResolutionService(store, models);
    await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    await service.add({ issue: "Cannot add Dubai plate to the parking permit", resolution: "Fixed in the latest release; ask the customer to retry." });
    const result = await service.find("Dubai vehicle plate rejected in parking permit");
    expect(result.outcome).toBe("CONFLICTING");
    expect(result.suggestion).toBeNull();
    expect(result.references).toHaveLength(2);
  });

  it("suggests the best match when it is far ahead of a runner-up that also clears the threshold", async () => {
    // Contact-details texts are identical in meaning to the query; the address case is related but further away.
    models.embedTexts.mockImplementation(async (texts) => texts.map((text) => (/mobile/i.test(text) ? [1, 0] : [0.75, 0.661])));
    const service = createResolutionService(store, models);
    const { id: contact } = await service.add({
      issue: "TAMM says my contact details are wrong: mobile, email and address.",
      resolution: "Update your mobile number, email and address, then submit your request again.",
    });
    const { id: address } = await service.add({
      issue: "Error asking for a valid location; the address details were incomplete.",
      resolution: "Add your new address details in the service form to continue with your application.",
    });
    const result = await service.find("TAMM says my contact details are wrong: mobile, email and address.");
    const [best, runnerUp] = result.references;
    expect([best.id, runnerUp.id]).toEqual([contact, address]);
    expect(runnerUp.score).toBeGreaterThanOrEqual(result.threshold);
    expect(best.score - runnerUp.score).toBeGreaterThanOrEqual(result.conflictMargin);
    expect(result.outcome).toBe("SUGGESTED");
    expect(result.suggestion.id).toBe(contact);
  });

  it("treats near-identical resolutions as agreement, not conflict", async () => {
    const service = createResolutionService(store, models);
    await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    await service.add({ issue: "Cannot add Dubai plate to the parking permit", resolution: `  ${dubaiResolution.toUpperCase()} ` });
    expect((await service.find("Dubai vehicle plate rejected in parking permit")).outcome).toBe("SUGGESTED");
  });

  it("falls back to key terms when embeddings fail, and backfills vectors later", async () => {
    const service = createResolutionService(store, models);
    models.embedTexts.mockRejectedValue(new Error("runtime-unavailable"));
    const { embedded } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    expect(embedded).toBe(false);

    const keywordOnly = await service.find("unable to add Dubai vehicle plate number to parking permit");
    expect(keywordOnly.mode).toBe("KEYWORD_ONLY");
    expect(keywordOnly.outcome).toBe("SUGGESTED");
    expect(keywordOnly.references[0].semantic).toBeNull();
    expect(keywordOnly.references[0].sharedTerms).toEqual(expect.arrayContaining(["dubai", "plate", "vehicle"]));

    models.embedTexts.mockImplementation(async (texts) => texts.map(fakeVector));
    const hybrid = await service.find("Dubai car plate registered in another emirate is rejected");
    expect(hybrid.mode).toBe("HYBRID");
    expect(hybrid.outcome).toBe("SUGGESTED");
    expect(store.active()[0].embedModel).toBe("fake-embed");
  });

  it("gives a bonus for the same service and excludes deactivated issues", async () => {
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution, service: "POD Parking Permit" });
    // A longer search: short ones ("Dubai plate problem") can already score 100%, leaving no room for the bonus.
    const query = "Cannot register a Dubai plate for my mother online";
    const withService = await service.find(query, "pod parking permit");
    const without = await service.find(query);
    expect(withService.references[0].serviceMatch).toBe(true);
    expect(withService.references[0].score).toBeGreaterThan(without.references[0].score);

    expect(service.deactivate(id)).toBe(true);
    expect(service.deactivate(id)).toBe(false);
    expect((await service.find("Dubai plate problem")).references).toEqual([]);
    expect(service.list().issues[0].active).toBe(false);
  });

  it("edits a resolution, keeps the previous text, and re-embeds it", async () => {
    const service = createResolutionService(store, models);
    await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    const { id } = await service.add({ issue: "Cannot add Dubai plate to the parking permit", resolution: "Fixed in the latest release." });
    expect((await service.find("Dubai vehicle plate rejected in parking permit")).outcome).toBe("CONFLICTING");

    const edited = await service.editResolution(id, `${dubaiResolution} Call 050 123 4567.`);
    expect(edited).toMatchObject({ id, resolution: `${dubaiResolution} Call [PHONE].`, updatedAt: expect.any(String) });
    expect(store.history(id)).toEqual([{ previousResolution: "Fixed in the latest release.", editedAt: edited.updatedAt, editedBy: null }]);
    expect(store.list().find((entry) => entry.id === id).updatedAt).toBe(edited.updatedAt);

    // Same advice now (similar vectors, near-identical text), so the conflict is gone.
    const after = await service.find("Dubai vehicle plate rejected in parking permit");
    expect(after.outcome).toBe("SUGGESTED");
    expect(after.references.find((reference) => reference.id === id).updatedAt).toBe(edited.updatedAt);

    expect((await service.editResolution(id, edited.resolution)).updatedAt).toBeNull();
    expect(store.history(id)).toHaveLength(1);
    service.deactivate(id);
    expect(await service.editResolution(id, "Anything")).toBeUndefined();
  });

  it("clears the resolution vector when re-embedding fails, and backfills it on the next lookup", async () => {
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    models.embedTexts.mockRejectedValueOnce(new Error("runtime-unavailable"));
    await service.editResolution(id, "Ask the customer to retry with a card.");
    expect(store.active()[0].resolutionVector).toBeNull();
    await service.find("Dubai plate problem");
    expect(store.active()[0].resolutionVector).not.toBeNull();
  });

  it("masks personal identifiers in saved resolutions and AI summaries", async () => {
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: "Call the customer on 050 123 4567." });
    expect(store.list()[0].resolution).toBe("Call the customer on [PHONE].");

    const explained = await service.explain("Dubai plate issue", [id, "RES-9999"]);
    expect(explained).toEqual({ summary: `Matches [${id}]. Call [PHONE].`, model: "fake-summary" });
    expect(models.summarizeMatch).toHaveBeenCalledWith("Dubai plate issue", [expect.objectContaining({ id })]);
    await expect(service.explain("Dubai plate issue", ["RES-9999"])).rejects.toThrow("no-references");
  });
  // Two issues about adding a vehicle to the same permit read alike to an embedding model whichever emirate
  // they name, so the fake model here sees them as identical in meaning.
  const sameMeaning = async (texts) => texts.map(() => [1, 0, 0, 0.05]);
  const adPoliceIssue = "When adding a vehicle to the parking permit application, the system says it is unable to connect to Abu Dhabi Police.";

  it("sets aside a saved case about another emirate's vehicle instead of suggesting it", async () => {
    models.embedTexts.mockImplementation(sameMeaning);
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    const result = await service.find(adPoliceIssue);
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.suggestion).toBeNull();
    const [reference] = result.references;
    expect(reference.id).toBe(id);
    expect(reference.score).toBeGreaterThanOrEqual(result.threshold);
    expect(reference.emirates).toEqual({ saved: ["Dubai"], pasted: ["Abu Dhabi"] });
  });

  it("suggests a case that fits ahead of a higher-scoring one about another emirate", async () => {
    models.embedTexts.mockImplementation(sameMeaning);
    const service = createResolutionService(store, models);
    const { id: dubai } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    const { id: police } = await service.add({ issue: "Police service connection error.", resolution: "Raise it with the AD Police integration team." });
    const result = await service.find(adPoliceIssue);
    // The Dubai case shares more words, so it scores higher, but it is about another emirate.
    expect(result.references.find((reference) => reference.id === dubai).score)
      .toBeGreaterThan(result.references.find((reference) => reference.id === police).score);
    expect(result.outcome).toBe("SUGGESTED");
    expect(result.suggestion.id).toBe(police);
    expect(result.references.map((reference) => reference.id)).toEqual([police, dubai]);
  });

  it("still suggests a case about the same emirate, and one when the issue names no emirate", async () => {
    models.embedTexts.mockImplementation(sameMeaning);
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    const same = await service.find("Cannot add my Dubai car; the error mentions Abu Dhabi Police.");
    expect(same.suggestion.id).toBe(id);
    expect(same.references[0].emirates).toEqual({ saved: ["Dubai"], pasted: ["Abu Dhabi", "Dubai"] });
    const unnamed = await service.find("Unable to add my vehicle plate number to the parking permit application.");
    expect(unnamed.suggestion.id).toBe(id);
    expect(unnamed.references[0].emirates).toEqual({ saved: ["Dubai"], pasted: [] });
    // An emirate written inside a plate still counts, although the plate itself is masked.
    const inPlate = await service.find("Unable to add my vehicle, plate : S-90569-DUBAI");
    expect(inPlate.maskedIssue).not.toContain("DUBAI");
    expect(inPlate.references[0].emirates.pasted).toEqual(["Dubai"]);
  });
  it("sets aside a saved case about a different subject (vehicle details) for a contact-details issue", async () => {
    models.embedTexts.mockImplementation(sameMeaning);
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: adPoliceIssue, resolution: "AD Police has no vehicle with these plate details; check them against the registration card." });
    const result = await service.find("TAMM says the contact details are incorrect despite the correct email address and phone number, so the card can't be renewed.");
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.references[0].id).toBe(id);
    expect(result.references[0].subjects).toEqual({ saved: ["vehicle details"], pasted: ["contact details"] });
    // The same case is still suggested for another vehicle issue.
    const vehicle = await service.find("Cannot add my vehicle plate to the permit");
    expect(vehicle.suggestion.id).toBe(id);
  });
  it("sets aside a case about a subject the pasted issue doesn't mention, however alike the ticket wording", async () => {
    models.embedTexts.mockImplementation(sameMeaning);
    const service = createResolutionService(store, models);
    const template = "The user would like to report a technical issue on the TAMM platform with the Parking Permit for People of Determination application.";
    const { id } = await service.add({ issue: `${template} The vehicle can't be added.`, resolution: "Check the plate details against the vehicle registration card." });
    const vague = await service.find(`${template} The application is stuck after approval.`);
    expect(vague.outcome).toBe("NOT_FOUND");
    expect(vague.references[0]).toMatchObject({ id, subjects: { saved: ["vehicle details"], pasted: [] } });
    const download = await service.find(`${template} Downloading the approved permit shows a blank white page.`);
    expect(download.outcome).toBe("NOT_FOUND");
    expect(download.references[0].subjects).toEqual({ saved: ["vehicle details"], pasted: ["downloading the permit"] });
  });
  it("asks the local model whether a saved resolution fits the issue, sending and returning only masked text", async () => {
    models.checkResolutionFit = vi.fn(async () => ({ fits: "no", reason: "This is about plates; the customer called from 050 123 4567 about a download." }));
    const service = createResolutionService(store, models);
    const { id } = await service.add({ issue: dubaiIssue, resolution: dubaiResolution });
    const verdict = await service.checkFit("The approved permit shows a blank page. Call me on 050 123 4567.", id);
    expect(verdict).toEqual({ id, fits: "no", reason: "This is about plates; the customer called from [PHONE] about a download.", model: "fake-summary" });
    const [maskedIssue, reference] = models.checkResolutionFit.mock.calls[0];
    expect(maskedIssue).toBe("The approved permit shows a blank page. Call me on [PHONE].");
    expect(reference).toMatchObject({ id, resolution: dubaiResolution });
    expect(reference.issue).not.toContain("S-90569");
    await expect(service.checkFit("Anything", "RES-9999")).rejects.toThrow("no-references");
  });
});

describe("ticket template framing", () => {
  const framing = "Dear Team,\n\nThe user has reported a technical issue while applying for a Parking Permit for People of Determination with Specific Needs.\n\n";
  const downloadIssue = "Dear Team,\n\nThe user would like to report a technical issue on the TAMM platform. The application for a Parking Permit for People of Determination has been approved; however, when attempting to download the permit, a blank white page is displayed, preventing the download.";
  const downloadResolution = "Assign the ticket to Q-Mobility; the permit document is being pushed to the TAMM AD-locker.";
  // Fake meaning: texts that still carry the template are near-identical, so only dropping it keeps them apart.
  const framed = /technical issue|applying for/i;
  const framingModels = (vector) => ({ ...models, embedTexts: vi.fn(async (texts) => texts.map((text) => (framed.test(text) ? [1, 0, 0] : vector(text)))) });

  it("embeds and scores only the problem, for new and saved issues alike", async () => {
    const local = framingModels((text) => (/download|AD-locker/i.test(text) ? [0, 1, 0] : [0, 0, 1]));
    const service = createResolutionService(store, local);
    await service.add({ issue: downloadIssue, resolution: downloadResolution });
    const result = await service.find(`${framing}The payment page shows a blank screen after the fee is paid and no receipt is sent.\n\nKindly investigate and advise.`);
    for (const [texts] of local.embedTexts.mock.calls) expect(texts.join(" ")).not.toMatch(framed);
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.references[0].score).toBeLessThan(result.threshold);
  });

  it("does not count common interface words such as page or error as a shared problem", async () => {
    const service = createResolutionService(store, framingModels(() => [0, 1, 0])); // Same meaning for every problem.
    await service.add({ issue: downloadIssue, resolution: downloadResolution });
    const mapPage = await service.find(`${framing}The map page does not load and shows an error.`);
    expect(mapPage.outcome).toBe("NOT_FOUND");
    expect(mapPage.references[0]).toMatchObject({ hasProblemOverlap: false });
    expect(mapPage.references[0].score).toBeGreaterThanOrEqual(mapPage.threshold);
    const duplicate = await service.find("The permit was approved but downloading it shows only a white blank page.");
    expect(duplicate.outcome).toBe("SUGGESTED");
  });

  it("gives a template-only ticket no resolution", async () => {
    const service = createResolutionService(store, framingModels(() => [0, 1, 0]));
    await service.add({ issue: downloadIssue, resolution: downloadResolution });
    const result = await service.find(`${framing}The OTP code sent by SMS never arrives, so the user cannot sign the declaration.\n\nKindly investigate and advise.`);
    expect(result.outcome).toBe("NOT_FOUND");
    expect(result.suggestion).toBeNull();
  });

  it("skips a higher candidate without a shared problem term and suggests the genuine match below it", async () => {
    // The twin is closer in meaning (0.92 vs 0.88 style), but shares only template and service words.
    const vector = (text) => (/medical report/i.test(text) ? [0, 0.93, 0.37] : [0, 1, 0]);
    const service = createResolutionService(store, { ...models, embedTexts: vi.fn(async (texts) => texts.map(vector)) });
    const { id: twin } = await service.add({ issue: `${framing}The vehicle cannot be added to the application.`, resolution: "Check the plate category." });
    const { id: genuine } = await service.add({ issue: "Medical report upload rejected as an unsupported file type.", resolution: "Upload a PDF under 5 MB." });
    const result = await service.find(`${framing}The medical report upload is rejected when submitting the application.`);
    expect(result.outcome).toBe("SUGGESTED");
    expect(result.suggestion?.id).toBe(genuine);
    expect(result.references.map(({ id }) => id)).toEqual([genuine, twin]);
    expect(result.references[1]).toMatchObject({ hasProblemOverlap: false });
  });
});
