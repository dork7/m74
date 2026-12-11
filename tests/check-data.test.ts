import { expect, it } from "vitest";
import type { IssueLookupResponse } from "../src/permits";
import { checkDataText, checkRecords, findingConfirmed, maxCheckDataChars, readDate, uaeToday } from "../src/server/check-data";

const today = "2026-12-11";
const lookup = (pod: object, vehicles: IssueLookupResponse["vehicles"] = []): IssueLookupResponse => ({
  found: 1, applicationsFound: 0, applications: [], vehicles,
  lookups: [{ emiratesId: "784-1990-1234567-1", result: { emiratesId: "784199012345671", permits: [], pod: { "784199012345671": { data: { success: true, data: pod } } } } }],
} as unknown as IssueLookupResponse);

it("reads UAE dates day first and gives today's date in the UAE", () => {
  expect(readDate("16/04/2025")).toBe("2025-04-16");
  expect(readDate("2027/11/24")).toBe("2027-11-24");
  expect(readDate("not a date")).toBeNull();
  // 21:30 UTC on 10 December is already 11 December in the UAE (UTC+4).
  expect(uaeToday(new Date("2026-12-10T21:30:00Z"))).toBe("2026-12-11");
});

it("drops attachments, reduces personal fields to presence, masks identifiers and marks dates", () => {
  const [permit, record] = checkRecords(lookup({
    expiryDate: "16/04/2025", renewalDate: "2027/01/01", issued: today, statusEn: "Active",
    fullNameEn: "Sample Person", mobileNumber: "", email: "a@b.ae", podCardNo: "41687",
    attachmentFile: "QkFTRTY0", notes: "Call 050 123 4567 about 784-1990-1234567-1",
  }), today);
  // A lookup with no permits is evidence too: "no permit is linked" resolutions need it.
  expect(permit).toMatchObject({ ref: "R1", source: "permit", status: "not-found" });
  expect(record).toMatchObject({ ref: "R2", source: "pod", status: "found" });
  expect(record.data).toEqual({
    expiryDate: "16/04/2025 (before today)", renewalDate: "2027/01/01 (after today)", issued: `${today} (today)`, statusEn: "Active",
    fullNameEn: "[PROVIDED]", mobileNumber: "[EMPTY]", email: "[PROVIDED]", podCardNo: "[PROVIDED]",
    notes: "Call [PHONE] about [EMIRATES_ID]",
  });
  const text = checkDataText([record]);
  expect(text).toContain("R2 · PoD card · lookup found");
  expect(text).not.toMatch(/784|Sample Person|QkFTRTY0|41687/);
});

it("turns AD Police registrations into vehicle records", () => {
  const records = checkRecords(lookup({ expiryDate: "2027/01/01" }, [
    { plateNumber: "12345", trafficNumber: null, registration: { data: { success: true, data: { registrationExpiry: "2025/01/01", ownerEnglishName: "Owner" } } } },
    { plateNumber: "777", trafficNumber: null, registration: { error: "not-found" } },
    { plateNumber: "9", trafficNumber: null, registration: null },
  ]), today);
  expect(records.map(({ ref, source, status, label }) => ({ ref, source, status, label }))).toEqual([
    { ref: "R1", source: "permit", status: "not-found", label: "Parking permit" },
    { ref: "R2", source: "pod", status: "found", label: "PoD card for 784199012345671" },
    { ref: "R3", source: "vehicle", status: "found", label: "Vehicle 12345" },
    { ref: "R4", source: "vehicle", status: "not-found", label: "Vehicle 777" },
    { ref: "R5", source: "vehicle", status: "failed", label: "Vehicle 9" },
  ]);
  expect(records[2].data).toEqual({ registrationExpiry: "2025/01/01 (before today)", ownerEnglishName: "[PROVIDED]" });
});

it("confirms a cited value only when that record holds it under that field", () => {
  const records = checkRecords(lookup({ card: { expiryDate: "16/04/2025" }, statusEn: "Active" }), today);
  expect(findingConfirmed(records, { record: "R2", field: "expiryDate", value: "16/04/2025" })).toBe(true);
  expect(findingConfirmed(records, { record: "R2", field: "pod.ExpiryDate", value: "16/04/2025 (before today)" })).toBe(true);
  expect(findingConfirmed(records, { record: "R2", field: "statusEn", value: "active" })).toBe(true);
  expect(findingConfirmed(records, { record: "R2", field: "expiryDate", value: "16/04/2026" })).toBe(false);
  expect(findingConfirmed(records, { record: "R1", field: "expiryDate", value: "16/04/2025" })).toBe(false);
  expect(findingConfirmed(records, { record: "R2", field: "card", value: "[object Object]" })).toBe(false);
});

it("refuses data too large for one prompt", () => {
  const records = checkRecords(lookup({ remarks: "x".repeat(maxCheckDataChars) }), today);
  expect(() => checkDataText(records)).toThrow("data-too-large");
});

it("confirms evidence only from the kind of record the claim is about", () => {
  const records = checkRecords(lookup({ expiryDate: "16/04/2025" }), today);
  expect(findingConfirmed(records, { record: "R2", field: "expiryDate", value: "16/04/2025" }, "pod")).toBe(true);
  expect(findingConfirmed(records, { record: "R2", field: "expiryDate", value: "16/04/2025" }, "permit")).toBe(false);
});
