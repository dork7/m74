import { describe, expect, it } from "vitest";
import { confirmApplicationIds, contentTerms, expandForSearch, findApplicationIds, findPlateQueries, findEmiratesIds, findMentionedService, maskApplicationIds, maskIdentifiers, prepareIssue } from "../src/server/issue-text";

const example = `Dear Team,

Incident created from Case: CD0878112 - I am facing an issue when using the Issue Parking Permit for People of Determination with Special Medical Case service, as I am unable to add my Dubai vehicle plate number to complete the application. Kindly investigate the issue and assist me in adding the vehicle plate number so I can proceed with the application. plate : S-90569-DUBAI`;

describe("identifier masking", () => {
  it.each([
    ["plate : S-90569-DUBAI", "plate : [PLATE]", "plates"],
    ["Dubai A 12345", "[PLATE]", "plates"],
    ["AD 1 12345", "[PLATE]", "plates"],
    ["12345 / Sharjah 3", "[PLATE]", "plates"],
    ["plate no. 45678", "plate no. [PLATE]", "plates"],
    ["784-0000-0000000-0", "[EMIRATES_ID]", "emiratesIds"],
    ["784000000000000", "[EMIRATES_ID]", "emiratesIds"],
    ["050 123 4567", "[PHONE]", "phones"],
    ["+971 4 123 4567", "[PHONE]", "phones"],
    ["sample.person@example.ae", "[EMAIL]", "emails"],
  ] as const)("masks %s", (input, expected, kind) => {
    const { masked, counts } = maskIdentifiers(input);
    expect(masked).toBe(expected);
    expect(counts[kind]).toBe(1);
  });

  it.each([
    "Incident created from Case: CD0878112",
    "Version 2 released for Dubai",
    "unable to add my Dubai vehicle plate number to complete the application",
    "Reference INC0012345 was closed",
  ])("leaves %s unchanged", (input) => {
    expect(maskIdentifiers(input).masked).toBe(input);
  });
});

describe("issue preparation", () => {
  it("removes contact-centre framing only from matching text", () => {
    const input = "The user would like to report a technical issue on the TAMM platform. When attempting to download the permit, a blank page appears, preventing the user from continuing.";
    const prepared = prepareIssue(input);
    expect(prepared.masked).toBe(input);
    expect(prepared.searchText).not.toMatch(/would like to report|when attempting to|preventing the user from/i);
    expect(prepared.searchText).toMatch(/download the permit.*blank page/i);
  });
  it("keeps the case number, masks the plate, and strips boilerplate from the search text", () => {
    const prepared = prepareIssue(example);
    expect(prepared.masked).toContain("CD0878112");
    expect(prepared.masked).toContain("plate : [PLATE]");
    expect(prepared.masked).not.toContain("S-90569");
    expect(prepared.sourceCase).toBe("CD0878112");
    expect(prepared.counts).toEqual({ emiratesIds: 0, plates: 1, phones: 0, emails: 0 });
    expect(prepared.searchText).not.toMatch(/dear team|incident created|kindly investigate|CD0878112|\[PLATE\]/i);
    expect(prepared.searchText).toContain("unable to add my Dubai vehicle plate number");
  });

  it("leaves the ticket's framing sentence out of the search text, keeping only the problem", () => {
    const ticket = "Dear Team,\n\nThe user has reported a technical issue while applying for a Parking Permit for People of Determination with Specific Needs.\n\nThe OTP code sent by SMS never arrives.\n\nKindly investigate and advise.";
    const prepared = prepareIssue(ticket);
    expect(prepared.searchText).toBe("The OTP code sent by SMS never arrives");
    expect(prepared.masked).toContain("Specific Needs");
    expect(prepareIssue("The user has reported a technical issue while applying for a POD permit where the payment page is blank.").searchText)
      .toBe("where the payment page is blank");
  });

  it("detects the service named in the issue, preferring a known service", () => {
    expect(prepareIssue(example).mentionedService)
      .toBe("Issue Parking Permit for People of Determination with Special Medical Case");
    expect(findMentionedService("Problem with the pod parking permit today", ["POD Parking Permit"]))
      .toBe("POD Parking Permit");
    expect(findMentionedService("No service named here")).toBeNull();
  });

  it("reduces text to stemmed content terms without stop words or bare numbers", () => {
    expect([...contentTerms("I am unable to add vehicles 2024 parking")]).toEqual(["add", "vehicle", "park"]);
  });
});

