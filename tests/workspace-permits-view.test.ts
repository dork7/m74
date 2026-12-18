// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { PermitApi } from "../src/permits";
import { formatEmiratesId, humanize, mountPermitCards } from "../src/workspace-permits-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let api: { lookupIssue: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace").hidden = false;
  api = { lookupIssue: vi.fn() };
});

it("turns field names into labels and formats Emirates IDs", () => {
  expect(humanize("beneficiaryEmiratesId")).toBe("Beneficiary emirates id");
  expect(humanize("POD_TYPE")).toBe("Pod type");
  expect(humanize("zhoApplicationID")).toBe("Zho application id");
  expect(formatEmiratesId("784000000000000")).toBe("784-0000-0000000-0");
});

const lookupResult = {
  found: 1,
  lookups: [{
    emiratesId: "784000000000000",
    result: {
      emiratesId: "784000000000000",
      landing: {},
      permits: [
        { zhoApplicationId: "ZHO-1", beneficiaryEmiratesId: "784000000000001",
          summary: { zhoApplicationId: "ZHO-1", permitStatus: "Approved", remarks: "", vehicle: { plateNumber: "A 1" } },
          details: { data: { result: { permitNumber: "PP-2026-0001", attachments: [{ fileName: "report.pdf", mimeType: "application/pdf", content: "QUJD".repeat(60) }] } } } },
        { zhoApplicationId: "ZHO-2", beneficiaryEmiratesId: null, summary: { zhoApplicationId: "ZHO-2", permitStatus: "Expired" },
          details: { error: "timeout" } },
      ],
      pod: { "784000000000001": { data: { result: { podType: "Sample", cardStatus: "Active" } } } },
    },
  }],
};

it("uses a permit-number field for the label, falling back to the application ID", async () => {
  const { permitNumber } = await import("../src/workspace-permits-view");
  expect(permitNumber({ zhoApplicationId: "Z", summary: { PermitNo: 77 }, details: { error: "x" } })).toBe("77");
  expect(permitNumber({ zhoApplicationId: "Z", summary: {}, details: { data: { result: { permit: { permit_number: "PP-9" } } } } })).toBe("PP-9");
  expect(permitNumber({ zhoApplicationId: "Z", summary: { referenceNumber: "R-1" }, details: { data: { data: { itcReferenceNumber: "R-1" } } } })).toBe("R-1");
  expect(permitNumber({ zhoApplicationId: "Z", summary: {}, details: { data: { data: { itcReferenceNumber: "ITC-7" } } } })).toBe("ITC-7");
  expect(permitNumber({ zhoApplicationId: "Z", summary: {}, details: { error: "x" } })).toBe("Z");
});

it("shows one FAB per permit, labelled with the application ID, that opens a side sheet with the details", async () => {
  api.lookupIssue.mockResolvedValue(lookupResult);
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("issue with 784-0000-0000000-0");

  expect($("#permit-status").textContent).toContain("2 permits found");
  expect($("#permit-fabs").hidden).toBe(false);
  const all = [...document.querySelectorAll<HTMLButtonElement>(".permit-fab")];
  expect(all.map((fab) => fab.getAttribute("aria-label")!.split(" · ")[0])).toEqual([
    "Parking permit: ZHO-1", "Parking permit: ZHO-2", "PoD card: Details",
  ]);
  expect(all.every((fab) => fab.classList.contains("permit-fab-enter"))).toBe(true);
  expect(all.every((fab) => fab.style.getPropertyValue("--fab-enter-x").endsWith("px") &&
    fab.style.getPropertyValue("--fab-enter-y").endsWith("px"))).toBe(true);
  const fabs = all.slice(0, 2);

  fabs[0].click();
  const sheet = $<HTMLDialogElement>("#permit-sheet");
  expect(sheet.hasAttribute("open")).toBe(true);
  expect(fabs[0].getAttribute("aria-expanded")).toBe("true");
  expect($("#permit-sheet-title").textContent).toBe("Permit PP-2026-0001");
  expect($("#permit-sheet-subtitle").textContent).toBe("Application ZHO-1 · Beneficiary 784-0000-0000000-1 · Looked up for 784-0000-0000000-0");
  const body = $("#permit-sheet-body");
  expect(body.textContent).toContain("Permit status: Approved");
  expect(body.textContent).toContain("Plate number");
  expect(body.textContent).toContain("1 empty field hidden");
  expect(body.querySelector(".download")?.textContent).toBe("Download report.pdf");
  expect(body.textContent).toContain("Person of Determination details");
  expect(body.textContent).toContain("Card status: Active");
  expect(document.activeElement).toBe($("#permit-sheet-close"));

  sheet.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  expect(sheet.hasAttribute("open")).toBe(false);
  expect(document.activeElement).toBe(fabs[0]);

  fabs[1].click();
  expect($("#permit-sheet-title").textContent).toBe("Permit ZHO-2");
  expect(body.textContent).toContain("took too long");
  expect(body.textContent).toContain("PoD details weren't requested");
  $<HTMLButtonElement>("#permit-sheet-close").click();
  expect(sheet.hasAttribute("open")).toBe(false);
});

