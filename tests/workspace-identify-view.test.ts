// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { mountIdentify, type CandidateVerdict, type IdentifyAnalysis } from "../src/workspace-identify-view";
import { mountWorkspaceTabs } from "../src/workspace-resolution-view";
import type { DataCheckResult } from "../src/identify-data-render";

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let find: ReturnType<typeof vi.fn<(issue: string) => Promise<{ mode: "HYBRID" | "KEYWORD_ONLY"; candidates: ReturnType<typeof candidate>[] }>>>;
let analyze: ReturnType<typeof vi.fn<(issue: string, verdicts: CandidateVerdict[]) => Promise<IdentifyAnalysis>>>;
let checkData: ReturnType<typeof vi.fn<(issue: string, id: string) => Promise<DataCheckResult>>>;
let checkFit: ReturnType<typeof vi.fn<(issue: string, id: string) => Promise<{ id: string; fits: "yes" | "no" | "unclear"; reason: string; model: string }>>>;
const candidate = (id: string, text: string) => ({ id, text, fields: { issueType: "Permit renewal", when: "Renewal fails", check: "permit expiry", outcome: "Renew", explanation: "Try again" }, score: 0.8, sharedTerms: ["permit"], semantic: 0.8, keyword: 0.6 });
beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  find = vi.fn(async () => ({ mode: "HYBRID" as const, candidates: [candidate("SRC-0001", "Renew permit."), candidate("SRC-0002", "Check plate.")] }));
  checkFit = vi.fn(async (_issue: string, id: string) => ({ id, fits: id === "SRC-0001" ? "no" as const : "yes" as const, reason: "Checked the issue.", model: "local" }));
  analyze = vi.fn(async () => ({ issueProblem: "Plate is rejected.", bestId: "SRC-0002", analysis: "SRC-0002 answers the plate problem; SRC-0001 is about renewal.", needed: "", overruled: false, model: "local" }));
  mountWorkspaceTabs($("#workspace"));
  checkData = vi.fn(async (_issue: string, id: string) => ({ id, verdict: "supports" as const, claim: "The plate category is wrong.",
    summary: "The vehicle record shows plate category 12.", overruled: false, model: "local",
    findings: [{ label: "Vehicle 12345", field: "plateCategory", value: "12", meaning: "Category 12 isn't accepted.", confirmed: true },
      { label: "Vehicle 12345", field: "status", value: "Blocked", meaning: "Made up.", confirmed: false }],
    lookups: [{ label: "Vehicle 12345", source: "vehicle" as const, status: "found" as const }] }));
  mountIdentify($("#workspace"), { find, checkFit, analyze, checkData });
});
it("shows cards, sets rejected cards aside, and switches tabs", async () => {
  $<HTMLButtonElement>("#tab-identify").click();
  expect($("#panel-identify").hidden).toBe(false);
  $<HTMLTextAreaElement>("#identify-issue").value = "Permit renewal fails";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-result").textContent).toContain("Set aside by AI check"));
  expect([...document.querySelectorAll<HTMLElement>(".identify-card")].map((item) => item.dataset.id)).toEqual(["SRC-0002", "SRC-0001"]);
  expect($(".identify-verify").textContent).toContain("What to verify: permit expiry");
  expect($(".identify-card pre").textContent).toBe("Check plate.");
  expect(checkFit).toHaveBeenCalledTimes(2);
  $<HTMLButtonElement>("#tab-finder").click();
  expect($("#panel-identify").hidden).toBe(true);
});
it("shows no confident resolution when every card fails", async () => {
  checkFit.mockImplementation(async (_issue: string, id: string) => ({ id, fits: "no", reason: "Different issue.", model: "local" }));
  $<HTMLTextAreaElement>("#identify-issue").value = "Payment failure";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-none").textContent).toBe("No confident resolution found"));
});

it("analyses all checked cards together and highlights the best match", async () => {
  $<HTMLTextAreaElement>("#identify-issue").value = "Plate rejected";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-analysis-verdict").textContent).toBe("Best match: SRC-0002"));
  expect(analyze).toHaveBeenCalledExactlyOnceWith("Plate rejected", [
    { id: "SRC-0001", fits: "no", reason: "Checked the issue." }, { id: "SRC-0002", fits: "yes", reason: "Checked the issue." }]);
  expect($("#identify-analysis").dataset.outcome).toBe("match");
  expect($("#identify-analysis-problem").textContent).toBe("Customer's problem: Plate is rejected.");
  expect($("#identify-analysis-text").textContent).toContain("SRC-0001 is about renewal");
  expect($("#identify-analysis-needed").hidden).toBe(true);
  const first = document.querySelector<HTMLElement>(".identify-card")!;
  expect(first.dataset.id).toBe("SRC-0002");
  expect(first.classList.contains("best-match")).toBe(true);
});