it("finds the Emirates IDs written in an issue, de-duplicated across spellings", () => {
  expect(findEmiratesIds("EID 784-0000-0000000-0, again 784000000000000, and 784 0000 0000000 1; not 1784000000000002"))
    .toEqual(["784000000000000", "784000000000001"]);
  expect(findEmiratesIds("No ID here")).toEqual([]);
});

it("lists each distinct masked value with its token and how often it appeared", () => {
  const { redactions, counts } = prepareIssue("EID 784-0000-0000000-0 and again 784-0000-0000000-0, plate : S-90569-DUBAI, call 050 123 4567");
  expect(redactions).toEqual([
    { kind: "emiratesIds", value: "784-0000-0000000-0", token: "[EMIRATES_ID]", count: 2 },
    { kind: "phones", value: "050 123 4567", token: "[PHONE]", count: 1 },
    { kind: "plates", value: "S-90569-DUBAI", token: "[PLATE]", count: 1 },
  ]);
  expect(counts).toEqual({ emiratesIds: 2, plates: 1, phones: 1, emails: 0 });
  expect(prepareIssue("Nothing personal").redactions).toEqual([]);
});

it("finds permit application IDs, keeps them as written, and leaves them out of the search text", () => {
  expect(findApplicationIds("Apps PSMCD-000000001, ppsed-000000002 and PSMCD-000000001 again; not XPSMCDXX-000000003, AB-000000005 or PSMCD-0000000041"))
    .toEqual(["PSMCD-000000001", "PPSED-000000002"]);
  expect(findApplicationIds("The permit download shows a blank page.\n\nApplication Number: PPOD-000000006")).toEqual(["PPOD-000000006"]);
  const prepared = prepareIssue("Permit PSMCD-041234567 for the vehicle is stuck in review");
  expect(prepared.applicationIds).toEqual(["PSMCD-041234567"]);
  // Nine digits starting with 0 look like a landline; inside an application ID they aren't masked as one.
  expect(prepared.masked).toBe("Permit PSMCD-041234567 for the vehicle is stuck in review");
  expect(prepared.counts.phones).toBe(0);
  expect(prepared.searchText).toBe("Permit for the vehicle is stuck in review");
});

it("keeps only AI candidates written in the text, in canonical form, and never case numbers", () => {
  const text = "Application no ppod 000000007 (old ref PSMCD000000008), case CD0878112, see [PHONE]";
  expect(confirmApplicationIds(text, ["PPOD 000000007", "psmcd-000000008", "FAKE-123456789", "CD0878112", "[PHONE]", 42, "PPOD-000000007"]))
    .toEqual(["PPOD-000000007", "PSMCD-000000008"]);
  expect(confirmApplicationIds("Reference XPPOD000000007", ["PPOD000000007"])).toEqual([]);
});

it("finds incident numbers such as INC33234 apart from case numbers, keeps them, and leaves them out of the search text", () => {
  const prepared = prepareIssue("Incident INC33234 created from Case: CD0878112 - the permit download shows a blank page");
  expect(prepared.incident).toBe("INC33234");
  expect(prepared.sourceCase).toBe("CD0878112");
  expect(prepared.masked).toContain("INC33234");
  expect(prepared.searchText).not.toMatch(/INC33234|CD0878112/);
  expect(prepareIssue("ref inc0012345").incident).toBe("INC0012345");
  expect(prepareIssue("INC123 is too short, XINC33234 isn't one").incident).toBeNull();
});

it("searches POD, PoD and People of Determination as one name", () => {
  expect(expandForSearch("Unable to apply for POD card")).toBe("Unable to apply for People of Determination (POD) card");
  expect(expandForSearch("a 'People of Determination' card")).toBe("a 'People of Determination (POD)' card");
  expect(expandForSearch("People of Determination (PoD) permit")).toBe("People of Determination (POD) permit");
  expect(expandForSearch("podcast and IPOD")).toBe("podcast and IPOD");
  const shared = [...contentTerms("POD card")].filter((term) => contentTerms("People of Determination card").has(term));
  expect(shared).toEqual(expect.arrayContaining(["people", "determination", "pod", "card"]));
});

