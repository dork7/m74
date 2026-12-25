import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe as group, expect, it } from "vitest";
import { describe, parseProbeArgs, runProbe, usage } from "../scripts/tamm-probe.mjs";
import { createTammClient, readOnlyPaths, readTammConfig } from "../src/server/tamm-client.mjs";

// Made-up values only: invalid Emirates IDs (year 0000), fictional names, plates and traffic numbers.
const applicant = "784000000000000";
const beneficiary = "784000000000003";
const secretValues = ["Test Person", "Sample Owner", applicant, beneficiary, "12345", "54321", "50000001", "50000002", "portal", "secret", "token-abc"];

const vehicles = [
  { trafficNumber: "50000001", plateNumber: "12345", plateSource: "1", plateKind: "2", plateColor: "34", ownerName: "Sample Owner" },
  { trafficNumber: "", plateNumber: "54321", plateSourceCode: "1", plateKindCode: "2", plateColorCode: "34" },
  { plateNumber: "", plateColor: "1" },
];

const responses = {
  getAuthToken: () => ({ data: { token: "token-abc" }, expires_in: 3600 }),
  parkingPermitLandingPage: () => ({ status: "Success", result: [{ zhoApplicationId: "PSMCD-000000001", beneficiaryEmiratesId: beneficiary, status: "Approved" }] }),
  getParkingPermitRequest: (query) => ({ success: true, data: {
    zhoApplicationId: query.get("zhoApplicationId"), beneficiaryEmiratesId: beneficiary, applicantName: "Test Person",
    permitStatus: "Awaiting Payment", vehicleDetails: vehicles,
  } }),
  getPODDetails: () => ({ result: { emiratesId: beneficiary, name: "Test Person" } }),
  "ADPolice/vehicle/platecombination": (query) => ({ success: true, data: {
    plateNumber: Number(query.get("plateNumber")), trafficNumber: "50000002", ownerNameEn: "Sample Owner", ownerEmiratesId: applicant,
    plateSourceCode: 1, plateSourceNameEn: "Abu Dhabi", plateKindCode: "2", plateKindDesc: "Private", plateColorCode: "34", plateColorNameEn: "Red",
    registrationStatus: "Active", expiryDate: "2027-01-01T00:00:00Z",
  } }),
};

