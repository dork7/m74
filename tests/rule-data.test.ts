import { expect, it } from "vitest";
import type { DataRecord } from "../src/rules";
import { ruleDataForModel } from "../src/server/rule-data";

// Invalid fixture IDs (year 0000); never real Emirates IDs.
const records: DataRecord[] = [
  { source: "permit", status: "found", label: "Application PSMCD-000000001", record: {
    zhoApplicationId: "PSMCD-000000001", serviceNameEn: "Special Medical Case Parking Permit", expiryDate: "2025/01/31", isRequestOpen: "false",
    beneficiaryEmiratesId: "784000000000001", beneficiaryFullNameEn: "SAMPLE PERSON", requestorFullNameAr: "اسم", beneficiaryEmail: "sample.person@example.ae",
    requestorMobileNumber: "0501234567", entityName: "Sample Clinic", remarks: "Call 050 123 4567",
    medicalReportAttachment: { name: "report.pdf", base64: "QUJD" }, notes: "A".repeat(400),
    vehicleDetails: [{ plateNumber: "12345", plateSource: "2", chassisNumber: "CHASSIS", trafficNumber: "TRAFFIC", vehicleNameEn: "Sample Car",
      ownerNameEn: "OWNER NAME", ownerEmiratesId: "784000000000002", vehicleLicenceAttachmentBase64: "QUJD" }],
  } },
  { source: "pod", status: "found", label: "PoD card for 784000000000001", record: { podCardNo: "1234", fullNameEn: "SAMPLE PERSON", expiryDate: "2026/01/01", dob: "2000/01/01", mobileNo: "0501234567" } },
];

it("keeps customer fields including Emirates IDs, except attachments", () => {
  const text = ruleDataForModel(records, ["permit", "pod"]);
  for (const kept of ["Special Medical Case Parking Permit", "2025/01/31", '"isRequestOpen":"false"', '"plateSource":"2"', "Sample Car", "Sample Clinic", "2026/01/01", '"zhoApplicationId":"PSMCD-000000001"',
    "SAMPLE PERSON", "اسم", "OWNER NAME", "sample.person@example.ae", "0501234567", "12345", "CHASSIS", "TRAFFIC", '"podCardNo":"1234"', "A".repeat(400), "Call 050 123 4567", "784000000000001", "784000000000002"]) {
    expect(text, kept).toContain(kept);
  }
  for (const withheld of ["QUJD", "report.pdf"]) {
    expect(text, withheld).not.toContain(withheld);
  }
  expect(text).toContain("PoD card for 784000000000001");
  expect(text).toContain('"beneficiaryEmiratesId":"784000000000001"');
  expect(text).toContain("Call 050 123 4567");
});

it("rejects overlong complete data instead of truncating a record", () => {
  expect(() => ruleDataForModel([{ source: "permit", status: "found", label: "Application X", record: { note: "X".repeat(12_100) } }], ["permit"]))
    .toThrow("data-too-large");
});

it("keeps an Emirates ID even when the API sends it as a number in another field", () => {
  const text = ruleDataForModel([{ source: "permit", status: "found", label: "Application X", record: { id: 784000000000001, trafficNumber: 1000000667 } }], ["permit"]);
  expect(text).toContain('"id":784000000000001');
  expect(text).toContain('"trafficNumber":1000000667');
});

it("sends only the sources the rule chose", () => {
  expect(ruleDataForModel(records, ["pod"])).not.toContain("Parking Permit");
  expect(ruleDataForModel(records, ["permit"])).not.toContain("2026/01/01");
  expect(ruleDataForModel(records, [])).toBe("");
});