it("finds plate combinations written as JSON or key: value fields, and masks plate and traffic numbers", () => {
  const json = `{
  "trafficNumber": "1000000001",
  "plateNumber": "11111",
  "plateColorCode": 1,
  "plateSourceCode": 1,
  "plateKindCode": 1
}`;
  expect(findPlateQueries(json)).toEqual([{ plateNumber: "11111", plateColorCode: "1", plateSourceCode: "1", plateKindCode: "1", trafficNumber: "1000000001" }]);
  expect(findPlateQueries("plate_number=22222 plate_color=67 plate_source=1 plate_kind=1; plateNumber: 33333, plateColorCode: 2, plateSourceCode: 1, plateKindCode: 1"))
    .toEqual([
      { plateNumber: "22222", plateColorCode: "67", plateSourceCode: "1", plateKindCode: "1", trafficNumber: null },
      { plateNumber: "33333", plateColorCode: "2", plateSourceCode: "1", plateKindCode: "1", trafficNumber: null },
    ]);
  // Incomplete: no kind code.
  expect(findPlateQueries('"plateNumber": "11111", "plateColorCode": 1, "plateSourceCode": 1')).toEqual([]);

  const { masked, redactions } = maskIdentifiers(json);
  expect(masked).toContain('"plateNumber": "[PLATE]"');
  expect(masked).toContain('"trafficNumber": "[TRAFFIC_NUMBER]"');
  expect(masked).toContain('"plateColorCode": 1');
  expect(redactions.map(({ value, token }) => [value, token])).toEqual([["11111", "[PLATE]"], ["1000000001", "[TRAFFIC_NUMBER]"]]);
  expect(prepareIssue(json).searchText).not.toMatch(/PLATE|TRAFFIC/);
});

it("names the emirates written in an issue, in English or Arabic, ignoring links", async () => {
  const { findEmirates } = await import("../src/server/issue-text");
  expect(findEmirates("I am unable to add my Dubai vehicle plate number")).toEqual(["Dubai"]);
  expect(findEmirates("unable to connect to Abu Dhabi Police; my car is from Sharjah")).toEqual(["Abu Dhabi", "Sharjah"]);
  expect(findEmirates("لا أستطيع إضافة لوحة سيارتي من دبي")).toEqual(["Dubai"]);
  expect(findEmirates("سيارة مسجلة في أبوظبي")).toEqual(["Abu Dhabi"]);
  // Hostnames and query strings say nothing about the customer's vehicle.
  expect(findEmirates("https://api-prod-az.tamm.abudhabi/gateway/x?plateSourceCode=1 failed")).toEqual([]);
  expect(findEmirates("The address field is required")).toEqual([]);
});

it("names what an issue is about (vehicle, contact details, address, payment, documents), ignoring links", async () => {
  const { findSubjects } = await import("../src/server/issue-text");
  expect(findSubjects("When adding a vehicle, the system can't connect to Abu Dhabi Police.")).toEqual(["vehicle details"]);
  expect(findSubjects("TAMM says the contact details are incorrect despite the correct email address and phone number."))
    // "email address" is contact details, not an address.
    .toEqual(["contact details"]);
  expect(findSubjects("I receive an error to select a valid location; the address details were incomplete.")).toEqual(["the address"]);
  expect(findSubjects("لا أستطيع إضافة لوحة سيارتي")).toEqual(["vehicle details"]);
  expect(findSubjects("رقم الجوال غير صحيح")).toEqual(["contact details"]);
  expect(findSubjects("The payment failed and I want a refund")).toEqual(["payment"]);
  expect(findSubjects("The medical report upload fails")).toEqual(["documents"]);
  expect(findSubjects("https://x.tamm.abudhabi/adPolice/vehicle/platecombination?plateNumber=1 returns an error")).toEqual([]);
  expect(findSubjects("Unable to renew the card")).toEqual([]);
  expect(findSubjects("When attempting to download the permit, a blank white page is displayed.")).toEqual(["downloading the permit"]);
  expect(findSubjects("لا أستطيع تنزيل التصريح")).toEqual(["downloading the permit"]);
});