it("says no saved resolution covers the issue and what to add", async () => {
  analyze.mockResolvedValue({ issueProblem: "PoD card renewal fails with a contact details error.", bestId: null,
    analysis: "SRC-0002 is about plates, not contact details.", needed: "A resolution for contact details errors when renewing a PoD card.", overruled: false, model: "local" });
  $<HTMLTextAreaElement>("#identify-issue").value = "Contact details incorrect on renewal";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-analysis-verdict").textContent).toBe("No saved resolution covers this issue"));
  expect($("#identify-analysis").dataset.outcome).toBe("none");
  expect($("#identify-analysis-needed").textContent).toBe("Resolution to add: A resolution for contact details errors when renewing a PoD card.");
  expect(document.querySelector(".best-match")).toBeNull();
});

it("skips the analysis when no card check worked, and says when the analysis fails", async () => {
  checkFit.mockRejectedValue(new Error("offline"));
  $<HTMLTextAreaElement>("#identify-issue").value = "Plate rejected";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect(document.querySelectorAll('.identify-card[data-fit="unavailable"]')).toHaveLength(2));
  expect(analyze).not.toHaveBeenCalled();
  expect($("#identify-analysis").hidden).toBe(true);

  checkFit.mockImplementation(async (_issue: string, id: string) => ({ id, fits: "yes", reason: "Same problem.", model: "local" }));
  analyze.mockRejectedValue(new Error("offline"));
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-analysis-status").textContent).toBe("Analysis unavailable; review the cards yourself."));
});

it("checks the best match against the customer's data and shows confirmed evidence", async () => {
  $<HTMLTextAreaElement>("#identify-issue").value = "Plate 12345 rejected";
  $<HTMLButtonElement>("#identify-submit").click();
  const best = () => document.querySelector<HTMLElement>('.identify-card[data-id="SRC-0002"] .identify-data')!;
  await vi.waitFor(() => expect(best().textContent).toContain("Customer data supports this resolution"));
  expect(checkData).toHaveBeenCalledExactlyOnceWith("Plate 12345 rejected", "SRC-0002");
  expect(best().dataset.verdict).toBe("supports");
  const findings = [...best().querySelectorAll("li")];
  expect(findings[0].textContent).toContain("plateCategory = 12");
  expect(findings[0].textContent).toContain("Confirmed in data");
  expect(findings[1].dataset.confirmed).toBe("false");
  expect(findings[1].textContent).toContain("Unconfirmed");
  expect(best().textContent).toContain("Looked up: Vehicle 12345: found");
  // Other cards are checked only on request.
  expect(document.querySelector<HTMLElement>('.identify-card[data-id="SRC-0001"] .identify-data')!.hidden).toBe(true);
});

it("checks another card on request and shows why a check couldn't run", async () => {
  analyze.mockResolvedValue({ issueProblem: "Renewal fails.", bestId: null, analysis: "None fit.", needed: "A renewal resolution.", overruled: false, model: "local" });
  checkData.mockRejectedValueOnce(new Error("The permit service isn't configured."));
  $<HTMLTextAreaElement>("#identify-issue").value = "Renewal fails";
  $<HTMLButtonElement>("#identify-submit").click();
  await vi.waitFor(() => expect($("#identify-analysis-verdict").textContent).toBe("No saved resolution covers this issue"));
  expect(checkData).not.toHaveBeenCalled();
  const card = document.querySelector<HTMLElement>('.identify-card[data-id="SRC-0001"]')!;
  card.querySelector<HTMLButtonElement>(".identify-data-button")!.click();
  await vi.waitFor(() => expect(card.querySelector(".identify-data")!.textContent).toBe("The permit service isn't configured."));
  checkData.mockResolvedValueOnce({ id: "SRC-0001", verdict: "no-data", claim: "", summary: "", findings: [], lookups: [], overruled: false, model: null });
  card.querySelector<HTMLButtonElement>(".identify-data-button")!.click();
  await vi.waitFor(() => expect(card.querySelector(".identify-data")!.textContent).toContain("Add an Emirates ID, permit application ID or plate"));
});
