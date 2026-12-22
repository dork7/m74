import { describe, expect, it } from "vitest";
import { confirmApplicationIds, contentTerms, expandForSearch, findApplicationIds, findEmiratesIds, findMentionedService, maskIdentifiers, prepareIssue } from "../src/server/issue-text";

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

  it("leaves the ticket's framing sentence out of the problem text but keeps it in the search text", () => {
    const ticket = "Dear Team,\n\nThe user has reported a technical issue while applying for a Parking Permit for People of Determination with Specific Needs.\n\nThe OTP code sent by SMS never arrives.\n\nKindly investigate and advise.";
    const prepared = prepareIssue(ticket);
    expect(prepared.problemText).toBe("The OTP code sent by SMS never arrives");
    expect(prepared.searchText).toContain("Specific Needs");
    expect(prepareIssue("The user has reported a technical issue while applying for a POD permit where the payment page is blank.").problemText)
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
