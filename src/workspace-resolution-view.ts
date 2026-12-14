import type { PermitApi } from "./permits";
import type { FindResult, ResolutionApi, ResolutionReference, ResolvedIssue } from "./resolution-finder";
import { resolutionRenderers } from "./resolution-render";
import { applyInputLimits, inputLimits } from "./limits";
import { mountPermitCards } from "./workspace-permits-view";
import { ruleRenderers, type RuleCheckState } from "./rule-render";
import { checkedRuleRenderers } from "./rule-check-render";
import type { RuleTopic } from "./rule-steps";
import { detectTopic } from "./rule-topic";
import { applicableRules, lookupRecords, recordsForAi, type DataRecord, type RuleApi } from "./rules";
import { attachWordingAssist } from "./wording-assist";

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

export function mountResolutionFinder(workspace: HTMLElement, api: ResolutionApi, permitApi?: PermitApi, ruleApi?: RuleApi) {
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
  const addIncident = addForm.querySelector<HTMLInputElement>("#finder-add-incident")!;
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
    "finder-add-incident": "incident",
  });
  attachWordingAssist(addResolution, api);
  let lastIssue = "";
  let lastResult: FindResult | null = null;
  // Permit and PoD records for rule checks: null while the permit lookup for this search is running.
  let ruleRecords: DataRecord[] | null = null;
  let ruleTopic: RuleTopic | null = null;
  // AI checks of rules for the current search, by rule ID.
  let ruleChecks = new Map<string, RuleCheckState>();
  let search = 0;
  let busy = false;

  const { element, percent, when, attribution, describeMasking, redactionSection, reasonsFor, referenceCard } = resolutionRenderers(page);

  const { ruleSection } = ruleRenderers(page, { use: useRuleMessage });
  const { checkedRuleSection } = checkedRuleRenderers(page, { use: useRuleMessage });

  /** Appends a rule's message to the resolution being written: an open inline edit, else the add form. */
  function useRuleMessage(message: string, ruleId: string) {
    const target = resultArea.querySelector<HTMLTextAreaElement>(".resolution-editor textarea")
      ?? (addForm.hidden && lastResult ? (openAddForm(lastResult, "Add a resolution"), addResolution) : addResolution);
    target.value = target.value.trim() ? `${target.value.trimEnd()}\n\n${message}` : message;
    target.dispatchEvent(new Event("input", { bubbles: true }));
    target.focus();
    feedback.textContent = `Added the message from ${ruleId}. Review it before saving.`;
  }

  /** Re-renders only the rules section, leaving the rest of the result (and any typed text) alone. */
  function refreshRules(result: FindResult) {
    const current = resultArea.querySelector("#finder-rules");
    const next = ruleSection(result.rules, ruleRecords, ruleChecks);
    if (current && next) current.replaceWith(next);
    else current?.remove();
  }

  function renderRuleChecks(result: FindResult) {
    return checkedRuleSection(result.rules?.checked ?? [], ruleRecords, ruleTopic, (topic) => {
      ruleTopic = topic;
      refreshRuleChecks(result);
    });
  }

  function refreshRuleChecks(result: FindResult) {
    const current = resultArea.querySelector("#finder-rule-checks");
    if (!current) return;
    const next = renderRuleChecks(result);
    const pickerFocused = current.querySelector("select") === page.activeElement;
    if (next) {
      current.replaceWith(next);
      if (pickerFocused) next.querySelector("select")?.focus();
    } else current.remove();
  }

  /** After lookup, check confirmed rules and start the legacy rules' AI checks. */
  async function showRuleRecords(result: FindResult, records: DataRecord[], thisSearch: number) {
    ruleRecords = records;
    refreshRuleChecks(result);
    const candidates = result.rules ? applicableRules(result.rules, records).aiCandidates : [];
    const pending = ruleApi ? candidates : [];
    for (const { rule } of pending) ruleChecks.set(rule.id, { status: "checking" });
    for (const { rule } of candidates.filter((candidate) => !pending.includes(candidate))) {
      ruleChecks.set(rule.id, { status: "failed", error: "AI checks aren't available here." });
    }
    refreshRules(result);
    // The local model handles one request at a time, so checks run in turn.
    for (const { rule } of pending) {
      const state: RuleCheckState = await ruleApi!.check(lastIssue, rule.id, recordsForAi(rule, records)).then(
        (check) => ({ status: "done", check }),
        (error) => ({ status: "failed", error: error instanceof Error ? error.message : "The AI check failed." }),
      );
      if (thisSearch !== search) return;
      ruleChecks = new Map(ruleChecks).set(rule.id, state);
      refreshRules(result);
    }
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
    addIncident.value = result.incident ?? "";
    addFeedback.textContent = "";
  }

  function closeAddForm() {
    addForm.hidden = true;
    addForm.reset();
  }

  type SavedEdit = (resolution: string, updatedAt: string | null, updatedBy: string | null) => void;

  /** The inline edit form's elements, prefilled with the current resolution. */
  function editorForm(id: string, current: string) {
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
    const status = element("p", undefined, "hint");
    status.setAttribute("role", "status");
    const save = element("button", "Save changes");
    save.type = "submit";
    const cancel = element("button", "Cancel");
    cancel.type = "button";
    const buttons = element("div", undefined, "rule-actions");
    buttons.append(save, cancel);
    const hint = element("p", "The previous text is kept in the edit history. Identifiers are masked when saved.", "hint");
    editor.append(label, text, hint, buttons, status);
    attachWordingAssist(text, api);
    return { editor, text, status, save, cancel };
  }

  /** Swaps `anchor` for an inline form that edits the stored resolution of `id`. */
  function startEdit(id: string, current: string, anchor: HTMLElement, onSaved: SavedEdit) {
    if (anchor.nextElementSibling?.classList.contains("resolution-editor")) return;
    const { editor, text, status, save, cancel } = editorForm(id, current);
    const close = () => {
      editor.remove();
      anchor.hidden = false;
    };
    cancel.addEventListener("click", close);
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
        close();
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

  /** Outcome section: heading, text and the actions that belong to it. Built without side effects. */
  type OutcomeView = { nodes: HTMLElement[]; actions: HTMLButtonElement[]; showAddForm: boolean };

  function editButton(label: string, result: FindResult, reference: ResolutionReference, anchor: HTMLElement) {
    return actionButton(label, () => startEdit(reference.id, reference.resolution, anchor,
      (resolution, updatedAt, updatedBy) => applyEdit(result, reference.id, resolution, updatedAt, updatedBy)));
  }

  const addDifferentButton = (result: FindResult) =>
    actionButton("Add a different resolution", () => openAddForm(result, "Add a different resolution"));

  function suggestedView(result: FindResult, suggestion: ResolutionReference): OutcomeView {
    const quote = element("blockquote", suggestion.resolution, "finder-resolution");
    const reasons = element("ul", undefined, "finder-reasoning");
    reasons.append(...reasonsFor(result, suggestion).map((reason) => element("li", reason)));
    return {
      nodes: [
        element("h3", "Suggested resolution", "finder-outcome suggested"),
        quote,
        element("p", attribution(suggestion), "attribution"),
        element("h4", "Why this resolution", "finder-section-title"),
        reasons,
      ],
      actions: [editButton("Edit this resolution", result, suggestion, quote), addDifferentButton(result)],
      showAddForm: false,
    };
  }

  function conflictingView(result: FindResult): OutcomeView {
    const [first, second] = result.references;
    const quotes = [first, second].map((reference) => {
      const quote = element("blockquote", undefined, "finder-resolution conflict");
      quote.append(element("strong", `${reference.id}: `), page.createTextNode(reference.resolution));
      return { reference, quote };
    });
    return {
      nodes: [
        element("h3", "Conflicting resolutions", "finder-outcome conflicting"),
        element("p", `${first.id} (${percent(first.score)}) and ${second.id} (${percent(second.score)}) both clear the threshold of ${percent(result.threshold)} but give different resolutions. Decide which one applies, or add a different resolution.`),
        ...quotes.map(({ quote }) => quote),
      ],
      actions: [
        ...quotes.map(({ reference, quote }) => editButton(`Edit ${reference.id}`, result, reference, quote)),
        addDifferentButton(result),
      ],
      showAddForm: false,
    };
  }

  function notFoundView(result: FindResult): OutcomeView {
    const best = result.references[0];
    const explanation = best
      ? `The closest past issue, ${best.id}, scored ${percent(best.score)}, below the threshold of ${percent(result.threshold)}. Add the resolution below so the next similar issue finds it.`
      : "No resolved issues are saved yet. Add the resolution below so the next similar issue finds it.";
    return {
      nodes: [element("h3", "No confident resolution found", "finder-outcome not-found"), element("p", explanation)],
      actions: [],
      showAddForm: true,
    };
  }

  function outcomeView(result: FindResult): OutcomeView {
    if (result.outcome === "SUGGESTED" && result.suggestion) return suggestedView(result, result.suggestion);
    if (result.outcome === "CONFLICTING") return conflictingView(result);
    return notFoundView(result);
  }

  function referenceList(result: FindResult) {
    const list = element("div", undefined, "rule-list");
    list.append(...result.references.map((reference, index) =>
      referenceCard(reference, index === 0 && result.outcome === "SUGGESTED")));
    return [element("h4", result.outcome === "NOT_FOUND" ? "Near misses" : "References", "finder-section-title"), list];
  }

  function showSearchMode(result: FindResult) {
    // With nothing saved yet there is nothing to compare, so the search mode says nothing useful.
    modeBadge.hidden = !result.references.length;
    modeBadge.textContent = result.mode === "HYBRID" ? "Meaning + key terms" : "Key terms only";
    modeBadge.className = result.mode === "HYBRID" ? "status" : "status inactive";
  }

  function renderResult(result: FindResult) {
    lastResult = result;
    showSearchMode(result);
    const keywordOnly = result.mode === "KEYWORD_ONLY" && result.references.length > 0;
    const notice = keywordOnly
      ? [element("p", "Local embeddings are unavailable (is Ollama running with the embedding model?), so this search compared key terms only. Reworded or Arabic issues may be missed.", "demo-notice")]
      : [];
    const outcome = outcomeView(result);
    const actions = element("div", undefined, "rule-actions");
    actions.append(...outcome.actions);
    if (result.references.length) {
      const explain = actionButton("Explain with local AI", () => void runExplain(result, explain));
      actions.append(explain);
    }
    resultArea.replaceChildren(
      ...notice,
      ...outcome.nodes,
      ...(actions.childElementCount ? [actions] : []),
      ...[renderRuleChecks(result), ruleSection(result.rules, ruleRecords, ruleChecks)].filter((node): node is HTMLElement => node !== null),
      redactionSection(result),
      ...(result.references.length ? referenceList(result) : []),
    );
    if (outcome.showAddForm) openAddForm(result, "Add a resolution");
    else closeAddForm();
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
    if (entry.incident) info.append(element("span", `Incident ${entry.incident}`));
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
      const thisSearch = ++search;
      lastIssue = issue;
      ruleTopic = detectTopic(lastIssue);
      ruleRecords = permits ? null : [];
      ruleChecks = new Map();
      renderResult(result);
      // Every search checks the issue for Emirates IDs and application IDs (pattern match plus the local AI).
      // The permit section appears straight away when the pattern match found one, otherwise only if the AI finds one.
      // The lookup results feed confirmed rule checks and opt-in legacy AI checks.
      void permits?.show(issue, result.masked.emiratesIds > 0 || result.applicationIds.length > 0).then((response) => {
        if (thisSearch === search) void showRuleRecords(result, response ? lookupRecords(response) : [], thisSearch);
      });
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
        incident: addIncident.value.trim() || undefined,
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
