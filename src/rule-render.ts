// "Matching rules" section of the finder result, with responses that can be copied together.
import { elementFactory } from "./dom";
import type { AppliedRule, DataRecord, RuleCheck, RuleMatches } from "./rules";
import { applicableRules } from "./rules";

const percent = (value: number) => `${Math.round(value * 100)}%`;

/** Where each rule's AI check stands for the current search. */
export type RuleCheckState = { status: "checking" } | { status: "done"; check: RuleCheck } | { status: "failed"; error: string };

export interface RuleSectionActions {
  /** Puts the text into the resolution being written. */
  use(text: string, ruleId: string): void;
}

const verdictLabels = { yes: "applies", no: "doesn't apply", unclear: "may apply (the data doesn't say)" } as const;

export function ruleRenderers(page: Document, actions: RuleSectionActions) {
  const element = elementFactory(page);

  function reasons(applied: AppliedRule, threshold: number) {
    const list = element("ul", undefined, "finder-reasoning");
    const { textMatch, rule } = applied;
    if (textMatch) {
      const parts = [`score ${percent(textMatch.score)} against a threshold of ${percent(threshold)}`];
      if (textMatch.semantic !== null) parts.push(`meaning similarity ${textMatch.semantic.toFixed(2)}`);
      if (textMatch.sharedTerms.length) parts.push(`shared terms: ${textMatch.sharedTerms.slice(0, 6).join(", ")}`);
      if (textMatch.serviceMatch) parts.push("same service");
      list.append(element("li", `The issue matches "${rule.appliesWhen}" (${parts.join("; ")}).`));
    }
    return list;
  }

  function button(label: string, onClick: () => void) {
    const created = element("button", label);
    created.type = "button";
    created.addEventListener("click", onClick);
    return created;
  }

  function copyButton(text: string, status: HTMLElement, label = "Copy message") {
    return button(label, () => {
      const clipboard = page.defaultView?.navigator.clipboard;
      if (!clipboard) {
        status.textContent = "Copying isn't available here; select the text and copy it.";
        return;
      }
      void clipboard.writeText(text).then(
        () => (status.textContent = "Copied."),
        () => (status.textContent = "Couldn't copy; select the text and copy it."),
      );
    });
  }

  function header(applied: AppliedRule, badges: string[]) {
    const info = element("p", undefined, "record-info");
    info.append(element("strong", applied.rule.id, "classification"), element("span", applied.rule.title));
    if (applied.textMatch) info.append(element("span", `Issue match ${percent(applied.textMatch.score)}`, "status"));
    info.append(...badges.map((badge) => element("span", badge, "status")));
    return info;
  }

  function statusLine() {
    const status = element("p", undefined, "hint");
    status.setAttribute("role", "status");
    return status;
  }

  function card(applied: AppliedRule, threshold: number) {
    const { rule } = applied;
    const article = element("article", undefined, "demo-record rule-match");
    const status = statusLine();
    const buttons = element("div", undefined, "rule-actions");
    buttons.append(button("Add to resolution", () => actions.use(rule.message, rule.id)), copyButton(rule.message, status));
    article.append(header(applied, []), reasons(applied, threshold), element("blockquote", rule.message, "finder-resolution"), buttons, status);
    return article;
  }

  /** A rule with an AI check: checking, the verdict with the AI's response, or why it couldn't be checked. */
  function aiCard(applied: AppliedRule, threshold: number, state: RuleCheckState | undefined) {
    const { rule } = applied;
    const article = element("article", undefined, "demo-record rule-match");
    const list = reasons(applied, threshold);
    const status = statusLine();
    const buttons = element("div", undefined, "rule-actions");
    const nodes: HTMLElement[] = [];
    if (!state || state.status === "checking") {
      list.append(element("li", "The local AI is checking this rule against the customer's data…"));
    } else if (state.status === "failed") {
      list.append(element("li", `AI check unavailable: ${state.error}`));
      if (rule.message) buttons.append(button("Add rule message", () => actions.use(rule.message, rule.id)));
    } else {
      const { check } = state;
      list.append(element("li", `AI (${check.model}): ${verdictLabels[check.applies]}. ${check.reason}`));
      if (check.applies === "no") article.classList.add("rule-not-applying");
      if (check.response) {
        nodes.push(element("p", "AI-written response for this customer · check before use", "record-info"));
        nodes.push(element("blockquote", check.response, "finder-resolution ai-response"));
        buttons.append(button("Add AI response", () => actions.use(check.response, rule.id)), copyButton(check.response, status, "Copy AI response"));
      }
      if (check.applies !== "no" && rule.message) buttons.append(button("Add rule message", () => actions.use(rule.message, rule.id)));
    }
    const message = rule.message ? element("details") : null;
    if (message) message.append(element("summary", "Legacy rule message"), element("p", rule.message));
    article.append(header(applied, ["AI check"]), list, ...nodes, ...(message ? [message] : []), ...(buttons.childElementCount ? [buttons] : []), status);
    return article;
  }

  /**
   * The section, or null when no rule applies or is being checked. `checks` holds the AI checks
   * started for this search; rules that need one but have none yet are shown as checking.
   */
  function ruleSection(matches: RuleMatches | null | undefined, records: DataRecord[] | null, checks: ReadonlyMap<string, RuleCheckState> = new Map()) {
    if (!matches) return null;
    const { applied, aiCandidates, waitingForData } = applicableRules(matches, records);
    if (!applied.length && !aiCandidates.length && !waitingForData) return null;
    const verdict = (candidate: AppliedRule) => {
      const state = checks.get(candidate.rule.id);
      return state?.status === "done" ? state.check.applies : undefined;
    };
    const applying = applied.length + aiCandidates.filter((candidate) => verdict(candidate) === "yes" || verdict(candidate) === "unclear").length;
    const section = element("section", undefined, "finder-rules");
    section.id = "finder-rules";
    section.setAttribute("aria-label", "Matching rules");
    // Rules the AI says don't apply go last.
    const ordered = [...aiCandidates].sort((a, b) => Number(verdict(a) === "no") - Number(verdict(b) === "no"));
    const responses = [
      ...applied.map(({ rule }) => rule.message),
      ...ordered.flatMap((candidate) => {
        const state = checks.get(candidate.rule.id);
        return state?.status === "done" && state.check.applies !== "no" && state.check.response ? [state.check.response] : [];
      }),
    ].filter(Boolean);
    const heading = element("div", undefined, "rule-section-heading");
    heading.append(element("h4", `Matching rules (${applying})`, "finder-section-title"));
    if (responses.length) {
      const status = statusLine();
      heading.append(copyButton(responses.join("\n\n"), status, "Copy responses"), status);
    }
    section.append(heading);
    section.append(...applied.map((rule) => card(rule, matches.threshold)));
    section.append(...ordered.map((candidate) => aiCard(candidate, matches.threshold, checks.get(candidate.rule.id))));
    if (waitingForData) section.append(element("p", "Rules with an AI check run once the permit lookup finishes…", "hint"));
    return section;
  }

  return { ruleSection };
}
