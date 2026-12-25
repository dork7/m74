// Import resolutions tab: paste many Source resolutions, preview what the import would do, save, and deactivate.
// Masking, splitting and duplicate checks happen on the server (src/server/resolution-import.ts); nothing is stored
// until the agent saves a preview.
import { elementFactory } from "./dom";
import { formatDateTime } from "./format-date";
import { applyInputLimits } from "./limits";
import type { ImportEntry, ImportPreview, SourceFields } from "./server/resolution-import";

export interface SourceResolution {
  id: string;
  text: string;
  fields: SourceFields | null;
  active: boolean;
  createdAt: string;
  createdBy: string;
  deactivatedAt: string | null;
  deactivatedBy: string | null;
}

export interface ResolutionImportApi {
  list(): Promise<{ resolutions: SourceResolution[] }>;
  preview(text: string): Promise<ImportPreview>;
  save(text: string, excluded: number[]): Promise<{ ids: string[] }>;
  deactivate(id: string): Promise<void>;
}

const statusLabels = {
  save: () => "Save",
  merged: (entry: ImportEntry) => `Merged into #${(entry.mergedInto ?? 0) + 1}`,
  skipped: () => "Skipped",
} as const;

const fieldLabels: Record<keyof SourceFields, string> = {
  issueType: "Issue type", when: "When", check: "Check", outcome: "Outcome", explanation: "Explanation",
};

const failure = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback);

