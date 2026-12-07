import type { PermitApi } from "./permits";
import type { FindResult, MaskedCounts, Redaction, ResolutionApi, ResolutionReference, ResolvedIssue } from "./resolution-finder";
import { applyInputLimits, inputLimits } from "./limits";
import { mountPermitCards } from "./workspace-permits-view";

const maxReasonTerms = 8;
const maxReferenceTerms = 10;

const maskedLabels: Record<keyof MaskedCounts, [string, string]> = {
  emiratesIds: ["Emirates ID number", "Emirates ID numbers"],
  plates: ["plate", "plates"],
  phones: ["phone number", "phone numbers"],
  emails: ["email address", "email addresses"],
};

export function mountWorkspaceTabs(workspace: HTMLElement) {
  const tabs = [...workspace.querySelectorAll<HTMLButtonElement>("[role=tab]")];
  function select(tab: HTMLButtonElement, focus = false) {
    for (const other of tabs) {
      const selected = other === tab;
      other.setAttribute("aria-selected", String(selected));
      other.tabIndex = selected ? 0 : -1;
      workspace.querySelector<HTMLElement>(`#${other.getAttribute("aria-controls")}`)!.hidden = !selected;
    }
    if (focus) tab.focus();
  }
  for (const tab of tabs) {
    tab.addEventListener("click", () => select(tab));
    tab.addEventListener("keydown", (event) => {
      // Hidden tabs (Users, for agents) are skipped.
      const visible = tabs.filter((candidate) => !candidate.hidden);
      const index = visible.indexOf(tab);
      const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: visible.length - 1 }[event.key];
      if (next === undefined) return;
      event.preventDefault();
      select(visible[(next + visible.length) % visible.length], true);
    });
  }
}

