import { describe, expect, it } from "vitest";
import { inputLimits } from "../src/limits";
import { importFlags, importReasons, nearDuplicateOverlap, previewResolutions, splitResolutions } from "../src/server/resolution-import";

// Synthetic text only: invented Emirates IDs, application numbers and case numbers.
const inventedEmiratesId = "784-0000-0000000-0";
const inventedApplicationId = "PSMCD-000000001";

const block = (issueType: string, when: string, outcome: string) =>
  `Issue type: ${issueType}\nWhen: ${when}\nCheck: permit status\nOutcome: ${outcome}\nExplanation: The customer can apply again once the earlier request is closed.`;

describe("splitResolutions", () => {
  it("splits spec blocks separated by a blank line or ---", () => {
    const blank = `${block("Renew permit", "the permit has expired", "Reply to the customer")}\n\n${block("Add a vehicle", "the vehicle is not registered", "Assign to the team")}`;
    const divided = `${block("Renew permit", "the permit has expired", "Reply")}\n---\n${block("Add a vehicle", "no vehicle", "Assign")}`;
    expect(splitResolutions(blank)).toHaveLength(2);
    expect(splitResolutions(divided)).toHaveLength(2);
  });

  it("splits raw paragraphs, --- separators, and numbered or bulleted lists", () => {
    expect(splitResolutions("First resolution text\n\nSecond resolution text")).toEqual(["First resolution text", "Second resolution text"]);
    expect(splitResolutions("First resolution\n---\nSecond resolution\n***\nThird resolution")).toHaveLength(3);
    expect(splitResolutions("1. First resolution\ncontinued here\n2) Second resolution")).toEqual(["First resolution continued here", "Second resolution"]);
    expect(splitResolutions("- First resolution\n• Second resolution")).toEqual(["First resolution", "Second resolution"]);
  });
});

describe("previewResolutions", () => {
  it("reads the block fields and keeps the text word for word", () => {
    const [entry] = previewResolutions(block("Renew permit", "the permit has expired", "Reply to the customer")).entries;
    expect(entry.status).toBe("save");
    expect(entry.fields).toMatchObject({ issueType: "Renew permit", when: "the permit has expired", check: "permit status", outcome: "Reply to the customer" });
    expect(entry.text).toContain("Explanation: The customer can apply again once the earlier request is closed.");
  });

  it("saves each raw paragraph and numbered list item as its own entry", () => {
    const paragraphs = previewResolutions("Ask the customer to upload a clear copy of the medical report.\n\nThe permit download works again after clearing the browser cache.");
    expect(paragraphs.counts).toMatchObject({ toSave: 2, merged: 0, skipped: 0 });
    const list = previewResolutions("1. Ask the customer to upload a clear copy of the medical report.\n2. The permit download works again after clearing the browser cache.");
    expect(list.entries.map((entry) => entry.text)).toEqual([
      "Ask the customer to upload a clear copy of the medical report.",
      "The permit download works again after clearing the browser cache.",
    ]);
  });

  it("skips a greeting-only entry with a reason", () => {
    const result = previewResolutions("Good morning, thank you!\n\nAsk the customer to upload a clear copy of the medical report.");
    expect(result.entries[0]).toMatchObject({ status: "skipped", reason: importReasons.empty });
    expect(result.counts).toMatchObject({ toSave: 1, skipped: 1 });
  });

  it("merges a near-duplicate into the first entry and reports it", () => {
    expect(nearDuplicateOverlap).toBeGreaterThan(0);
    const result = previewResolutions("Renew the expired parking permit through the online portal.\n\nRenew the expired parking permit through the online portal today.");
    expect(result.entries[1]).toMatchObject({ status: "merged", mergedInto: 0, reason: importReasons.merged(0) });
    expect(result.counts).toMatchObject({ toSave: 1, merged: 1 });
  });

  it("skips an exact duplicate of a stored entry", () => {
    const stored = "Renew the expired parking permit through the online portal.";
    const result = previewResolutions(`${stored}\n\nAsk the customer to upload a clear copy of the medical report.`, [stored]);
    expect(result.entries[0]).toMatchObject({ status: "skipped", reason: importReasons.duplicate });
    expect(result.counts.toSave).toBe(1);
  });

  it("skips entries longer than the Source resolution limit", () => {
    const [entry] = previewResolutions("Renew the permit online. ".repeat(inputLimits.sourceResolution)).entries;
    expect(entry).toMatchObject({ status: "skipped", reason: importReasons.tooLong });
  });

  it("flags a placeholder-worthy date, reference and count, but still saves the entry", () => {
    const [entry] = previewResolutions("Dear Team, please assist me. The permit can be renewed after 5 June 2027; case CD0000001 waited 3 days.").entries;
    expect(entry.status).toBe("save");
    expect(entry.text).not.toContain("Dear Team");
    expect(entry.text).toContain("5 June 2027");
    expect(entry.flags).toEqual([importFlags.date, importFlags.reference, importFlags.count]);
  });

  it("masks an invented Emirates ID and application number before anything could be stored, and flags the entry", () => {
    const result = previewResolutions(`Renew the permit for ${inventedEmiratesId} once application ${inventedApplicationId} is closed.`);
    const [entry] = result.entries;
    expect(entry.status).toBe("save");
    expect(entry.text).toContain("[EMIRATES_ID]");
    expect(entry.text).toContain("[APPLICATION_ID]");
    expect(JSON.stringify(result)).not.toContain(inventedEmiratesId);
    expect(JSON.stringify(result)).not.toContain(inventedApplicationId);
    expect(entry.flags).toContain(importFlags.masked);
  });
});