describe("maskApplicationIds", () => {
  it.each([
    ["dashed", "PSMCD-000000001"],
    ["run together", "PSMCD000000001"],
    ["separated by a space", "PSMCD 000000001"],
    ["separated by an underscore", "PPOD_000000002"],
    ["lowercase dashed", "psmcd-000000001"],
    ["lowercase run together", "ppsed000000003"],
    ["lowercase separated by a space", "psmcd 000000001"],
    ["with an unknown lowercase code, dashed", "dmt-000000061"],
    ["with an unknown title-case code, dashed", "Abcde-000000062"],
    ["with an unknown title-case code and a space", "Xyzab 000000003"],
    ["by an unknown service code in capitals", "PABCD 000000021"],
    ["separated by two spaces", "PSMCD  000000011"],
    ["separated by a tab", "PSMCD\t000000012"],
    ["separated by a dot", "PSMCD.000000013"],
    ["separated by a slash", "PSMCD/000000014"],
    ["separated by a space and a hyphen", "PSMCD - 000000015"],
    ["separated by a colon and a space", "PSMCD: 000000063"],
    ["lowercase, separated by a colon", "psmcd:000000064"],
    ["separated by #", "PSMCD#000000041"],
    ["with the digits in parentheses", "PSMCD (000000024)"],
    ["with fullwidth letters and digits", "ＰＳＭＣＤ－０００００００１６"],
    ["with grouped digits", "PSMCD 000 000 017"],
    ["with a double space inside the digit groups", "PSMCD 000  000 023"],
    ["with hyphen-grouped digits", "PPOD-000-000-018"],
    ["with Arabic-Indic digits", "PSMCD-٠٠٠٠٠٠٠١٩"],
    ["with Eastern Arabic-Indic digits", "PPOD ۰۰۰۰۰۰۰۲۰"],
    ["with a zero-width space", "PSMCD\u200B000000025"],
    ["with a soft hyphen", "PSMCD\u00AD000000026"],
    ["with a zero-width joiner inside the digits", "PSMCD-0000\u200D00027"],
    ["with an ordinary word joined by a hyphen", "sent-000000028"],
    ["broken across a line after a hyphen", "PSMCD-\n000000201"],
    ["broken across a line", "PPOD\n000000202"],
    ["broken across a line with CRLF and indentation", "Xyzab\r\n   000000205"],
    ["with five spaces before the digits", "psmcd     000000203"],
    ["with a tab and spaces before the digits", "PSMCD \t   000000206"],
    ["with comma-grouped digits", "PSMCD 000,000,204"],
    ["with wide spaces inside the digit groups", "PSMCD 000     000   207"],
  ])("masks an application ID written %s", (_form, id) => {
    const { masked, count } = maskApplicationIds(`Renew once application ${id} is closed.`);
    expect(masked.replace(")", "")).toBe("Renew once application [APPLICATION_ID] is closed.");
    expect(count).toBe(1);
  });

  it("masks an ID followed by punctuation and a count", () => {
    expect(maskApplicationIds("Application PSMCD-000000022, 2 vehicles.").masked).toBe("Application [APPLICATION_ID], 2 vehicles.");
  });

  it("keeps ordinary words, amounts, case and incident numbers, and other number shapes as written", () => {
    const text = "Call number 000000001 or permit 000000002, the 000000003; sent 000000001, batch 000000001, about 000000001; " +
      "AED 1,000,000.00, AED 125,000,000, VAT 100 200 300, UAE 2024 12345, CALL 000000013, PERMIT 000000014, NOTE\n\n\n000000015; " +
      "AED 125,000,000.00, AED     125,000,000, VAT\n100 200 300, note\n000000016, CALL\n\n000000017, total 000,000,018; " +
      "REQ000000004, REQ-000000001, INC-000000005, ritm 000000006, SR 000000007, renewal 000000007, PSMCD 00000001, " +
      "PSMCD 0000 00000, PSMCD0000000011 and XPSMCDX000000008.";
    expect(maskApplicationIds(text)).toEqual({ masked: text, count: 0 });
  });
});
