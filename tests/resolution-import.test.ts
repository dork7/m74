import { expect, it } from "vitest";
import { previewResolutions, splitResolutions } from "../src/server/resolution-import";

it("splits spec blocks and keeps their fields", () => {
  const text = "Issue type: Permit\nWhen: The permit expired\nCheck: Read expiry\nOutcome: Renew the permit\nExplanation: The customer can apply again.\n\nIssue type: Card\nWhen: Card expired\nCheck: Read card\nOutcome: Renew the card\nExplanation: Apply online.";
  expect(splitResolutions(text)).toHaveLength(2);
  const entries = previewResolutions(text).entries;
  expect(entries[0].fields).toMatchObject({ issueType: "Permit", outcome: "Renew the permit" });
});

it("splits numbered, bulleted, divider, and blank line entries", () => {
  expect(splitResolutions("1. First resolution\ncontinued here\n2) Second resolution")).toEqual(["First resolution continued here", "Second resolution"]);
  expect(splitResolutions("- First resolution\n• Second resolution")).toEqual(["First resolution", "Second resolution"]);
  expect(splitResolutions("First resolution\n---\nSecond resolution\n***\nThird resolution")).toHaveLength(3);
  expect(splitResolutions("First resolution\n\nSecond resolution")).toHaveLength(2);
});

it("masks identifiers, removes boilerplate, and flags details without rewriting them", () => {
  const result = previewResolutions("Dear Team, please assist me. Renew permit for 784-1990-1234567-1 by 15 April 2026; case CD1234567 needs 3 days.");
  expect(result.entries[0].text).toContain("[EMIRATES_ID]");
  expect(result.entries[0].text).not.toContain("Dear Team");
  expect(result.entries[0].text).toContain("CD1234567");
  expect(result.entries[0].flags).toHaveLength(4);
});

it("skips boilerplate and exact duplicates, and merges high overlap", () => {
  const text = "Please assist me\n\nRenew the expired parking permit through the online portal.\n\nRenew the expired parking permit through the online portal.\n\nRenew the expired parking permit through the online portal today.";
  const entries = previewResolutions(text).entries;
  expect(entries.map((entry) => entry.status)).toEqual(["skipped", "save", "skipped", "merged"]);
  expect(previewResolutions("Renew the expired parking permit through the online portal.", [entries[1].text]).counts.skipped).toBe(1);
  expect(previewResolutions("Good morning, thank you!").counts.skipped).toBe(1);
});
