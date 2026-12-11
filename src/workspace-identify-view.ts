import { applyInputLimits } from "./limits";
import { copyButton } from "./copy-button";
import { renderDataCheck, renderDataCheckStatus, type DataCheckResult } from "./identify-data-render";
import type { SourceFields } from "./server/resolution-import";

export interface IdentifyCandidate {
  id: string; text: string; matchText?: string | null; fields: SourceFields | null;
  score: number; sharedTerms: string[]; semantic: number | null; keyword: number;
}
export interface IdentifyApi {
  find(issue: string): Promise<{ mode: "HYBRID" | "KEYWORD_ONLY"; candidates: IdentifyCandidate[] }>;
  checkFit(issue: string, id: string): Promise<{ id: string; fits: "yes" | "no" | "unclear"; reason: string; model: string }>;
  analyze(issue: string, verdicts: CandidateVerdict[]): Promise<IdentifyAnalysis>;
  checkData(issue: string, id: string): Promise<DataCheckResult>;
}
export interface CandidateVerdict {
  id: string; fits: "yes" | "no" | "unclear" | "unavailable"; reason: string;
  data?: { verdict: DataCheckResult["verdict"]; summary: string };
}
/** How many of the top matches are checked against the customer's data before the analysis. */
const dataCheckedBeforeAnalysis = 2;
export interface IdentifyAnalysis { issueProblem: string; bestId: string | null; analysis: string; needed: string; overruled: boolean; model: string }