it("clears the FABs and closes the sheet on a new search", async () => {
  api.lookupIssue.mockResolvedValue(lookupResult);
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  document.querySelector<HTMLButtonElement>(".permit-fab")!.click();
  permits.clear();
  expect($("#permit-fabs").hidden).toBe(true);
  expect(document.querySelectorAll(".permit-fab")).toHaveLength(0);
  expect($("#permit-sheet").hasAttribute("open")).toBe(false);
  expect($("#permit-section").hidden).toBe(true);
});

// "Caption: label", without the Emirates ID subtitle (covered by its own test).
const fabLabels = () => [...document.querySelectorAll<HTMLButtonElement>(".permit-fab")].map((fab) => fab.getAttribute("aria-label")!.split(" · ")[0]);
const fabSubtitles = () => [...document.querySelectorAll<HTMLButtonElement>(".permit-fab")].map((fab) => fab.querySelector(".permit-fab-subtitle")?.textContent ?? null);

it("shows a No data found FAB for permits and the PoD card when there is no data, and opens an explanation", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 4, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: { success: false, data: {}, error: { code: "E1", descEn: "No records found" } }, permits: [],
    pod: { "784000000000000": { data: { success: false, status: "failure", data: {}, error: { code: "E2", descEn: "Card not found" } } } },
  } }] });
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permits: No data found", "PoD card: No data found"]);
  expect($("#permit-fabs").hidden).toBe(false);
  expect($("#permit-status").textContent).toContain("no parking permits found. 4 Emirates IDs found; showing the first 1.");

  const [noPermits, noPod] = [...document.querySelectorAll<HTMLButtonElement>(".permit-fab")];
  expect(noPermits.classList.contains("permit-fab-empty")).toBe(true);
  noPermits.click();
  expect($("#permit-sheet-title").textContent).toBe("No parking permits found");
  expect($("#permit-sheet-body").textContent).toContain("no parking permits for this Emirates ID");
  expect($("#permit-sheet-body").textContent).toContain("Permit service: No records found");
  noPod.click();
  expect($("#permit-sheet-title").textContent).toBe("No PoD card found");
  expect($("#permit-sheet-body").textContent).toContain("Permit service: Card not found");
});

it("always shows the PoD card FAB, with the card number when found, and Unavailable on errors", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, permits: [],
    pod: { "784000000000000": { data: { success: true, data: { podCardNo: "1234", fullNameEn: "Sample" } } } },
  } }] });
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permits: No data found", "PoD card: 1234"]);
  document.querySelectorAll<HTMLButtonElement>(".permit-fab")[1].click();
  expect($("#permit-sheet-title").textContent).toBe("PoD card 1234");
  expect($("#permit-sheet-body").textContent).toContain("Full name en");

  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, permits: [], pod: { "784000000000000": { error: "timeout" } },
  } }] });
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permits: No data found", "PoD card: Unavailable"]);

  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, permits: [], pod: { "784000000000000": { error: "not-found" } },
  } }] });
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permits: No data found", "PoD card: No data found"]);
});

it("shows an Unavailable FAB when a lookup fails, and only the status line when the service fails", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", error: "The permit service can't be reached." }] });
  await permits.show("x");
  expect($("#permit-status").textContent).toContain("784-0000-0000000-0: The permit service can't be reached.");
  expect(fabLabels()).toEqual(["Parking permits: Unavailable"]);
  document.querySelector<HTMLButtonElement>(".permit-fab")!.click();
  expect($("#permit-sheet-body").textContent).toContain("can't be reached");

  api.lookupIssue.mockRejectedValue(new Error("The permit service isn't configured."));
  await permits.show("x");
  expect($("#permit-status").textContent).toContain("isn't configured");
  expect($("#permit-fabs").hidden).toBe(true);
});

