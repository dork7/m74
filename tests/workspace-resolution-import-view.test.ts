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
  await vi.waitFor(() => expect(api.save).toHaveBeenCalledWith(input.value || "Renew the expired parking permit online.\n\nSubmit the card renewal request online.", [1]));
});
