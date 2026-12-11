import { applyInputLimits } from "./limits";
import type { ImportPreview, SourceFields } from "./server/resolution-import";

export interface SourceResolution { id: string; text: string; fields: SourceFields | null; active: boolean; createdAt: string; createdBy: string; deactivatedAt: string | null; deactivatedBy: string | null }
export interface ResolutionImportApi {
  list(): Promise<{ resolutions: SourceResolution[] }>;
  preview(text: string): Promise<ImportPreview>;
  save(text: string, excluded: number[]): Promise<{ ids: string[] }>;
  deactivate(id: string): Promise<void>;
}

export function mountResolutionImport(workspace: HTMLElement, api: ResolutionImportApi) {
  const page = workspace.ownerDocument;
  const get = <T extends HTMLElement>(id: string) => workspace.querySelector<T>("#" + id)!;
  const input = get<HTMLTextAreaElement>("resolution-import-text");
  const previewButton = get<HTMLButtonElement>("resolution-import-preview");
  const saveButton = get<HTMLButtonElement>("resolution-import-save");
  const feedback = get<HTMLElement>("resolution-import-feedback");
  const counts = get<HTMLElement>("resolution-import-counts");
  const previewList = get<HTMLElement>("resolution-import-entries");
  const savedList = get<HTMLElement>("source-resolutions-list");
  const savedCount = get<HTMLElement>("source-resolutions-count");
  const filter = get<HTMLInputElement>("source-resolutions-filter");
  applyInputLimits(workspace, { "resolution-import-text": "resolutionImport" });
  let preview: ImportPreview | null = null;
  let previewText = "";
  let saved: SourceResolution[] = [];
  const excluded = new Set<number>();

  function updateSave() {
    const count = preview?.entries.filter((entry) => entry.status === "save" && !excluded.has(entry.index)).length ?? 0;
    saveButton.disabled = count === 0;
    saveButton.textContent = "Save " + count + " resolutions";
  }

  function renderPreview(result: ImportPreview) {
    previewList.replaceChildren();
    counts.textContent = [result.counts.toSave + " to save", result.counts.merged + " merged", result.counts.skipped + " skipped", result.counts.flagged + " flagged"].join(" · ");
    for (const entry of result.entries) {
      const row = page.createElement("article");
      row.className = "rule-card";
      const title = page.createElement("strong");
      title.textContent = "Entry " + (entry.index + 1) + " · " + entry.status;
      const reason = page.createElement("p");
      reason.textContent = entry.reason + (entry.flags.length ? " " + entry.flags.join(" ") : "");
      const body = page.createElement("pre");
      body.className = "resolution-import-text";
      body.textContent = entry.text;
      row.append(title, reason, body);
      if (entry.status === "save") {
        const label = page.createElement("label");
        const checkbox = page.createElement("input");
        checkbox.type = "checkbox";
        checkbox.checked = true;
        checkbox.setAttribute("aria-label", "Include entry " + (entry.index + 1));
        checkbox.addEventListener("change", () => { if (checkbox.checked) excluded.delete(entry.index); else excluded.add(entry.index); updateSave(); });
        label.append(checkbox, " Include in save");
        row.append(label);
      }
      previewList.append(row);
    }
    updateSave();
  }

  function renderSaved() {
    savedList.replaceChildren();
    savedCount.textContent = saved.filter((entry) => entry.active).length + " active";
    const query = filter.value.trim().toLocaleLowerCase();
    for (const entry of saved.filter((item) => item.text.toLocaleLowerCase().includes(query))) {
      const row = page.createElement("article");
      row.className = "rule-card";
      const title = page.createElement("strong");
      title.textContent = entry.id + (entry.active ? "" : " · Inactive");
      const text = page.createElement("pre");
      text.className = "resolution-import-text";
      text.textContent = entry.text;
      const attribution = page.createElement("p");
      attribution.className = "hint";
      attribution.textContent = "Saved " + new Date(entry.createdAt).toLocaleString("en-GB") + " · by " + entry.createdBy + (entry.deactivatedBy ? " · Deactivated by " + entry.deactivatedBy : "");
      row.append(title, text, attribution);
      if (entry.active) {
        const button = page.createElement("button");
        button.type = "button";
        button.textContent = "Deactivate";
        button.setAttribute("aria-label", "Deactivate " + entry.id);
        button.addEventListener("click", async () => {
          button.disabled = true;
          try { await api.deactivate(entry.id); await loadSaved(); }
          catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not deactivate resolution."; button.disabled = false; }
        });
        row.append(button);
      }
      savedList.append(row);
    }
  }

  async function loadSaved() {
    saved = (await api.list()).resolutions;
    renderSaved();
  }

  input.addEventListener("input", () => { preview = null; previewText = ""; previewList.replaceChildren(); counts.textContent = ""; feedback.textContent = ""; updateSave(); });
  filter.addEventListener("input", renderSaved);
  previewButton.addEventListener("click", async () => {
    previewButton.disabled = true;
    feedback.textContent = "";
    try {
      const result = await api.preview(input.value);
      preview = result; previewText = input.value; excluded.clear(); renderPreview(result);
    } catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not preview resolutions."; }
    finally { previewButton.disabled = false; }
  });
  saveButton.addEventListener("click", async () => {
    if (!preview || input.value !== previewText || saveButton.disabled) return;
    saveButton.disabled = true;
    try {
      const { ids } = await api.save(previewText, [...excluded]);
      feedback.textContent = "Saved " + ids.length + " source resolutions.";
      preview = null; previewList.replaceChildren(); counts.textContent = ""; input.value = ""; updateSave();
      await loadSaved();
    } catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not save resolutions."; updateSave(); }
  });
  void loadSaved().catch(() => { feedback.textContent = "Could not load source resolutions."; });
}