it("decides what counts as data", async () => {
  const { hasData } = await import("../src/workspace-permits-view");
  expect(hasData({ data: { success: true, data: { data: [{ a: 1 }] } } })).toBe(true);
  expect(hasData({ data: { success: true, data: { data: [] } } })).toBe(false);
  expect(hasData({ data: { success: false, data: { a: 1 } } })).toBe(false);
  expect(hasData({ data: { success: true, data: null } })).toBe(false);
  expect(hasData({ data: { fullNameEn: "x" } })).toBe(true);
  expect(hasData({ error: "not-found" })).toBe(false);
  expect(hasData(undefined)).toBe(false);
});

it("names attachments from their sibling Name field or name, works out the file type, and shows flags as Yes/No", async () => {
  const { attachmentMime, attachmentName } = await import("../src/workspace-permits-view");
  expect(attachmentName({ vehicleLicenceAttachmentName: "licence.pdf", vehicleLicenceAttachmentBase64: "x" }, "vehicleLicenceAttachmentBase64")).toBe("licence.pdf");
  expect(attachmentName({ name: "report.jpg", base64: "x" }, "base64")).toBe("report.jpg");
  expect(attachmentName({}, "rentalContractAttachmentBase64")).toBe("Rental contract attachment");
  expect(attachmentMime("x.PDF", "")).toBe("application/pdf");
  expect(attachmentMime("scan", "/9j/4AAQ")).toBe("image/jpeg");
  expect(attachmentMime("scan", "AAAA")).toBe("application/octet-stream");

  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, pod: {},
    permits: [{ zhoApplicationId: "Z-1", beneficiaryEmiratesId: null, summary: { referenceNumber: "R-100", isRenewable: "false", isEditable: "true" },
      details: { data: { success: true, data: { vehicleDetails: [{ plateNumber: "12345", vehicleLicenceAttachmentName: "licence.pdf", vehicleLicenceAttachmentBase64: "JVBER".repeat(60) }] } } } }],
  } }] });
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  const fab = document.querySelector<HTMLButtonElement>(".permit-fab")!;
  expect(fab.textContent).toContain("Z-1");
  fab.click();
  const body = $("#permit-sheet-body");
  expect(body.textContent).toContain("Is renewableNo");
  expect(body.textContent).toContain("Is editableYes");
  expect(body.querySelector(".download")?.textContent).toBe("Download licence.pdf");
  expect(body.textContent).not.toContain("Vehicle licence attachment name");
});

const applicationResponse = (applications: unknown[], lookups: unknown[] = []) =>
  ({ found: lookups.length, lookups, applicationsFound: applications.length, applications });

it("shows a permit FAB and the beneficiary's PoD card for an application ID in the issue", async () => {
  api.lookupIssue.mockResolvedValue(applicationResponse([{ applicationId: "PSMCD-000000001", result: {
    applicationId: "PSMCD-000000001",
    permit: { zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: "784000000000005", summary: null,
      details: { data: { success: true, data: { zhoApplicationId: "PSMCD-000000001", itcReferenceNumber: "R-7" } } } },
    pod: { "784000000000005": { data: { success: true, data: { podCardNo: "4321" } } } },
  } }]));
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("Permit PSMCD-000000001 is stuck");
  expect(fabLabels()).toEqual(["Parking permit: PSMCD-000000001", "PoD card: 4321"]);
  expect($("#permit-status").textContent).toContain("1 permit found");
  document.querySelector<HTMLButtonElement>(".permit-fab")!.click();
  expect($("#permit-sheet-title").textContent).toBe("Permit R-7");
  expect($("#permit-sheet-subtitle").textContent).toBe("Application PSMCD-000000001 · Beneficiary 784-0000-0000000-5 · Looked up by application ID");
});

it("shows No data found for an unknown application ID and for its PoD card, and Unavailable when the lookup fails", async () => {
  api.lookupIssue.mockResolvedValue(applicationResponse([
    { applicationId: "PSMCD-000000404", result: { applicationId: "PSMCD-000000404",
      permit: { zhoApplicationId: "PSMCD-000000404", beneficiaryEmiratesId: null, summary: null,
        details: { data: { success: false, data: {}, error: { descEn: "No records found" } } } }, pod: {} } },
    { applicationId: "PSMCD-000000500", code: "timeout", error: "The permit service took too long to respond. Try again." },
  ]));
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permit: No data found", "PoD card: No data found", "Parking permits: Unavailable"]);
  expect($("#permit-status").textContent).toContain("PSMCD-000000404: no permit request found.");
  const [noPermit, noPod] = document.querySelectorAll<HTMLButtonElement>(".permit-fab");
  noPermit.click();
  expect($("#permit-sheet-body").textContent).toContain("Permit service: No records found");
  noPod.click();
  expect($("#permit-sheet-body").textContent).toContain("No beneficiary Emirates ID came back");
});

