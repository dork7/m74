import { expect, it } from "vitest";
import { scoreTexts, scoring } from "../src/server/text-scoring";
import { contentTerms } from "../src/server/issue-text";

const query = { queryTerms: new Set<string>(), queryVector: [1, 0], service: null };

it("uses the closer of the saved issue and its resolution, discounting the resolution", () => {
  // cos(query, [1, 1]) ≈ 0.707; cos(query, [1, 0.2]) ≈ 0.981.
  const [viaResolution, viaIssue, issueOnly] = scoreTexts([
    { searchText: "a", vector: [1, 1], resolutionVector: [1, 0.2], service: null },
    { searchText: "b", vector: [1, 0.2], resolutionVector: [1, 1], service: null },
    { searchText: "c", vector: [1, 1], service: null },
  ], query);
  expect(viaResolution).toMatchObject({ semanticVia: "resolution", semantic: Math.round((0.981 - scoring.resolutionDiscount) * 1000) / 1000 });
  expect(viaIssue).toMatchObject({ semanticVia: "issue", semantic: 0.981 });
  expect(issueOnly).toMatchObject({ semanticVia: "issue", semantic: 0.707 });
  expect(viaIssue.semantic!).toBeGreaterThan(viaResolution.semantic!);
});

it("reports no meaning similarity in key-terms-only mode", () => {
  const [score] = scoreTexts([{ searchText: "a", vector: [1, 0], resolutionVector: [1, 0], service: null }], { ...query, queryVector: undefined });
  expect(score).toMatchObject({ semantic: null, semanticVia: null });
});

it("does not treat a term shared by every candidate as problem evidence", () => {
  const scores = scoreTexts([
    { searchText: "renewal receipt is missing", vector: [1, 0], service: null },
    { searchText: "renewal payment is rejected", vector: [1, 0], service: null },
    { searchText: "renewal address is wrong", vector: [1, 0], service: null },
  ], { queryTerms: contentTerms("renewal confirmation is delayed"), queryVector: [1, 0], service: null });
  expect(scores.every((score) => score.sharedTerms.includes("renewal") && !score.hasProblemOverlap)).toBe(true);
});
