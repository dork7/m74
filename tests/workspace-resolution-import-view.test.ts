// @vitest-environment jsdom
import { beforeEach, expect, it, vi } from "vitest";
import markup from "../index.html?raw";
import { mountWorkspaceTabs } from "../src/workspace-resolution-view";
import { mountResolutionImport } from "../src/workspace-resolution-import-view";
import { previewResolutions } from "../src/server/resolution-import";

const $ = <T extends Element = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
beforeEach(() => { document.body.innerHTML = new DOMParser().parseFromString(markup, "text/html").body.innerHTML; });

it("switches tabs and saves only checked preview entries", async () => {
  const api = {
    list: vi.fn(async () => ({ resolutions: [] })),
    preview: vi.fn(async (text: string) => previewResolutions(text)),
    save: vi.fn(async () => ({ ids: ["SRC-0001"] })),
    deactivate: vi.fn(async () => undefined),
    simplify: vi.fn(async (text: string) => ({ matchText: "Problem: " + text, model: "local" })),
    simplifySaved: vi.fn(),
  };
  mountWorkspaceTabs($("#workspace"));
  mountResolutionImport($("#workspace"), api);
  $<HTMLButtonElement>("#tab-resolution-import").click();
  expect($("#panel-resolution-import").hasAttribute("hidden")).toBe(false);
  expect($<HTMLButtonElement>("#tab-resolution-import").getAttribute("aria-selected")).toBe("true");
  const input = $<HTMLTextAreaElement>("#resolution-import-text");
  input.value = "Renew the expired parking permit online.\n\nSubmit the card renewal request online.";
  input.dispatchEvent(new Event("input"));
  $<HTMLButtonElement>("#resolution-import-preview").click();
  await vi.waitFor(() => expect($("#resolution-import-counts").textContent).toContain("2 to save"));
  $<HTMLInputElement>('[aria-label="Include entry 2"]').click();
  expect($<HTMLButtonElement>("#resolution-import-save").textContent).toBe("Save 1 resolutions");
  $<HTMLButtonElement>("#resolution-import-save").click();
  await vi.waitFor(() => expect(api.save).toHaveBeenCalledWith(input.value || "Renew the expired parking permit online.\n\nSubmit the card renewal request online.", [1], expect.any(Object)));
});

const entryText = "Renew the expired parking permit online.\n\nSubmit the card renewal request online.";
function importApi(overrides: Partial<Record<string, ReturnType<typeof vi.fn>>> = {}) {
  return {
    list: vi.fn(async () => ({ resolutions: [] as never[] })),
    preview: vi.fn(async (text: string) => previewResolutions(text)),
    save: vi.fn(async () => ({ ids: ["SRC-0001", "SRC-0002"] })),
    deactivate: vi.fn(async () => undefined),
    simplify: vi.fn(async (text: string) => ({ matchText: "Problem: " + text, model: "local" })),
    simplifySaved: vi.fn(async (id: string) => ({ id, matchText: "Customer can't renew.", model: "local" })),
    ...overrides,
  };
}

it("fills each entry's simplified problem from the local AI, keeps the agent's edits, and saves them", async () => {
  let release!: () => void;
  const api = importApi({ simplify: vi.fn(async (text: string) => {
    if (text.startsWith("Submit")) await new Promise<void>((resolve) => (release = resolve));
    return { matchText: "Problem: " + text, model: "local" };
  }) });
  mountResolutionImport($("#workspace"), api);
  $<HTMLTextAreaElement>("#resolution-import-text").value = entryText;
  $<HTMLButtonElement>("#resolution-import-preview").click();
  await vi.waitFor(() => expect($<HTMLTextAreaElement>("#resolution-import-match-0").value).toBe("Problem: Renew the expired parking permit online."));
  // The agent types the second problem before the AI answers; the AI must not overwrite it.
  await vi.waitFor(() => expect(api.simplify).toHaveBeenCalledTimes(2));
  const second = $<HTMLTextAreaElement>("#resolution-import-match-1");
  second.value = "Customer wants to renew their PoD card.";
  second.dispatchEvent(new Event("input"));
  release();
  await vi.waitFor(() => expect($("#resolution-import-feedback").textContent).toBe("Review the simplified problems, then save."));
  expect(second.value).toBe("Customer wants to renew their PoD card.");
  $<HTMLButtonElement>("#resolution-import-save").click();
  await vi.waitFor(() => expect(api.save).toHaveBeenCalledWith(entryText, [],
    { 0: "Problem: Renew the expired parking permit online.", 1: "Customer wants to renew their PoD card." }));
});