it("shows each beneficiary's PoD card once across Emirates ID and application lookups", async () => {
  const pod = { "784000000000001": { data: { success: true, data: { podCardNo: "1111" } } } };
  api.lookupIssue.mockResolvedValue(applicationResponse(
    [{ applicationId: "PSMCD-000000001", result: { applicationId: "PSMCD-000000001", pod,
      permit: { zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: "784000000000001", summary: null,
        details: { data: { success: true, data: { itcReferenceNumber: "R-2" } } } } } }],
    [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, pod,
      permits: [{ zhoApplicationId: "ZHO-1", beneficiaryEmiratesId: "784000000000001", summary: { referenceNumber: "R-1" }, details: { error: "timeout" } }] } }],
  ));
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  expect(fabLabels()).toEqual(["Parking permit: ZHO-1", "PoD card: 1111", "Parking permit: PSMCD-000000001"]);
});

it("names application IDs the AI found, and stays hidden when an unannounced check finds nothing", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 0, lookups: [], applicationsFound: 0, applications: [], aiCheck: "used" });
  await permits.show("Download shows a blank page", false);
  expect($("#permit-section").hidden).toBe(true);
  expect(fabLabels()).toEqual([]);

  api.lookupIssue.mockResolvedValue(applicationResponse([{ applicationId: "PPOD-000000007", source: "ai", result: {
    applicationId: "PPOD-000000007", pod: {},
    permit: { zhoApplicationId: "PPOD-000000007", beneficiaryEmiratesId: null, summary: null,
      details: { data: { success: true, data: { itcReferenceNumber: "R-9" } } } },
  } }]));
  await permits.show("Application no ppod 000000007", false);
  expect($("#permit-section").hidden).toBe(false);
  expect($("#permit-status").textContent).toContain("Application ID found by AI: PPOD-000000007.");
  expect(fabLabels()).toEqual(["Parking permit: PPOD-000000007", "PoD card: No data found"]);
});

it("shows the beneficiary's Emirates ID under a permit FAB and the card holder's Emirates ID under a PoD FAB", async () => {
  api.lookupIssue.mockResolvedValue(lookupResult);
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("issue with 784-0000-0000000-0");
  expect(fabSubtitles()).toEqual(["Beneficiary 784-0000-0000000-1", null, "Emirates ID 784-0000-0000000-1"]);
  expect(document.querySelector(".permit-fab")!.getAttribute("aria-label")).toBe("Parking permit: ZHO-1 · Beneficiary 784-0000-0000000-1");

  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, permits: [], pod: { "784000000000000": { error: "not-found" } },
  } }] });
  await permits.show("x");
  expect(fabSubtitles()).toEqual([null, "Emirates ID 784-0000-0000000-0"]);
});

it("captions in-progress requests as Open request", async () => {
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: {
    emiratesId: "784000000000000", landing: {}, pod: {},
    permits: [
      { zhoApplicationId: "PSMCD-000000002", beneficiaryEmiratesId: null, summary: { isRequestOpen: "true" }, details: { error: "timeout" } },
      { zhoApplicationId: "PSMCD-000000003", beneficiaryEmiratesId: null, summary: { referenceNumber: "R-3", isRequestOpen: "false" }, details: { error: "timeout" } },
    ],
  } }] });
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  expect(fabLabels().slice(0, 2)).toEqual(["Open request: PSMCD-000000002", "Parking permit: PSMCD-000000003"]);
  document.querySelector<HTMLButtonElement>(".permit-fab")!.click();
  expect($("#permit-sheet-title").textContent).toBe("Open request PSMCD-000000002");
});

it("preserves the endpoint's failure code for rule checks", async () => {
  api.lookupIssue.mockRejectedValue(Object.assign(new Error("The permit service is not configured."), { code: "not-configured" }));
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  expect(await permits.show("Permit PSMCD-000000001")).toEqual({ lookupError: "not-configured" });
  expect($("#permit-status").textContent).toBe("The permit service is not configured.");
});

