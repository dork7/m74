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

it("scores a short search on its specific terms, not on generic words like card or application alone", () => {
  const candidates = [
    { searchText: "error to select a valid location on the People of Determination card application", vector: null, resolutionText: "The address details were incomplete.", service: null },
    { searchText: "cannot add a Dubai plate to the parking permit application", vector: null, service: null },
  ];
  const score = (text: string) => scoreTexts(candidates, { queryTerms: contentTerms(text), queryVector: undefined, service: null }).map((entry) => entry.keyword);
  // "address" is only in the resolution text; "incorrect" is in no candidate, so a two-term search ignores it.
  expect(score("incorrect address")).toEqual([1, 0]);
  expect(score("dubai plate")).toEqual([0, 1]);
  // Generic words only: every term counts with the usual weights, so both candidates share "application".
  expect(score("application issue")[0]).toBe(score("application issue")[1]);
  // Three specific terms: unknown ones count, so "update my address in my profile" isn't a strong match.
  expect(score("update address profile")[0]).toBeLessThan(0.5);
});

it("does not treat a term shared by every candidate as problem evidence", () => {
  const scores = scoreTexts([
    { searchText: "renewal receipt is missing", vector: [1, 0], service: null },
    { searchText: "renewal payment is rejected", vector: [1, 0], service: null },
    { searchText: "renewal address is wrong", vector: [1, 0], service: null },
  ], { queryTerms: contentTerms("renewal confirmation is delayed"), queryVector: [1, 0], service: null });
  expect(scores.every((score) => score.sharedTerms.includes("renewal") && !score.hasProblemOverlap)).toBe(true);
});
