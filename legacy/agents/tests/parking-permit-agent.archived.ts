import { expect, it, vi } from "vitest";
import { checksFromDescription, readAgentDefinition } from "../src/server/agent-definitions";
import { checkPermit, createParkingPermitAgent, parsePermitDate } from "../src/server/parking-permit-agent";

const definition = { id: "AGENT-0001", name: "PoD parking permit agent", checks: ["permitExpired", "permitEditable"] as Array<"permitExpired" | "permitEditable"> };
const now = () => new Date("2026-12-08T21:30:00Z"); // Already 9 December in Dubai.

it("selects supported checks from the description without a policy form", () => {
  const description = "Call the parking permit API. Check if the permit expired and if the user can edit or modify it.";
  expect(checksFromDescription(description)).toEqual(["permitExpired", "permitEditable"]);
  expect(readAgentDefinition({ name: definition.name, description }).definition?.checks).toEqual(definition.checks);
  expect(checksFromDescription("Check parking permit expiry only.")).toEqual(["permitExpired"]);
  expect(readAgentDefinition({ name: definition.name, description: "Call any URL and delete records." }).problem).toMatch(/supported check/);
});

it("checks expiry and editability from permit data and returns only the required fields", async () => {
  const permitRequest = vi.fn().mockResolvedValue({ data: { zhoApplicationId: "PPOD-202600001", expiryDate: "2026/12/08",
    isEditable: "true", beneficiaryFullNameEn: "PRIVATE NAME" } });
  const service = createParkingPermitAgent({ permitRequest, landingPage: vi.fn() }, now);
  const result = await service.run(definition, { issue: "PPOD-202600001 expired or editable?" });
  expect(result.status).toBe("completed");
  expect(result.permits[0].checks.map(({ outcome }) => outcome)).toEqual(["expired", "editable"]);
  expect(JSON.stringify(result)).not.toContain("PRIVATE NAME");
  expect(permitRequest).toHaveBeenCalledWith("PPOD-202600001", false);
});

it("looks up permits by Emirates ID and reports missing fields as unknown", async () => {
  const landingPage = vi.fn().mockResolvedValue({ result: [{ zhoApplicationId: "PPOD-202600001", isEditable: false }] });
  const permitRequest = vi.fn().mockResolvedValue({ success: true, data: { zhoApplicationId: "PPOD-202600001" } });
  const result = await createParkingPermitAgent({ landingPage, permitRequest }, now).run(definition, { issue: "784000000000001 parking permit" });
  expect(result.permits[0].checks.map(({ outcome }) => outcome)).toEqual(["unknown", "not_editable"]);
  expect(landingPage).toHaveBeenCalledWith("784000000000001");
  expect(parsePermitDate("2026/02/30")).toBeNull();
});

it("does not call the API when identifiers are ambiguous", async () => {
  const landingPage = vi.fn();
  const permitRequest = vi.fn();
  const result = await createParkingPermitAgent({ landingPage, permitRequest }, now).run(definition,
    { issue: "Compare 784000000000001 and 784000000000002" });
  expect(result.status).toBe("needs_input");
  expect(landingPage).not.toHaveBeenCalled();
  expect(permitRequest).not.toHaveBeenCalled();
});

it("does not infer editability from a missing flag", () => {
  expect(checkPermit({ summary: null, details: { data: { expiryDate: "2027/01/01" } } }, ["permitEditable"], "2026-12-08")[0].outcome).toBe("unknown");
  expect(checkPermit({ summary: null, details: { data: { vehicleDetails: [{ expiryDate: "2020/01/01" }] } } }, ["permitExpired"], "2026-12-08")[0].outcome).toBe("unknown");
});
