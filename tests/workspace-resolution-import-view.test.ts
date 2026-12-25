// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { inputLimits } from "../src/limits";
import { importFlags, importReasons, previewResolutions } from "../src/server/resolution-import";
import { mountWorkspaceTabs } from "../src/workspace-resolution-view";
import { mountResolutionImport, type SourceResolution } from "../src/workspace-resolution-import-view";

// Synthetic resolutions only.
const pasted = [
  "Issue type: Renew permit\nWhen: the permit has expired\nCheck: permit status\nOutcome: Reply to the customer\nExplanation: The customer can apply again online once the earlier request is closed.",
  "Hello, thank you",
  "Ask the customer to upload the medical report again; it was issued 12/03/2026 and must be recent.",
  "The permit download works again after clearing the browser cache and signing in.",
].join("\n\n");

const savedEntry = (overrides: Partial<SourceResolution> = {}): SourceResolution => ({
  id: "SRC-0001", text: "Clear the browser cache and download the permit again.", fields: null, active: true,
  createdAt: "2026-12-20T06:30:00.000Z", createdBy: "Agent One (agent.one)", deactivatedAt: null, deactivatedBy: null, ...overrides,
});

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const entryCard = (number: number) => $("#resolution-import-entries").children[number - 1] as HTMLElement;

function mount(resolutions: SourceResolution[] = []) {
  const api = {
    list: vi.fn(async () => ({ resolutions })),
    preview: vi.fn(async (text: string) => previewResolutions(text)),
    save: vi.fn(async () => ({ ids: ["SRC-0002", "SRC-0003"] })),
    deactivate: vi.fn(async () => undefined),
  };
  const workspace = $("#workspace");
  mountWorkspaceTabs(workspace);
  mountResolutionImport(workspace, api);
  return api;
}

async function previewPasted(text = pasted) {
  const input = $<HTMLTextAreaElement>("#resolution-import-text");
  input.value = text;
  input.dispatchEvent(new Event("input"));
  $<HTMLButtonElement>("#resolution-import-preview").click();
  await vi.waitFor(() => expect($("#resolution-import-counts").textContent).not.toBe(""));
}

beforeEach(() => {
  document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML;
  $("#workspace-content").hidden = false;
});

it("opens as its own tab with the paste limit from inputLimits", () => {
  mount();
  $<HTMLButtonElement>("#tab-resolution-import").click();
  expect($("#panel-resolution-import").hidden).toBe(false);
  expect($("#panel-finder").hidden).toBe(true);
  expect($<HTMLTextAreaElement>("#resolution-import-text").maxLength).toBe(inputLimits.resolutionImport);
  expect($<HTMLButtonElement>("#resolution-import-save").disabled).toBe(true);
});

it("previews each entry with its status, a skipped entry's reason and its flags, and saves nothing yet", async () => {
  const api = mount();
  await previewPasted();
  expect($("#resolution-import-counts").textContent).toBe("3 to save · 0 merged · 1 skipped · 1 flagged");
  expect(entryCard(1).textContent).toContain("Save");
  expect(entryCard(1).querySelector("dl")?.textContent).toContain("Issue typeRenew permit");
  expect(entryCard(2).dataset.status).toBe("skipped");
  expect(entryCard(2).textContent).toContain(importReasons.empty);
  expect(entryCard(2).querySelector("input[type=checkbox]")).toBeNull();
  expect($('[aria-label="Flags for entry 3"]').textContent).toBe(importFlags.date);
  expect(api.save).not.toHaveBeenCalled();
  expect($<HTMLButtonElement>("#resolution-import-save").textContent).toBe("Save 3 resolutions");
});

it("shows a merged entry with the entry it was merged into", async () => {
  mount();
  const repeated = "Renew the expired parking permit through the online portal.";
  await previewPasted(`${repeated}\n\nRenew the expired parking permit through the online portal today.`);
  expect(entryCard(2).dataset.status).toBe("merged");
  expect(entryCard(2).textContent).toContain("Merged into #1");
});

it("saves the previewed text without unticked entries, then reloads the saved list", async () => {
  const api = mount();
  await previewPasted();
  $<HTMLInputElement>('[aria-label="Include entry 4"]').click();
  expect($<HTMLButtonElement>("#resolution-import-save").textContent).toBe("Save 2 resolutions");
  $<HTMLButtonElement>("#resolution-import-save").click();
  await vi.waitFor(() => expect($("#resolution-import-feedback").textContent).toBe("Saved 2 Source resolutions."));
  expect(api.save).toHaveBeenCalledWith(pasted, [3]);
  expect(api.list).toHaveBeenCalledTimes(2);
  expect($<HTMLTextAreaElement>("#resolution-import-text").value).toBe("");
  expect($("#resolution-import-entries").children).toHaveLength(0);
});

it("drops the preview when the pasted text changes, so Save needs a fresh preview", async () => {
  mount();
  await previewPasted();
  const input = $<HTMLTextAreaElement>("#resolution-import-text");
  input.value += "\n\nAnother resolution about renewing the permit online.";
  input.dispatchEvent(new Event("input"));
  expect($<HTMLButtonElement>("#resolution-import-save").disabled).toBe(true);
  expect($("#resolution-import-entries").children).toHaveLength(0);
});

it("shows the server's fixed message when the preview is refused", async () => {
  const api = mount();
  api.preview.mockRejectedValueOnce(new Error("Paste resolutions (up to 100,000 characters)."));
  $<HTMLButtonElement>("#resolution-import-preview").click();
  await vi.waitFor(() => expect($("#resolution-import-feedback").textContent).toBe("Paste resolutions (up to 100,000 characters)."));
});

it("lists saved Source resolutions with who added them and when, and deactivates one", async () => {
  const inactive = savedEntry({ id: "SRC-0002", active: false, deactivatedAt: "2026-12-21T08:00:00.000Z", deactivatedBy: "Agent Two (agent.two)" });
  const api = mount([savedEntry(), inactive]);
  await vi.waitFor(() => expect($("#source-resolutions-list").children).toHaveLength(2));
  expect($("#source-resolutions-count").textContent).toBe("1 active");
  const [active, deactivated] = [...$("#source-resolutions-list").children] as HTMLElement[];
  expect(active.textContent).toMatch(/Added \d{2}\/\d{2}\/2026, \d{2}:\d{2}:\d{2} · by Agent One \(agent\.one\)/);
  expect(deactivated.textContent).toContain("Deactivated");
  expect(deactivated.textContent).toContain("by Agent Two (agent.two)");
  expect(deactivated.querySelector("button")).toBeNull();
  $<HTMLButtonElement>('[aria-label="Deactivate SRC-0001"]').click();
  await vi.waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
  expect(api.deactivate).toHaveBeenCalledWith("SRC-0001");
});
