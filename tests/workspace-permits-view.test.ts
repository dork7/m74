// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import type { PermitApi } from "../src/permits";
import { formatEmiratesId, humanize, mountPermitCards } from "../src/workspace-permits-view";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let api: { lookupIssue: ReturnType<typeof vi.fn> };

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  api = { lookupIssue: vi.fn() };
});

it("turns field names into labels and formats Emirates IDs", () => {
  expect(humanize("beneficiaryEmiratesId")).toBe("Beneficiary emirates id");
  expect(humanize("POD_TYPE")).toBe("Pod type");
  expect(humanize("zhoApplicationID")).toBe("Zho application id");
  expect(formatEmiratesId("784000000000000")).toBe("784-0000-0000000-0");
});

it("renders one card per permit and per beneficiary, with badges, sections, downloads and hidden empty fields", async () => {
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{
    emiratesId: "784000000000000",
    result: {
      emiratesId: "784000000000000",
      landing: {},
      permits: [
        { zhoApplicationId: "ZHO-1", beneficiaryEmiratesId: "784000000000001",
          summary: { zhoApplicationId: "ZHO-1", permitStatus: "Approved", remarks: "", vehicle: { plateNumber: "A 1" } },
          details: { data: { result: { permitNumber: "P-1", attachments: [{ fileName: "report.pdf", mimeType: "application/pdf", content: "QUJD".repeat(60) }] } } } },
        { zhoApplicationId: "ZHO-2", beneficiaryEmiratesId: "784000000000001", summary: { zhoApplicationId: "ZHO-2", permitStatus: "Expired" },
          details: { error: "timeout" } },
      ],
      pod: { "784000000000001": { data: { result: { podType: "Sample", cardStatus: "Active" } } } },
    },
  }] });
  const cards = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  await cards.show("issue with 784-0000-0000000-0");

  expect($("#permit-section").hidden).toBe(false);
  expect($("#permit-cards").textContent).toContain("Emirates ID 784-0000-0000000-0");
  expect($("#permit-cards").textContent).toContain("2 permits found.");
  const rendered = [...document.querySelectorAll(".permit-card")];
  expect(rendered).toHaveLength(3);
  expect(rendered[0].textContent).toContain("Permit 1 of 2");
  expect(rendered[0].textContent).toContain("Permit status: Approved");
  expect(rendered[0].textContent).toContain("Plate number");
  expect(rendered[0].textContent).toContain("1 empty field hidden");
  expect(rendered[0].querySelector(".download")?.textContent).toBe("Download report.pdf");
  expect(rendered[1].textContent).toContain("took too long");
  expect(rendered[2].textContent).toContain("PoD details");
  expect(rendered[2].textContent).toContain("Card status: Active");
  expect(rendered[2].textContent).toContain("Pod type");
});

it("shows per-ID errors, service errors and empty results", async () => {
  const cards = mountPermitCards($("#permit-section"), api as unknown as PermitApi);
  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", error: "The permit service can't be reached." }] });
  await cards.show("x");
  expect($("#permit-cards").textContent).toContain("can't be reached");

  api.lookupIssue.mockRejectedValue(new Error("The permit service isn't configured."));
  await cards.show("x");
  expect($("#permit-status").textContent).toContain("isn't configured");

  api.lookupIssue.mockResolvedValue({ found: 1, lookups: [{ emiratesId: "784000000000000", result: { emiratesId: "784000000000000", landing: {}, permits: [], pod: {} } }] });
  await cards.show("x");
  expect($("#permit-cards").textContent).toContain("No parking permits found");

  cards.clear();
  expect($("#permit-section").hidden).toBe(true);
});