export function mountResolutionFinder(workspace: HTMLElement, api: ResolutionApi, permitApi?: PermitApi) {
  const page = workspace.ownerDocument;
  const form = workspace.querySelector<HTMLFormElement>("#finder-form")!;
  const issueInput = form.querySelector<HTMLTextAreaElement>("#finder-issue")!;
  const serviceInput = form.querySelector<HTMLInputElement>("#finder-service")!;
  const submit = form.querySelector<HTMLButtonElement>("#finder-submit")!;
  const feedback = form.querySelector<HTMLElement>("#finder-feedback")!;
  const serviceList = workspace.querySelector<HTMLDataListElement>("#finder-services")!;
  const resultArea = workspace.querySelector<HTMLElement>("#finder-result")!;
  const modeBadge = workspace.querySelector<HTMLElement>("#finder-mode")!;
  const addForm = workspace.querySelector<HTMLFormElement>("#finder-add")!;
  const addTitle = addForm.querySelector<HTMLElement>("#finder-add-title")!;
  const addResolution = addForm.querySelector<HTMLTextAreaElement>("#finder-add-resolution")!;
  const addService = addForm.querySelector<HTMLInputElement>("#finder-add-service")!;
  const addCase = addForm.querySelector<HTMLInputElement>("#finder-add-case")!;
  const addSave = addForm.querySelector<HTMLButtonElement>("#finder-add-save")!;
  const addCancel = addForm.querySelector<HTMLButtonElement>("#finder-add-cancel")!;
  const addFeedback = addForm.querySelector<HTMLElement>("#finder-add-feedback")!;
  const library = workspace.querySelector<HTMLElement>("#resolution-library")!;
  const libraryCount = workspace.querySelector<HTMLElement>("#library-count")!;
  const libraryFeedback = workspace.querySelector<HTMLElement>("#library-feedback")!;
  const permitSection = workspace.querySelector<HTMLElement>("#permit-section");
  const permits = permitApi && permitSection ? mountPermitCards(permitSection, permitApi) : undefined;
  applyInputLimits(workspace, {
    "finder-issue": "issue",
    "finder-service": "service",
    "finder-add-resolution": "resolution",
    "finder-add-service": "service",
    "finder-add-case": "caseNumber",
  });
  let lastIssue = "";
  let busy = false;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  const percent = (value: number) => value.toFixed(2);
  const when = (iso: string) => new Date(iso).toLocaleString();

  /** "Saved by Sara K (sara.k) · Edited by …", or "Saved before sign-in" for entries made before accounts existed. */
  function attribution(entry: { createdBy: string | null; updatedBy: string | null; updatedAt: string | null }) {
    const parts = [entry.createdBy ? `Saved by ${entry.createdBy}` : "Saved before sign-in"];
    if (entry.updatedAt) parts.push(`Edited ${when(entry.updatedAt)}${entry.updatedBy ? ` by ${entry.updatedBy}` : ""}`);
    return parts.join(" · ");
  }

  const kindLabels: Record<keyof MaskedCounts, string> = {
    emiratesIds: "Emirates ID",
    plates: "Vehicle plate",
    phones: "Phone number",
    emails: "Email address",
  };

  /** The values masked out of the pasted issue, what replaced them, and the text as searched and saved. */
  function redactionSection(result: FindResult) {
    const wrapper = element("section", undefined, "redactions");
    wrapper.setAttribute("aria-labelledby", "redactions-title");
    const heading = element("h4", "Redacted information", "finder-section-title");
    heading.id = "redactions-title";
    wrapper.append(heading);
    const redactions: Redaction[] = result.redactions ?? [];
    if (!redactions.length) {
      wrapper.append(element("p", "No personal identifiers were found, so nothing was redacted.", "hint"));
    } else {
      wrapper.append(element("p", `${describeMasking(result.masked).replace(/^Masked before search: /, "Masked before search and saving: ")} These values stay in this browser view only. They aren't saved and aren't sent to any model.`, "hint"));
      const table = element("table", undefined, "redaction-table");
      const head = element("thead");
      const headRow = element("tr");
      for (const title of ["Type", "As pasted", "Replaced with", "Used for"]) {
        const cell = element("th", title);
        cell.scope = "col";
        headRow.append(cell);
      }
      head.append(headRow);
      const body = element("tbody");
      for (const item of redactions) {
        const row = element("tr");
        row.dataset.kind = item.kind;
        const value = element("td");
        value.append(element("code", item.value));
        if (item.count > 1) value.append(element("span", ` ×${item.count}`, "hint"));
        const token = element("td");
        token.append(element("code", item.token));
        row.append(
          element("td", kindLabels[item.kind]),
          value,
          token,
          element("td", item.kind === "emiratesIds" ? "Permit and PoD lookup" : "Nothing (hidden only)"),
        );
        body.append(row);
      }
      table.append(head, body);
      wrapper.append(table);
    }
    if (result.sourceCase) {
      wrapper.append(element("p", `Kept as written: case number ${result.sourceCase}, so references can be traced to their ticket.`, "hint"));
    }
    const text = element("details");
    text.append(element("summary", "Text as searched and saved"), element("p", result.maskedIssue, "masked-issue"));
    wrapper.append(text);
    return wrapper;
  }

  function describeMasking(counts: MaskedCounts) {
    const parts = (Object.keys(maskedLabels) as (keyof MaskedCounts)[])
      .filter((kind) => counts[kind] > 0)
      .map((kind) => `${counts[kind]} ${maskedLabels[kind][counts[kind] === 1 ? 0 : 1]}`);
    return parts.length ? `Masked before search: ${parts.join(", ")}.` : "No personal identifiers detected.";
  }

  function reasonsFor(result: FindResult, best: ResolutionReference) {
    const reasons: string[] = [];
    reasons.push(`Match score ${percent(best.score)} is at or above the confidence threshold of ${percent(result.threshold)}.`);
    if (best.semantic !== null) {
      reasons.push(`Meaning: embedding similarity ${percent(best.semantic)} between the pasted issue and ${best.id}, compared on your machine.`);
    }
    reasons.push(best.sharedTerms.length
      ? `Key terms shared with the pasted issue: ${best.sharedTerms.slice(0, maxReasonTerms).join(", ")}.`
      : "No key terms are shared, so the match is on meaning alone (for example, different wording or language).");
    if (best.serviceMatch && best.service) reasons.push(`Same service: ${best.service}.`);
    const runnerUp = result.references[1];
    if (runnerUp) {
      reasons.push(runnerUp.score < result.threshold
        ? `The next candidate, ${runnerUp.id}, scored ${percent(runnerUp.score)}, below the threshold.`
        : `${runnerUp.id} also scored ${percent(runnerUp.score)} and gives the same resolution, which supports this answer.`);
    }
    return reasons;
  }

  function referenceCard(reference: ResolutionReference, best: boolean) {
    const card = element("article", undefined, best ? "demo-record reference best" : "demo-record reference");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", reference.id, "classification"), element("span", `Score ${percent(reference.score)}`, "score"));
    if (reference.sourceCase) info.append(element("span", `Source case ${reference.sourceCase}`));
    const details = element("dl");
    details.append(element("dt", "Resolution"), element("dd", reference.resolution));
    details.append(element("dt", "Saved"), element("dd", attribution(reference)));
    if (reference.service) details.append(element("dt", "Service"), element("dd", reference.service));
    details.append(
      element("dt", "Evidence"),
      element("dd", [
        reference.semantic === null ? "meaning not compared" : `meaning ${percent(reference.semantic)}`,
        `key terms ${percent(reference.keyword)}`,
        reference.serviceMatch ? "same service" : null,
      ].filter(Boolean).join(" · ")),
    );
    card.append(info, details);
    if (reference.sharedTerms.length) {
      const terms = element("ul", undefined, "term-list");
      terms.setAttribute("aria-label", `Key terms shared with ${reference.id}`);
      terms.append(...reference.sharedTerms.slice(0, maxReferenceTerms).map((term) => element("li", term)));
      card.append(terms);
    }
    const original = element("details");
    original.append(element("summary", "Past issue text"), element("p", reference.issue, "masked-issue"));
    card.append(original);
    return card;
  }

  function actionButton(label: string, onClick: () => void) {
    const button = element("button", label);
    button.type = "button";
    button.addEventListener("click", onClick);
    return button;
  }

  function openAddForm(result: FindResult, title: string) {
    addTitle.textContent = title;
    addForm.hidden = false;
    addService.value = result.service ?? "";
    addCase.value = result.sourceCase ?? "";
    addFeedback.textContent = "";
  }

  function closeAddForm() {
    addForm.hidden = true;
    addForm.reset();
  }

  /** Swaps `anchor` for an inline form that edits the stored resolution of `id`. */
  function startEdit(
    id: string,
    current: string,
    anchor: HTMLElement,
    onSaved: (resolution: string, updatedAt: string | null, updatedBy: string | null) => void,
  ) {
    if (anchor.nextElementSibling?.classList.contains("resolution-editor")) return;
    const editor = element("form", undefined, "rule-editor resolution-editor");
    editor.setAttribute("aria-label", `Edit the resolution for ${id}`);
    const fieldId = `edit-${id}-${Math.random().toString(36).slice(2, 8)}`;
    const label = element("label", `Resolution for ${id}`);
    label.htmlFor = fieldId;
    const text = element("textarea");
    text.id = fieldId;
    text.rows = 4;
    text.maxLength = inputLimits.resolution;
    text.value = current;
    const hint = element("p", "The previous text is kept in the edit history. Identifiers are masked when saved.", "hint");
    const status = element("p", undefined, "hint");
    status.setAttribute("role", "status");
    const buttons = element("div", undefined, "rule-actions");
    const save = element("button", "Save changes");
    save.type = "submit";
    const cancel = actionButton("Cancel", () => {
      editor.remove();
      anchor.hidden = false;
    });
    buttons.append(save, cancel);
    editor.append(label, text, hint, buttons, status);
    editor.addEventListener("submit", async (event) => {
      event.preventDefault();
      const resolution = text.value.trim();
      if (!resolution) {
        status.textContent = "Enter the resolution to save.";
        text.focus();
        return;
      }
      save.disabled = true;
      status.textContent = "Saving…";
      try {
        const updated = await api.editResolution(id, resolution);
        editor.remove();
        anchor.hidden = false;
        onSaved(updated.resolution, updated.updatedAt, updated.updatedBy);
        void refreshLibrary().catch(() => undefined);
      } catch (error) {
        status.textContent = error instanceof Error ? error.message : "The resolution could not be saved.";
        save.disabled = false;
      }
    });
    anchor.hidden = true;
    anchor.after(editor);
    text.focus();
  }

  /** Re-renders the result with one reference's resolution replaced; the original result is left unchanged. */
  function applyEdit(result: FindResult, id: string, resolution: string, updatedAt: string | null, updatedBy: string | null) {
    if (!updatedAt) {
      feedback.textContent = `${id} unchanged.`;
      return;
    }
    const updated = (reference: ResolutionReference) =>
      reference.id === id ? { ...reference, resolution, updatedAt, updatedBy } : reference;
    renderResult({
      ...result,
      references: result.references.map(updated),
      suggestion: result.suggestion && updated(result.suggestion),
    });
    feedback.textContent = `${id} updated. The next lookup uses the new resolution.`;
  }

  function renderResult(result: FindResult) {
    const nodes: HTMLElement[] = [];
    // With nothing saved yet there is nothing to compare, so the search mode says nothing useful.
    modeBadge.hidden = !result.references.length;
    modeBadge.textContent = result.mode === "HYBRID" ? "Meaning + key terms" : "Key terms only";
    modeBadge.className = result.mode === "HYBRID" ? "status" : "status inactive";

    if (result.mode === "KEYWORD_ONLY" && result.references.length) {
      nodes.push(element("p", "Local embeddings are unavailable (is Ollama running with the embedding model?), so this search compared key terms only. Reworded or Arabic issues may be missed.", "demo-notice"));
    }

    const actions = element("div", undefined, "rule-actions");
    if (result.outcome === "SUGGESTED" && result.suggestion) {
      nodes.push(element("h3", "Suggested resolution", "finder-outcome suggested"));
      const suggestion = result.suggestion;
      const quote = element("blockquote", suggestion.resolution, "finder-resolution");
      nodes.push(quote);
      nodes.push(element("p", attribution(suggestion), "attribution"));
      nodes.push(element("h4", "Why this resolution", "finder-section-title"));
      const reasons = element("ul", undefined, "finder-reasoning");
      reasons.append(...reasonsFor(result, result.suggestion).map((reason) => element("li", reason)));
      nodes.push(reasons);
      actions.append(
        actionButton("Edit this resolution", () => startEdit(suggestion.id, suggestion.resolution, quote,
          (resolution, updatedAt, updatedBy) => applyEdit(result, suggestion.id, resolution, updatedAt, updatedBy))),
        actionButton("Add a different resolution", () => openAddForm(result, "Add a different resolution")),
      );
      closeAddForm();
    } else if (result.outcome === "CONFLICTING") {
      const [first, second] = result.references;
      nodes.push(element("h3", "Conflicting resolutions", "finder-outcome conflicting"));
      nodes.push(element("p", `${first.id} (${percent(first.score)}) and ${second.id} (${percent(second.score)}) both clear the threshold of ${percent(result.threshold)} but give different resolutions. Decide which one applies, or add a different resolution.`));
      for (const reference of [first, second]) {
        const quote = element("blockquote", undefined, "finder-resolution conflict");
        quote.append(element("strong", `${reference.id}: `), page.createTextNode(reference.resolution));
        nodes.push(quote);
        actions.append(actionButton(`Edit ${reference.id}`, () => startEdit(reference.id, reference.resolution, quote,
          (resolution, updatedAt, updatedBy) => applyEdit(result, reference.id, resolution, updatedAt, updatedBy))));
      }
      actions.append(actionButton("Add a different resolution", () => openAddForm(result, "Add a different resolution")));
      closeAddForm();
    } else {
      nodes.push(element("h3", "No confident resolution found", "finder-outcome not-found"));
      const best = result.references[0];
      nodes.push(element("p", best
        ? `The closest past issue, ${best.id}, scored ${percent(best.score)}, below the threshold of ${percent(result.threshold)}. Add the resolution below so the next similar issue finds it.`
        : "No resolved issues are saved yet. Add the resolution below so the next similar issue finds it."));
      openAddForm(result, "Add a resolution");
    }

    if (result.references.length) {
      const explain = actionButton("Explain with local AI", () => void runExplain(result, explain));
      actions.append(explain);
    }
    if (actions.childElementCount) nodes.push(actions);

    nodes.push(redactionSection(result));

    if (result.references.length) {
      nodes.push(element("h4", result.outcome === "NOT_FOUND" ? "Near misses" : "References", "finder-section-title"));
      const list = element("div", undefined, "rule-list");
      list.append(...result.references.map((reference, index) =>
        referenceCard(reference, index === 0 && result.outcome === "SUGGESTED")));
      nodes.push(list);
    }
    resultArea.replaceChildren(...nodes);
  }

  async function runExplain(result: FindResult, button: HTMLButtonElement) {
    button.disabled = true;
    button.textContent = "Explaining…";
    resultArea.querySelector(".ai-summary")?.remove();
    const box = element("div", undefined, "ai-summary");
    box.setAttribute("role", "status");
    try {
      const ids = result.outcome === "SUGGESTED" ? [result.references[0].id] : result.references.slice(0, 2).map(({ id }) => id);
      const { summary, model } = await api.explain(lastIssue, ids);
      const label = element("p", undefined, "record-info");
      label.append(element("strong", "AI-written summary", "classification"), element("span", `${model} · may be wrong; check the references`));
      box.append(label, element("p", summary));
    } catch (error) {
      box.append(element("p", error instanceof Error ? error.message : "The local AI summary is unavailable.", "hint"));
    } finally {
      button.disabled = false;
      button.textContent = "Explain with local AI";
    }
    button.closest(".rule-actions")!.after(box);
  }

  async function refreshLibrary() {
    const { issues, services } = await api.list();
    serviceList.replaceChildren(...services.map((service) => {
      const option = element("option");
      option.value = service;
      return option;
    }));
    const active = issues.filter((issue) => issue.active).length;
    libraryCount.textContent = `${active} active`;
    library.replaceChildren(...(issues.length ? issues.map(libraryCard) : [element("p", "No resolved issues yet. Save one from the finder above.", "hint")]));
  }

  function libraryCard(entry: ResolvedIssue) {
    const card = element("article", undefined, "demo-record");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", entry.id, "classification"));
    if (entry.sourceCase) info.append(element("span", `Source case ${entry.sourceCase}`));
    info.append(element("span", entry.active ? "Active" : "Inactive", entry.active ? "status" : "status inactive"));
    const details = element("dl");
    details.append(element("dt", "Resolution"), element("dd", entry.resolution));
    if (entry.service) details.append(element("dt", "Service"), element("dd", entry.service));
    details.append(element("dt", "Saved"), element("dd", `${when(entry.createdAt)} · ${entry.createdBy ? `by ${entry.createdBy}` : "before sign-in"}`));
    if (entry.updatedAt) details.append(element("dt", "Edited"), element("dd", `${when(entry.updatedAt)}${entry.updatedBy ? ` · by ${entry.updatedBy}` : ""}`));
    if (entry.deactivatedAt) details.append(element("dt", "Deactivated"), element("dd", `${when(entry.deactivatedAt)}${entry.deactivatedBy ? ` · by ${entry.deactivatedBy}` : ""}`));
    const issue = element("details");
    issue.append(element("summary", "Issue text"), element("p", entry.issue, "masked-issue"));
    card.append(info, details, issue);
    if (entry.active) {
      const actions = element("div", undefined, "rule-actions");
      const deactivate = actionButton("Deactivate", () => {
        if (deactivate.dataset.confirm !== "true") {
          deactivate.dataset.confirm = "true";
          deactivate.textContent = "Confirm deactivate";
          return;
        }
        deactivate.disabled = true;
        void api.deactivate(entry.id).then(async () => {
          libraryFeedback.textContent = `${entry.id} deactivated. It no longer appears in search results.`;
          await refreshLibrary();
        }).catch((error) => {
          deactivate.disabled = false;
          libraryFeedback.textContent = error instanceof Error ? error.message : "Could not deactivate.";
        });
      });
      deactivate.setAttribute("aria-label", `Deactivate ${entry.id}`);
      const editButton = actionButton("Edit", () => startEdit(entry.id, entry.resolution, details, (_, updatedAt) => {
        libraryFeedback.textContent = updatedAt ? `${entry.id} updated.` : `${entry.id} unchanged.`;
      }));
      editButton.setAttribute("aria-label", `Edit the resolution for ${entry.id}`);
      actions.append(editButton, deactivate);
      card.append(actions);
    }
    return card;
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const issue = issueInput.value.trim();
    if (!issue) {
      feedback.textContent = "Paste the customer issue to search.";
      issueInput.focus();
      return;
    }
    busy = true;
    submit.disabled = true;
    feedback.textContent = "Searching resolved issues…";
    try {
      const result = await api.find(issue, serviceInput.value.trim() || undefined);
      lastIssue = issue;
      renderResult(result);
      // An Emirates ID in the issue (shown masked above) triggers a permit lookup; cards load below.
      if (result.masked.emiratesIds > 0) void permits?.show(issue);
      else permits?.clear();
      feedback.textContent = "";
      if (!serviceInput.value && result.service) serviceInput.value = result.service;
    } catch (error) {
      feedback.textContent = error instanceof Error ? error.message : "The search could not run. Try again.";
    } finally {
      busy = false;
      submit.disabled = false;
    }
  });

  addForm.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (busy) return;
    const resolution = addResolution.value.trim();
    if (!resolution) {
      addFeedback.textContent = "Enter the resolution to save.";
      addResolution.focus();
      return;
    }
    busy = true;
    addSave.disabled = true;
    addFeedback.textContent = "Saving…";
    try {
      const { id } = await api.add({
        issue: lastIssue,
        resolution,
        service: addService.value.trim() || undefined,
        sourceCase: addCase.value.trim() || undefined,
      });
      closeAddForm();
      feedback.textContent = `Saved as ${id}. The next similar issue will find it.`;
      await refreshLibrary().catch(() => undefined);
    } catch (error) {
      addFeedback.textContent = error instanceof Error ? error.message : "The resolution could not be saved.";
    } finally {
      busy = false;
      addSave.disabled = false;
    }
  });

  addCancel.addEventListener("click", closeAddForm);

  void refreshLibrary().catch(() => {
    library.replaceChildren(element("p", "Resolved issues could not load. Reload the page to try again.", "hint"));
  });
}