export function mountResolutionImport(workspace: HTMLElement, api: ResolutionImportApi) {
  const element = elementFactory(workspace.ownerDocument);
  const get = <T extends HTMLElement>(id: string) => workspace.querySelector<T>(`#${id}`)!;
  const input = get<HTMLTextAreaElement>("resolution-import-text");
  const previewButton = get<HTMLButtonElement>("resolution-import-preview");
  const saveButton = get<HTMLButtonElement>("resolution-import-save");
  const feedback = get<HTMLElement>("resolution-import-feedback");
  const counts = get<HTMLElement>("resolution-import-counts");
  const previewList = get<HTMLElement>("resolution-import-entries");
  const savedList = get<HTMLElement>("source-resolutions-list");
  const savedCount = get<HTMLElement>("source-resolutions-count");
  const savedFeedback = get<HTMLElement>("source-resolutions-feedback");
  applyInputLimits(workspace, { "resolution-import-text": "resolutionImport" });
  let preview: { text: string; result: ImportPreview } | null = null;
  let excluded = new Set<number>();
  let saving = false;

  const toSave = () => preview?.result.entries.filter((entry) => entry.status === "save" && !excluded.has(entry.index)) ?? [];

  function updateSave() {
    const count = toSave().length;
    saveButton.disabled = saving || count === 0;
    saveButton.textContent = count === 1 ? "Save 1 resolution" : `Save ${count} resolutions`;
  }

  function clearPreview() {
    preview = null;
    excluded = new Set();
    previewList.replaceChildren();
    counts.textContent = "";
    updateSave();
  }

  function fieldList(fields: SourceFields) {
    const list = element("dl");
    for (const [key, label] of Object.entries(fieldLabels) as [keyof SourceFields, string][]) {
      if (fields[key]) list.append(element("dt", label), element("dd", fields[key]));
    }
    return list;
  }

  function entryBody(text: string, fields: SourceFields | null) {
    return fields ? fieldList(fields) : element("p", text, "resolution-import-text");
  }

  function includeToggle(entry: ImportEntry) {
    const label = element("label", undefined, "checkbox resolution-import-include");
    const checkbox = element("input");
    checkbox.type = "checkbox";
    checkbox.checked = !excluded.has(entry.index);
    checkbox.setAttribute("aria-label", `Include entry ${entry.index + 1}`);
    checkbox.addEventListener("change", () => {
      excluded = checkbox.checked
        ? new Set([...excluded].filter((index) => index !== entry.index))
        : new Set([...excluded, entry.index]);
      updateSave();
    });
    label.append(checkbox, " Include in save");
    return label;
  }

  function previewCard(entry: ImportEntry) {
    const card = element("article", undefined, "demo-record");
    card.dataset.status = entry.status;
    const info = element("p", undefined, "record-info");
    info.append(
      element("strong", `Entry ${entry.index + 1}`, "classification"),
      element("span", statusLabels[entry.status](entry), entry.status === "save" ? "status" : "status inactive"),
      element("span", entry.reason),
    );
    card.append(info, entryBody(entry.text, entry.fields));
    if (entry.flags.length) {
      const flags = element("ul", undefined, "resolution-import-flags");
      flags.setAttribute("aria-label", `Flags for entry ${entry.index + 1}`);
      for (const flag of entry.flags) flags.append(element("li", flag));
      card.append(flags);
    }
    if (entry.status === "save") card.append(includeToggle(entry));
    return card;
  }

  function renderPreview(result: ImportPreview) {
    const { toSave: save, merged, skipped, flagged } = result.counts;
    counts.textContent = `${save} to save · ${merged} merged · ${skipped} skipped · ${flagged} flagged`;
    previewList.replaceChildren(...result.entries.map(previewCard));
    updateSave();
  }

  function attribution(entry: SourceResolution) {
    const added = `Added ${formatDateTime(entry.createdAt)} · by ${entry.createdBy}`;
    return entry.deactivatedAt
      ? `${added} · Deactivated ${formatDateTime(entry.deactivatedAt)}${entry.deactivatedBy ? ` · by ${entry.deactivatedBy}` : ""}`
      : added;
  }

  function deactivateButton(entry: SourceResolution) {
    const button = element("button", "Deactivate");
    button.type = "button";
    button.setAttribute("aria-label", `Deactivate ${entry.id}`);
    button.addEventListener("click", async () => {
      button.disabled = true;
      savedFeedback.textContent = "";
      try {
        await api.deactivate(entry.id);
        await loadSaved();
      } catch (error) {
        savedFeedback.textContent = failure(error, "Could not deactivate the resolution.");
        button.disabled = false;
      }
    });
    const actions = element("div", undefined, "rule-actions");
    actions.append(button);
    return actions;
  }

  function savedCard(entry: SourceResolution) {
    const card = element("article", undefined, "demo-record");
    const info = element("p", undefined, "record-info");
    info.append(
      element("strong", entry.id, "classification"),
      element("span", entry.active ? "Active" : "Inactive", entry.active ? "status" : "status inactive"),
    );
    card.append(info, entryBody(entry.text, entry.fields), element("p", attribution(entry), "hint"));
    if (entry.active) card.append(deactivateButton(entry));
    return card;
  }

  async function loadSaved() {
    const { resolutions } = await api.list();
    savedCount.textContent = `${resolutions.filter((entry) => entry.active).length} active`;
    savedList.replaceChildren(...resolutions.map(savedCard));
    if (!resolutions.length) savedList.append(element("p", "No Source resolutions saved yet.", "hint"));
  }

  async function runPreview() {
    previewButton.disabled = true;
    feedback.textContent = "";
    const text = input.value;
    try {
      const result = await api.preview(text);
      if (input.value !== text) return;
      clearPreview();
      preview = { text, result };
      renderPreview(result);
    } catch (error) {
      feedback.textContent = failure(error, "Could not preview the resolutions.");
    } finally {
      previewButton.disabled = false;
    }
  }

  async function runSave() {
    if (!preview || input.value !== preview.text || saving) return;
    saving = true;
    updateSave();
    try {
      const { ids } = await api.save(preview.text, [...excluded]);
      feedback.textContent = ids.length === 1 ? "Saved 1 Source resolution." : `Saved ${ids.length} Source resolutions.`;
      input.value = "";
      clearPreview();
      await loadSaved().catch(() => { savedFeedback.textContent = "Could not load Source resolutions."; });
    } catch (error) {
      feedback.textContent = failure(error, "Could not save the resolutions.");
    } finally {
      saving = false;
      updateSave();
    }
  }

  input.addEventListener("input", () => {
    if (preview) clearPreview();
    feedback.textContent = "";
  });
  previewButton.addEventListener("click", () => void runPreview());
  saveButton.addEventListener("click", () => void runSave());
  updateSave();
  void loadSaved().catch(() => { savedFeedback.textContent = "Could not load Source resolutions."; });
}