/** A real client over a fake transport that records every path and refuses anything but the fake responses. */
function fakeClient() {
  const paths = [];
  const fetchImpl = async (url, init) => {
    const path = url.pathname.replace(/^\/zho\//, "");
    paths.push({ path, method: init.method });
    const respond = responses[path];
    return respond ? Response.json(respond(url.searchParams)) : new Response("{}", { status: 404 });
  };
  const client = createTammClient(readTammConfig({ TAMM_BASE_URL: "https://permits.example.test/zho", TAMM_USERNAME: "portal", TAMM_PASSWORD: "secret" }), { fetchImpl });
  return { client, paths };
}

async function probe(args) {
  const { client, paths } = fakeClient();
  const lines = [];
  const options = parseProbeArgs(args);
  const code = await runProbe(options, { client, environment: "staging", out: (line) => lines.push(line), err: (line) => lines.push(line) });
  return { code, text: lines.join("\n"), paths: paths.map(({ path }) => path), methods: new Set(paths.map(({ method }) => method)) };
}

const expectNoValues = (text) => secretValues.forEach((value) => expect(text).not.toContain(value));

group("tamm:probe options", () => {
  it("--application probes only the permit request and its vehicles' registrations", async () => {
    const { code, text, paths, methods } = await probe(["--application", "psmcd-000000001"]);
    expect(code).toBe(0);
    expect(new Set(paths)).toEqual(new Set(["getAuthToken", "getParkingPermitRequest", "ADPolice/vehicle/platecombination"]));
    expect(paths.filter((path) => path === "ADPolice/vehicle/platecombination")).toHaveLength(2);
    expect(methods).toEqual(new Set(["GET"]));
    expect(text).toContain("-- Vehicle 1: trafficNumber present --");
    expect(text).toContain("-- Vehicle 2: trafficNumber missing --");
    expect(text).toContain("-- Vehicle 3: trafficNumber missing --\nADPolice/vehicle/platecombination: not called (plate details incomplete)");
    expectNoValues(text);
  });

  it("--plate probes only the AD Police plate combination", async () => {
    const { code, text, paths } = await probe(["--plate", "12345", "--source", "1", "--kind", "2", "--color", "34"]);
    expect(code).toBe(0);
    expect(paths).toEqual(["getAuthToken", "ADPolice/vehicle/platecombination"]);
    expect(text).toContain("== ADPolice/vehicle/platecombination ==");
    expectNoValues(text);
  });

  it("an Emirates ID also prints each permit vehicle's registration structure", async () => {
    const { code, text, paths } = await probe([applicant, "--no-attachments"]);
    expect(code).toBe(0);
    expect(new Set(paths)).toEqual(new Set(["getAuthToken", "parkingPermitLandingPage", "getParkingPermitRequest", "ADPolice/vehicle/platecombination", "getPODDetails"]));
    expect(text).toContain("-- Vehicle 1: trafficNumber present --");
    expect(text).toContain('registrationStatus: string ("Active")');
    expectNoValues(text);
  });

  it("every path the probe calls is a read-only lookup", async () => {
    const runs = await Promise.all([[applicant], ["--application", "PSMCD-000000001"], ["--plate", "1", "--source", "1", "--kind", "1", "--color", "1"]].map(probe));
    runs.flatMap((run) => run.paths).forEach((path) => expect(readOnlyPaths.has(path)).toBe(true));
  });

  it("prints trafficNumber, names, Emirates IDs and plate numbers as type and presence only; codes and statuses are shown", async () => {
    const { text } = await probe(["--application", "PSMCD-000000001"]);
    expect(text).toContain("trafficNumber: string (present)");
    expect(text).toContain("plateNumber: string (present)");
    expect(text).toContain("plateNumber: number\n");
    expect(text).toContain("ownerName: string (present)");
    expect(text).toContain("ownerNameEn: string (present)");
    expect(text).toContain("applicantName: string (present)");
    expect(text).toContain("beneficiaryEmiratesId: string <Emirates ID>");
    expect(text).toContain("ownerEmiratesId: string <Emirates ID>");
    expect(text).toContain('permitStatus: string ("Awaiting Payment")');
    expect(text).toContain('plateSource: string ("1")');
    expect(text).toContain('plateKindCode: string ("2")');
    expect(text).toContain('plateColor: string ("34")');
    expect(text).toContain("plateSourceCode: number (1)");
    expect(text).toContain('plateSourceNameEn: string ("Abu Dhabi")');
    expect(text).toContain('plateKindDesc: string ("Private")');
    expect(text).toContain('plateColorNameEn: string ("Red")');
    expect(text).toContain("expiryDate: string <date>");
    expectNoValues(text);
  });

  it("prints short and language-suffixed spellings of personal keys as presence only, without their length", () => {
    const text = describe({ plateNo: "12345", trafficNo: "50000001", TCNumber: "60000001", tc_no: "", ownerNameEnglish: "Test Person",
      ownerNameArabic: "Test", plateNumberEn: "A 12345", plate_no_ar: "12345", trafficNumberAr: "50000001" });
    for (const key of ["plateNo", "trafficNo", "TCNumber", "ownerNameEnglish", "ownerNameArabic", "plateNumberEn", "plate_no_ar", "trafficNumberAr"]) {
      expect(text).toContain(`${key}: string (present)`);
    }
    expect(text).toContain('tc_no: string ""');
    expect(text).not.toMatch(/chars\)/);
    for (const value of ["12345", "50000001", "60000001", "Test Person", "A 12345"]) expect(text).not.toContain(value);
  });

  it("masks Emirates IDs, names and plate numbers whatever the key spelling", () => {
    const text = describe({ emirates_id: "not-an-id", fullNameAr: "Test Person", plate_number: "12345", name: "", list: [{ trafficNumber: "50000001" }, { trafficNumber: "" }] });
    expect(text).toContain("list: array(2) of {\n      trafficNumber: string (present)");
    expect(text).toContain("emirates_id: string (present)");
    expect(text).toContain("fullNameAr: string (present)");
    expect(text).toContain("plate_number: string (present)");
    expect(text).toContain('name: string ""');
    expectNoValues(text);
  });

  it("rejects unknown, missing, mixed or malformed options", () => {
    for (const args of [
      [], ["--bogus"], ["123"], [applicant, "extra"], [applicant, "--application", "PSMCD-000000001"],
      ["--application"], ["--application", "ZHO-1"], ["--plate", "12345", "--source", "1", "--kind", "2"],
      ["--plate", "12345", "--source", "1", "--kind", "2", "--color", "x"], ["--source", "1"],
      ["--plate", "12345", "--source", "1", "--kind", "2", "--color", "34", "--no-attachments"],
    ]) expect(parseProbeArgs(args), args.join(" ")).toBeNull();
  });

  it("a bad option prints the usage and exits 2 without calling the service", () => {
    const result = spawnSync(process.execPath, [join(import.meta.dirname, "../scripts/tamm-probe.mjs"), "--bogus"], { encoding: "utf8", env: { PATH: process.env.PATH } });
    expect(result.status).toBe(2);
    expect(result.stderr.trim()).toBe(usage);
    expect(result.stdout).toBe("");
  });
});
