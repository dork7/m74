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

it("shows one FAB per permit, titled with the permit number, that opens a side sheet with the details", async () => {
  api.lookupIssue.mockResolvedValue(lookupResult);
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await permits.show("issue with 784-0000-0000000-0");

  expect($("#permit-status").textContent).toContain("2 permits found");
  expect($("#permit-fabs").hidden).toBe(false);
  const fabs = [...document.querySelectorAll<HTMLButtonElement>(".permit-fab")];
  expect(fabs.map((fab) => fab.querySelector(".permit-fab-label")?.textContent)).toEqual(["PP-2026-0001", "ZHO-2"]);
  expect(fabs[0].getAttribute("aria-label")).toBe("Open permit PP-2026-0001");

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

it("shows per-ID errors, service errors and empty results in the status line, with no FABs", async () => {
  const permits = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", error: "The permit service can't be reached." }] });
  await permits.show("x");
  expect($("#permit-status").textContent).toBe("784-0000-0000000-0: The permit service can't be reached.");
  expect($("#permit-fabs").hidden).toBe(true);

  api.lookupIssue.mockRejectedValue(new Error("The permit service isn't configured."));
  await permits.show("x");
  expect($("#permit-status").textContent).toContain("isn't configured");

  api.lookupIssue.mockResolvedValue({ found: 4, lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [], pod: {} } }] });
  await permits.show("x");
  expect($("#permit-status").textContent).toBe("784-0000-0000000-0: no parking permits found. 4 Emirates IDs found; showing the first 1.");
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
  expect(fab.textContent).toContain("R-100");
  fab.click();
  const body = $("#permit-sheet-body");
  expect(body.textContent).toContain("Is renewableNo");
  expect(body.textContent).toContain("Is editableYes");
  expect(body.querySelector(".download")?.textContent).toBe("Download licence.pdf");
  expect(body.textContent).not.toContain("Vehicle licence attachment name");
});