it("shows a loading FAB while the lookup runs, replaced by the results", async () => {
  let finish: (value: unknown) => void = () => undefined;
  api.lookupIssue.mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  const shown = permits.show("issue with 784-0000-0000000-0");
  expect($("#permit-fabs").hidden).toBe(false);
  const loading = $(".permit-fab-loading");
  expect(loading.getAttribute("role")).toBe("status");
  expect(loading.textContent).toContain("Loading…");
  expect(loading.querySelector(".permit-fab-spinner")).toBeTruthy();
  expect(loading.classList.contains("permit-fab-enter")).toBe(true);

  finish(lookupResult);
  await shown;
  expect(document.querySelector(".permit-fab-loading")).toBeNull();
  expect(fabLabels()).toEqual(["Parking permit: ZHO-1", "Parking permit: ZHO-2", "PoD card: Details"]);
  expect([...document.querySelectorAll("#permit-fabs .permit-fab")].every((fab) => fab.classList.contains("permit-fab-enter"))).toBe(true);
});

it("shows no loading FAB for an unannounced check, and clears it when the lookup fails", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockReturnValue(new Promise(() => {}));
  void permits.show("no visible id", false);
  expect(document.querySelector(".permit-fab-loading")).toBeNull();

  api.lookupIssue.mockRejectedValue(new Error("The permit service isn't configured."));
  await permits.show("issue with 784-0000-0000000-0");
  expect(document.querySelector(".permit-fab-loading")).toBeNull();
  expect($("#permit-fabs").hidden).toBe(true);
});

it("places the permit buttons in the Agent workspace heading, beside the title", () => {
  const fabs = $("#permit-fabs");
  expect(fabs.closest(".workspace-heading")?.querySelector("#workspace-title")?.textContent).toBe("Agent workspace");
});

it("shows a Vehicle FAB for a plate combination in the issue, and No data found when AD Police has no record", async () => {
  api.lookupIssue.mockResolvedValue({ found: 0, lookups: [], applicationsFound: 0, applications: [], vehicles: [
    { plateNumber: "11111", plateColorCode: "1", plateSourceCode: "1", plateKindCode: "1", trafficNumber: "1000000001",
      registration: { data: { success: true, data: { vehicleLicenseEndDate: "01/01/2027", vehicleModel: { vehicleModelEnglishDescription: "SAMPLE" } } } } },
    { plateNumber: "22222", plateColorCode: "2", plateSourceCode: "1", plateKindCode: "1", trafficNumber: null,
      registration: { data: { success: false, data: {}, error: { descEn: "No vehicle found" } } } },
  ] });
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("x");
  expect(fabLabels()).toEqual(["Vehicle: Plate 11111", "Vehicle: No data found"]);
  expect($("#permit-status").textContent).toContain("1 of 2 vehicles found at AD Police.");
  const [found, missing] = document.querySelectorAll<HTMLButtonElement>(".permit-fab");
  expect(found.classList.contains("permit-fab-enter")).toBe(true);
  expect(missing.classList.contains("permit-fab-enter")).toBe(true);
  expect(found.classList.contains("permit-fab-vehicle")).toBe(true);
  found.click();
  expect($("#permit-sheet-title").textContent).toBe("Vehicle · plate 11111");
  expect($("#permit-sheet-subtitle").textContent).toBe("plate 11111 · colour 1 · source 1 · kind 1 · traffic no. 1000000001");
  expect($("#permit-sheet-body").textContent).toContain("Vehicle license end date");
  missing.click();
  expect($("#permit-sheet-title").textContent).toBe("No vehicle found");
  expect($("#permit-sheet-body").textContent).toContain("Permit service: No vehicle found");
});

it("shows each permit vehicle's AD Police registration in the permit sheet", async () => {
  api.lookupIssue.mockResolvedValue({ found: 0, lookups: [], applicationsFound: 1, applications: [{ applicationId: "PSMCD-000000001", result: {
    applicationId: "PSMCD-000000001", pod: {},
    permit: { zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: null, summary: null,
      details: { data: { success: true, data: { itcReferenceNumber: "R-5" } } },
      vehicles: [
        { plateNumber: "11111", plateColorCode: "67", plateSourceCode: "1", plateKindCode: "1", trafficNumber: "1000000001",
          registration: { data: { success: true, data: { insuranceExpiryDate: "01/01/2027" } } } },
        { plateNumber: "", trafficNumber: null, registration: null },
      ] },
  } }] });
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("PSMCD-000000001");
  document.querySelector<HTMLButtonElement>(".permit-fab")!.click();
  const body = $("#permit-sheet-body").textContent;
  expect(body).toContain("Vehicle registration (AD Police) · plate 11111");
  expect(body).toContain("Insurance expiry date");
  expect(body).toContain("the plate details are incomplete, so AD Police wasn't asked");
});
