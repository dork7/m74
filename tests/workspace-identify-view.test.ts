// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { mountIdentify } from "../src/workspace-identify-view";
import { mountWorkspaceTabs } from "../src/workspace-resolution-view";

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
let find: ReturnType<typeof vi.fn<(issue: string) => Promise<{ mode: "HYBRID" | "KEYWORD_ONLY"; candidates: ReturnType<typeof candidate>[] }>>>;
let checkFit: ReturnType<typeof vi.fn<(issue: string, id: string) => Promise<{ id: string; fits: "yes" | "no" | "unclear"; reason: string; model: string }>>>;
const candidate = (id: string, text: string) => ({ id, text, fields: { issueType: "Permit renewal", when: "Renewal fails", check: "permit expiry", outcome: "Renew", explanation: "Try again" }, score: 0.8, sharedTerms: ["permit"], semantic: 0.8, keyword: 0.6 });
beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  find = vi.fn(async () => ({ mode: "HYBRID" as const, candidates: [candidate("SRC-0001", "Renew permit."), candidate("SRC-0002", "Check plate.")] }));
  checkFit = vi.fn(async (_issue: string, id: string) => ({ id, fits: id === "SRC-0001" ? "no" as const : "yes" as const, reason: "Checked the issue.", model: "local" }));
  mountWorkspaceTabs($("#workspace"));
  mountIdentify($("#workspace"), { find, checkFit });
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
