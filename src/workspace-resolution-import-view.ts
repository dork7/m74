import { applyInputLimits, inputLimits } from "./limits";
import type { ImportPreview, SourceFields } from "./server/resolution-import";

export interface SourceResolution { id: string; text: string; matchText: string | null; fields: SourceFields | null; active: boolean; createdAt: string; createdBy: string; deactivatedAt: string | null; deactivatedBy: string | null }
export interface ResolutionImportApi {
  list(): Promise<{ resolutions: SourceResolution[] }>;
  preview(text: string): Promise<ImportPreview>;
  save(text: string, excluded: number[], matchTexts: Record<number, string>): Promise<{ ids: string[] }>;
  simplify(text: string): Promise<{ matchText: string; model: string }>;
  simplifySaved(id: string): Promise<{ id: string; matchText: string; model: string }>;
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
  const simplifySavedButton = get<HTMLButtonElement>("source-resolutions-simplify");
  const resimplifyButton = get<HTMLButtonElement>("source-resolutions-resimplify");
  const simplifyStatus = get<HTMLElement>("source-resolutions-simplify-status");
  applyInputLimits(workspace, { "resolution-import-text": "resolutionImport" });
  let previewRun = 0;
  let preview: ImportPreview | null = null;
  let previewText = "";
  let saved: SourceResolution[] = [];
  const excluded = new Set<number>();

  function updateSave() {
    const count = preview?.entries.filter((entry) => entry.status === "save" && !excluded.has(entry.index)).length ?? 0;
    saveButton.disabled = count === 0;
    saveButton.textContent = "Save " + count + " resolutions";
  }

  /** The editable "simplified for matching" problem for one entry; the AI fills it unless the agent typed first. */
  function matchField(index: number) {
    const wrap = page.createElement("div");
    wrap.className = "match-text-field";
    const label = page.createElement("label");
    label.htmlFor = "resolution-import-match-" + index;
    label.textContent = "Simplified for matching";
    const area = page.createElement("textarea");
    area.id = "resolution-import-match-" + index;
    area.rows = 2;
    area.maxLength = inputLimits.matchText;
    area.placeholder = "Waiting for the local AI…";
    area.addEventListener("input", () => { area.dataset.edited = "true"; });
    const hint = page.createElement("p");
    hint.className = "hint";
    hint.textContent = "Used only to match pasted issues. Edit it if the AI got the problem wrong.";
    wrap.append(label, area, hint);
    return wrap;
  }

  const matchArea = (index: number) => previewList.querySelector<HTMLTextAreaElement>("#resolution-import-match-" + index);

  /** Asks the local AI for each entry's problem, one at a time, stopping if a new preview starts. */
  async function simplifyPreview(result: ImportPreview, run: number) {
    const entries = result.entries.filter((entry) => entry.status === "save");
    for (const [position, entry] of entries.entries()) {
      if (run !== previewRun) return;
      const area = matchArea(entry.index);
      if (!area || area.dataset.edited) continue;
      feedback.textContent = "Simplifying " + (position + 1) + " of " + entries.length + " with the local AI…";
      area.placeholder = "The local AI is simplifying this resolution…";
      try {
        const { matchText } = await api.simplify(entry.text);
        if (run !== previewRun) return;
        if (!area.dataset.edited) area.value = matchText;
      } catch {
        if (run !== previewRun) return;
        area.placeholder = "The local AI is unavailable. Type the customer problem yourself, or leave it empty.";
      }
    }
    if (run === previewRun) feedback.textContent = entries.length ? "Review the simplified problems, then save." : "";
  }

  function collectMatchTexts() {
    const texts: Record<number, string> = {};
    for (const entry of preview?.entries ?? []) {
      const value = matchArea(entry.index)?.value.trim();
      if (entry.status === "save" && !excluded.has(entry.index) && value) texts[entry.index] = value;
    }
    return texts;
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
        row.append(matchField(entry.index), label);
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
      const match = page.createElement("p");
      match.className = entry.matchText ? "match-text" : "hint";
      match.textContent = entry.matchText ? "Simplified for matching: " + entry.matchText : "Not simplified yet.";
      row.append(title, match, text, attribution);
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

  function updateSimplifySaved() {
    const missing = saved.filter((entry) => entry.active && !entry.matchText).length;
    simplifySavedButton.hidden = missing === 0;
    simplifySavedButton.textContent = "Simplify " + missing + " saved resolution" + (missing === 1 ? "" : "s");
    resimplifyButton.hidden = !saved.some((entry) => entry.active && entry.matchText);
  }

  async function loadSaved() {
    saved = (await api.list()).resolutions;
    renderSaved();
    updateSimplifySaved();
  }

  /** Simplifies the given saved resolutions one at a time: those without problem text, or all of them again. */
  async function simplifyAllSaved(again: boolean) {
    const pending = saved.filter((entry) => entry.active && (again || !entry.matchText));
    simplifySavedButton.disabled = true;
    resimplifyButton.disabled = true;
    let failed = 0;
    for (const [position, entry] of pending.entries()) {
      simplifyStatus.textContent = "Simplifying " + (position + 1) + " of " + pending.length + " with the local AI…";
      try {
        const { matchText } = await api.simplifySaved(entry.id);
        saved = saved.map((item) => (item.id === entry.id ? { ...item, matchText } : item));
        renderSaved();
      } catch { failed += 1; }
    }
    simplifyStatus.textContent = failed
      ? failed + " couldn't be simplified; the local AI may be unavailable. Try again later."
      : "Simplified " + pending.length + " saved resolution" + (pending.length === 1 ? "." : "s.");
    simplifySavedButton.disabled = false;
    resimplifyButton.disabled = false;
    updateSimplifySaved();
  }

  simplifySavedButton.addEventListener("click", () => { void simplifyAllSaved(false); });
  resimplifyButton.addEventListener("click", () => { void simplifyAllSaved(true); });
  input.addEventListener("input", () => { previewRun += 1; preview = null; previewText = ""; previewList.replaceChildren(); counts.textContent = ""; feedback.textContent = ""; updateSave(); });
  filter.addEventListener("input", renderSaved);
  previewButton.addEventListener("click", async () => {
    previewButton.disabled = true;
    feedback.textContent = "";
    try {
      const result = await api.preview(input.value);
      preview = result; previewText = input.value; excluded.clear(); renderPreview(result);
      void simplifyPreview(result, ++previewRun);
    } catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not preview resolutions."; }
    finally { previewButton.disabled = false; }
  });
  saveButton.addEventListener("click", async () => {
    if (!preview || input.value !== previewText || saveButton.disabled) return;
    saveButton.disabled = true;
    try {
      const { ids } = await api.save(previewText, [...excluded], collectMatchTexts());
      previewRun += 1;
      feedback.textContent = "Saved " + ids.length + " source resolutions.";
      preview = null; previewList.replaceChildren(); counts.textContent = ""; input.value = ""; updateSave();
      await loadSaved();
    } catch (error) { feedback.textContent = error instanceof Error ? error.message : "Could not save resolutions."; updateSave(); }
  });
  void loadSaved().catch(() => { feedback.textContent = "Could not load source resolutions."; });
}