it("lets the agent type the problem when the local AI is unavailable", async () => {
  const api = importApi({ simplify: vi.fn(async () => { throw new Error("offline"); }) });
  mountResolutionImport($("#workspace"), api);
  $<HTMLTextAreaElement>("#resolution-import-text").value = entryText;
  $<HTMLButtonElement>("#resolution-import-preview").click();
  await vi.waitFor(() => expect($<HTMLTextAreaElement>("#resolution-import-match-1").placeholder).toContain("local AI is unavailable"));
  expect($<HTMLButtonElement>("#resolution-import-save").disabled).toBe(false);
  $<HTMLButtonElement>("#resolution-import-save").click();
  await vi.waitFor(() => expect(api.save).toHaveBeenCalledWith(entryText, [], {}));
});

it("simplifies saved resolutions that have no problem yet", async () => {
  const saved = (id: string, matchText: string | null) => ({ id, text: "Renew online.", matchText, fields: null, active: true,
    createdAt: "2026-12-11T00:00:00.000Z", createdBy: "Admin", deactivatedAt: null, deactivatedBy: null });
  const api = importApi({ list: vi.fn(async () => ({ resolutions: [saved("SRC-0001", "Customer can't renew."), saved("SRC-0002", null)] })) });
  mountResolutionImport($("#workspace"), api);
  const button = $<HTMLButtonElement>("#source-resolutions-simplify");
  await vi.waitFor(() => expect(button.textContent).toBe("Simplify 1 saved resolution"));
  expect($("#source-resolutions-list").textContent).toContain("Not simplified yet.");
  button.click();
  await vi.waitFor(() => expect($("#source-resolutions-simplify-status").textContent).toBe("Simplified 1 saved resolution."));
  expect(api.simplifySaved).toHaveBeenCalledExactlyOnceWith("SRC-0002");
  expect($("#source-resolutions-list").textContent).not.toContain("Not simplified yet.");
  expect(button.hidden).toBe(true);
});

it("simplifies every saved resolution again on request", async () => {
  const saved = (id: string) => ({ id, text: "Renew online.", matchText: "My PoD card can't be renewed.", fields: null, active: true,
    createdAt: "2026-12-11T00:00:00.000Z", createdBy: "Admin", deactivatedAt: null, deactivatedBy: null });
  const api = importApi({ list: vi.fn(async () => ({ resolutions: [saved("SRC-0001"), saved("SRC-0002")] })),
    simplifySaved: vi.fn(async (id: string) => ({ id, matchText: "Renewal isn't allowed yet.", model: "local" })) });
  mountResolutionImport($("#workspace"), api);
  const again = $<HTMLButtonElement>("#source-resolutions-resimplify");
  await vi.waitFor(() => expect(again.hidden).toBe(false));
  expect($<HTMLButtonElement>("#source-resolutions-simplify").hidden).toBe(true);
  again.click();
  await vi.waitFor(() => expect($("#source-resolutions-simplify-status").textContent).toBe("Simplified 2 saved resolutions."));
  expect(api.simplifySaved.mock.calls.map(([id]) => id)).toEqual(["SRC-0001", "SRC-0002"]);
  expect($("#source-resolutions-list").textContent).toContain("Simplified for matching: Renewal isn't allowed yet.");
});