it("skips a near-duplicate of a stored entry", () => {
  const stored = "Renew the expired parking permit through the online portal.";
  const [entry] = previewResolutions("Renew the expired parking permit through the online portal today.", [stored]).entries;
  expect(entry).toMatchObject({ status: "skipped", reason: importReasons.nearSaved });
});

it("masks application IDs written without the hyphen before anything could be stored", () => {
  const result = previewResolutions("Renew once applications PSMCD000000001 and ppod 000000002 are closed.");
  expect(result.entries[0].text).toBe("Renew once applications [APPLICATION_ID] and [APPLICATION_ID] are closed.");
  expect(result.entries[0].flags).toContain(importFlags.masked);
});

it("masks application IDs whatever the spacing, separator, width or digits before whitespace is collapsed", () => {
  const ids = ["PSMCD  000000011", "PSMCD\t000000012", "PSMCD.000000013", "PSMCD/000000014", "ＰＳＭＣＤ０００００００１５", "PSMCD 000 000 016", "PSMCD-٠٠٠٠٠٠٠١٧"];
  const result = previewResolutions(ids.map((id) => `Renew the permit once application ${id} is closed by the team.`).join("\n\n"));
  expect(result.entries.map((entry) => entry.text)).toEqual(ids.map(() => "Renew the permit once application [APPLICATION_ID] is closed by the team."));
  expect(JSON.stringify(result)).not.toMatch(/0000000|٠٠٠|０００/);
});

it("keeps ordinary words before a number and case prefixes as written", () => {
  const [entry] = previewResolutions("The letter was sent 000000001 times in batch 000000002; see REQ-000000003.").entries;
  expect(entry.text).toBe("The letter was sent 000000001 times in batch 000000002; see REQ-000000003.");
});

it("masks application IDs with any code case, a colon, # or parentheses, and keeps amounts and lines apart", () => {
  const ids = ["dmt-000000061", "Abcde-000000062", "Xyzab 000000003", "psmcd:000000064", "PSMCD#000000041", "PSMCD (000000024)", "PSMCD 000  000 023"];
  const result = previewResolutions(ids.map((id, index) => `Step ${index + 1}: close application ${id} before the team renews the permit.`).join("\n\n"));
  expect(JSON.stringify(result)).not.toMatch(/0000000|000 {1,2}000/);
  const [kept] = previewResolutions("The fee is AED 125,000,000 and VAT 100 200 300 applies.\nNOTE\n000000015 is the batch size for the permit queue.").entries;
  expect(kept.text).toContain("AED 125,000,000");
  expect(kept.text).toContain("VAT 100 200 300");
  expect(kept.text).toContain("NOTE\n000000015");
});

it("masks application IDs wrapped onto the next line, after a long run of spaces, or grouped with commas", () => {
  const result = previewResolutions("Close application PSMCD-\n000000201 and PPOD\n000000202 first.\n\nThen close psmcd     000000203 and PSMCD 000,000,204 before the permit renews.");
  expect(result.entries.map((entry) => entry.text)).toEqual([
    "Close application [APPLICATION_ID] and [APPLICATION_ID] first.",
    "Then close [APPLICATION_ID] and [APPLICATION_ID] before the permit renews.",
  ]);
  expect(JSON.stringify(result)).not.toMatch(/00000020|000,000/);
});