export function mountIdentify(workspace: HTMLElement, api: IdentifyApi) {
  const page = workspace.ownerDocument;
  const form = workspace.querySelector<HTMLFormElement>("#identify-form")!;
  const input = workspace.querySelector<HTMLTextAreaElement>("#identify-issue")!;
  const submit = workspace.querySelector<HTMLButtonElement>("#identify-submit")!;
  const feedback = workspace.querySelector<HTMLElement>("#identify-feedback")!;
  const result = workspace.querySelector<HTMLElement>("#identify-result")!;
  const mode = workspace.querySelector<HTMLElement>("#identify-mode")!;
  applyInputLimits(workspace, { "identify-issue": "issue" });
  let search = 0;
  const analysis = {
    box: workspace.querySelector<HTMLElement>("#identify-analysis")!,
    status: workspace.querySelector<HTMLElement>("#identify-analysis-status")!,
    verdict: workspace.querySelector<HTMLElement>("#identify-analysis-verdict")!,
    problem: workspace.querySelector<HTMLElement>("#identify-analysis-problem")!,
    text: workspace.querySelector<HTMLElement>("#identify-analysis-text")!,
    needed: workspace.querySelector<HTMLElement>("#identify-analysis-needed")!,
  };

  /** Shows one line of the analysis, or hides it when empty. */
  function line(target: HTMLElement, text: string) {
    target.textContent = text;
    target.hidden = !text;
  }

  function resetAnalysis(status: string) {
    analysis.box.hidden = !status;
    analysis.box.dataset.outcome = "";
    line(analysis.status, status);
    for (const target of [analysis.verdict, analysis.problem, analysis.text, analysis.needed]) line(target, "");
  }

  function showAnalysis(result: IdentifyAnalysis) {
    analysis.box.dataset.outcome = result.bestId ? "match" : "none";
    line(analysis.status, "");
    line(analysis.verdict, result.bestId ? `Best match: ${result.bestId}` : "No saved resolution covers this issue");
    line(analysis.problem, result.issueProblem ? `Customer's problem: ${result.issueProblem}` : "");
    line(analysis.text, result.analysis + (result.overruled ? " (The AI's pick was set aside by its own card check, so no match is shown.)" : ""));
    line(analysis.needed, result.needed ? `Resolution to add: ${result.needed}` : "");
    markBest(result.bestId);
  }

  /**
   * Looks the customer up and checks one resolution against their records with the local AI (ADR 0007).
   * The result is shown on the card for the agent only; nothing is stored.
   */
  async function checkData(article: HTMLElement, id: string, current: number): Promise<DataCheckResult | null> {
    const area = article.querySelector<HTMLElement>(".identify-data")!;
    const button = article.querySelector<HTMLButtonElement>(".identify-data-button")!;
    area.hidden = false;
    button.disabled = true;
    renderDataCheckStatus(area, "Looking up the customer and checking this resolution against their records…", "running");
    try {
      const outcome = await api.checkData(input.value.trim(), id);
      if (current !== search) return null;
      renderDataCheck(area, outcome);
      if (outcome.verdict === "supports") restore(article);
      return outcome;
    } catch (error) {
      if (current === search) renderDataCheckStatus(area, error instanceof Error ? error.message : "The data check is unavailable.", "error");
      return null;
    } finally {
      button.disabled = false;
    }
  }

  /** Brings back a card the text-only check set aside, once the customer's data supports it. */
  function restore(article: HTMLElement) {
    if (!article.classList.contains("set-aside")) return;
    article.classList.remove("set-aside");
    article.querySelector(".identify-set-aside")?.remove();
    const label = page.createElement("p"); label.className = "identify-restored";
    label.textContent = "Brought back: the customer's data supports it, though the text-only check didn't";
    article.prepend(label);
    article.dataset.fit = "data";
    updateNoneFound();
  }

  /**
   * Checks the top matches against the customer's data before the analysis, whatever their text-only verdict:
   * customers describe symptoms loosely, and the records often settle it. Stops at once when the issue has
   * nothing to look up.
   */
  async function checkTopWithData(candidates: IdentifyCandidate[], verdicts: CandidateVerdict[], current: number) {
    for (const candidate of candidates.slice(0, dataCheckedBeforeAnalysis)) {
      const article = [...result.querySelectorAll<HTMLElement>(".identify-card")].find((item) => item.dataset.id === candidate.id);
      if (!article || current !== search) return;
      const outcome = await checkData(article, candidate.id, current);
      if (!outcome) continue;
      const verdict = verdicts.find((item) => item.id === candidate.id);
      if (verdict) verdict.data = { verdict: outcome.verdict, summary: outcome.summary };
      if (outcome.verdict === "no-data") return;
    }
  }

  /** Highlights the analysed best match and moves it first. */
  function markBest(bestId: string | null) {
    for (const article of result.querySelectorAll<HTMLElement>(".identify-card")) {
      const best = article.dataset.id === bestId;
      article.classList.toggle("best-match", best);
      if (best) result.prepend(article);
    }
  }

  /** Reasons over every checked card together, once all card checks have finished. */
  async function analyse(issue: string, verdicts: CandidateVerdict[], current: number) {
    if (!verdicts.length || current !== search) return;
    resetAnalysis("The local AI is analysing the matches…");
    try {
      const outcome = await api.analyze(issue, verdicts);
      if (current !== search) return;
      showAnalysis(outcome);
      // A best match outside the data-checked top matches is checked now; other cards on request.
      const best = [...result.querySelectorAll<HTMLElement>(".identify-card")].find((item) => item.dataset.id === outcome.bestId);
      const nothingToLookUp = verdicts.some((item) => item.data?.verdict === "no-data");
      if (best && !nothingToLookUp && !verdicts.some((item) => item.id === outcome.bestId && item.data)) await checkData(best, best.dataset.id!, current);
    } catch {
      if (current === search) resetAnalysis("Analysis unavailable; review the cards yourself.");
    }
  }

  function field(list: HTMLElement, name: string, value: string | undefined) {
    if (!value) return;
    const dt = page.createElement("dt"); dt.textContent = name;
    const dd = page.createElement("dd"); dd.textContent = value;
    list.append(dt, dd);
  }

  function card(candidate: IdentifyCandidate) {
    const article = page.createElement("article"); article.className = "rule-card identify-card";
    article.dataset.id = candidate.id;
    const title = page.createElement("h3"); title.textContent = `${candidate.id} · Score ${candidate.score.toFixed(2)}`;
    const why = page.createElement("p"); why.textContent = candidate.sharedTerms.length ? `Why it matched: ${candidate.sharedTerms.join(", ")}` : "Why it matched: local meaning similarity";
    const verify = page.createElement("p"); verify.className = "identify-verify";
    verify.textContent = candidate.fields?.check ? `What to verify: ${candidate.fields.check}` : "What to verify: Review this resolution against the issue.";
    const problem = page.createElement("p"); problem.className = "match-text";
    problem.textContent = candidate.matchText ? `Problem it answers: ${candidate.matchText}` : "";
    const text = page.createElement("pre"); text.className = "resolution-import-text"; text.textContent = candidate.text;
    const fields = page.createElement("dl");
    field(fields, "Issue type", candidate.fields?.issueType);
    field(fields, "When", candidate.fields?.when);
    field(fields, "Check", candidate.fields?.check);
    field(fields, "Outcome", candidate.fields?.outcome);
    field(fields, "Explanation", candidate.fields?.explanation);
    const verdict = page.createElement("p"); verdict.className = "identify-verdict"; verdict.textContent = "AI check pending…";
    const copy = copyButton(page, candidate.text);
    const actions = page.createElement("div"); actions.className = "identify-actions";
    const dataButton = page.createElement("button"); dataButton.type = "button"; dataButton.className = "identify-data-button";
    dataButton.textContent = "Check with customer data";
    dataButton.addEventListener("click", () => { void checkData(article, candidate.id, search); });
    actions.append(dataButton, copy.button, copy.status);
    const data = page.createElement("div"); data.className = "identify-data"; data.hidden = true;
    article.append(title, why, ...(candidate.matchText ? [problem] : []), verify, text, fields, verdict, data, actions);
    return article;
  }

  /** Labels a card the AI check rejected and moves it below the others. */
  function setAside(article: HTMLElement) {
    article.classList.add("set-aside");
    const label = page.createElement("p"); label.className = "identify-set-aside"; label.textContent = "Set aside by AI check";
    article.prepend(label);
    result.append(article);
  }

  function updateNoneFound() {
    const cards = [...result.querySelectorAll<HTMLElement>(".identify-card")];
    result.querySelector("#identify-none")?.remove();
    if (!cards.length || cards.every((item) => item.dataset.fit === "no")) {
      const notice = page.createElement("p"); notice.id = "identify-none"; notice.textContent = "No confident resolution found";
      result.prepend(notice);
    }
  }

  async function checkCandidates(issue: string, candidates: IdentifyCandidate[], current: number) {
    const verdicts: CandidateVerdict[] = [];
    for (const candidate of candidates) {
      const article = [...result.querySelectorAll<HTMLElement>(".identify-card")].find((item) => item.dataset.id === candidate.id);
      if (!article || current !== search) return;
      const verdict = article.querySelector<HTMLElement>(".identify-verdict")!;
      verdict.textContent = "AI check running…";
      try {
        const check = await api.checkFit(issue, candidate.id);
        if (current !== search) return;
        article.dataset.fit = check.fits;
        verdict.textContent = `AI (${check.model}): ${{ yes: "Fits", no: "Doesn't fit", unclear: "Unclear" }[check.fits]}. ${check.reason}`;
        verdicts.push({ id: candidate.id, fits: check.fits, reason: check.reason });
        if (check.fits === "no") { setAside(article); }
      } catch {
        if (current !== search) return;
        article.dataset.fit = "unavailable";
        verdict.textContent = "AI check unavailable; review the match yourself.";
        verdicts.push({ id: candidate.id, fits: "unavailable", reason: "" });
      }
      updateNoneFound();
    }
    // Without any working card check, the analysis would have nothing to go on.
    if (!verdicts.some((item) => item.fits !== "unavailable")) return;
    await checkTopWithData(candidates, verdicts, current);
    await analyse(issue, verdicts, current);
  }

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const issue = input.value.trim();
    if (!issue) { feedback.textContent = "Paste the customer issue to identify."; return; }
    const current = ++search;
    submit.disabled = true; feedback.textContent = "Identifying…"; result.replaceChildren(); resetAnalysis("");
    try {
      const found = await api.find(issue);
      if (current !== search) return;
      mode.hidden = false; mode.textContent = found.mode === "KEYWORD_ONLY" ? "Key terms only · local embeddings unavailable" : "Hybrid match";
      result.replaceChildren(...found.candidates.map(card));
      updateNoneFound();
      feedback.textContent = "";
      void checkCandidates(issue, found.candidates, current);
    } catch (error) { if (current === search) feedback.textContent = error instanceof Error ? error.message : "Identify is unavailable."; }
    finally { if (current === search) submit.disabled = false; }
  });
}
