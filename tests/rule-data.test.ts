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

it("keeps the fields a rule needs and withholds identity, contact, card and plate numbers, and attachments", () => {
  const text = ruleDataForModel(records, ["permit", "pod"]);
  for (const kept of ["Special Medical Case Parking Permit", "2025/01/31", '"isRequestOpen":"false"', '"plateSource":"2"', "Sample Car", "Sample Clinic", "2026/01/01", "PSMCD-000000001"]) {
    expect(text, kept).toContain(kept);
  }
  for (const withheld of ["784000000000001", "784000000000002", "SAMPLE PERSON", "اسم", "OWNER NAME", "sample.person@example.ae", "0501234567",
    "050 123 4567", "12345", "CHASSIS", "TRAFFIC", "1234\"", "QUJD", "report.pdf", "A".repeat(400)]) {
    expect(text, withheld).not.toContain(withheld);
  }
  expect(text).toContain("PoD card for [EMIRATES_ID]");
  expect(text).toContain("Call [PHONE]");
});

it("sends only the sources the rule chose", () => {
  expect(ruleDataForModel(records, ["pod"])).not.toContain("Parking Permit");
  expect(ruleDataForModel(records, ["permit"])).not.toContain("2026/01/01");
  expect(ruleDataForModel(records, [])).toBe("");
});
