import { elementFactory } from "./dom";
import { detailFit, isSetAside, type DetailCheck, type FindResult, type MaskedCounts, type Redaction, type ResolutionReference } from "./resolution-finder";

const maxReasonTerms = 8;
const maxReferenceTerms = 10;

const maskedLabels: Record<keyof MaskedCounts, [string, string]> = {
  emiratesIds: ["Emirates ID number", "Emirates ID numbers"],
  plates: ["plate", "plates"],
  phones: ["phone number", "phone numbers"],
  emails: ["email address", "email addresses"],
};

/**
 * Pure rendering helpers for the resolution finder: they build elements from a FindResult and hold
 * no state, so the finder view only wires them to events.
 */
export function resolutionRenderers(page: Document) {
  const element = elementFactory(page);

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
    const kept = [result.sourceCase && `case number ${result.sourceCase}`, result.incident && `incident number ${result.incident}`].filter(Boolean);
    if (kept.length) {
      wrapper.append(element("p", `Kept as written: ${kept.join(" and ")}, so references can be traced to their ticket.`, "hint"));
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

  const names = (items: string[]) => items.join(" and ");
  const shared = ({ saved, pasted }: DetailCheck) => names(saved.filter((item) => pasted.includes(item)));

  /**
   * Why a case wasn't suggested despite its score, e.g. "it names Dubai, and the pasted issue names only Abu Dhabi"
   * or "it is about vehicle details, and the pasted issue is about contact details".
   */
  const setAsideReason = ({ emirates, subjects }: ResolutionReference) => [
    detailFit(emirates) === "conflict" && `it names ${names(emirates!.saved)}, and the pasted issue names only ${names(emirates!.pasted)}`,
    detailFit(subjects) === "conflict" && `it is about ${names(subjects!.saved)}, and the pasted issue is about ${names(subjects!.pasted)}`,
    detailFit(subjects) === "unconfirmed" && `it is about ${names(subjects!.saved)}, and the pasted issue doesn't mention them`,
  ].filter(Boolean).join("; ");

  /** The emirates and subject lines of a suggestion's reasoning: what both share, or which emirate to check. */
  function detailReasons(best: ResolutionReference) {
    const reasons: string[] = [];
    const emirates = detailFit(best.emirates);
    if (emirates === "match") reasons.push(`Same emirate: both name ${shared(best.emirates!)}.`);
    if (emirates === "unconfirmed") reasons.push(`${best.id} names ${names(best.emirates!.saved)}, but the pasted issue doesn't name an emirate. Check which emirate applies before using this resolution.`);
    const subjects = detailFit(best.subjects);
    if (subjects === "match") reasons.push(`Same subject: both are about ${shared(best.subjects!)}.`);
    return reasons;
  }

  function runnerUpReason(result: FindResult, runnerUp: ResolutionReference) {
    if (isSetAside(runnerUp)) return `${runnerUp.id} scored ${percent(runnerUp.score)} but was set aside: ${setAsideReason(runnerUp)}.`;
    if (runnerUp.hasProblemOverlap === false) {
      return `The next candidate, ${runnerUp.id}, scored ${percent(runnerUp.score)} but shares no problem-specific term with the pasted issue, so it isn't counted.`;
    }
    if (runnerUp.score < result.threshold) return `The next candidate, ${runnerUp.id}, scored ${percent(runnerUp.score)}, below the threshold.`;
    const best = result.references[0];
    if (result.outcome === "CONFLICTING") {
      return `${runnerUp.id} scored ${percent(runnerUp.score)}, close to ${best.id} (${percent(best.score)}), but gives a different resolution. Check which one fits this issue.`;
    }
    if (result.conflictMargin !== undefined && best.score - runnerUp.score >= result.conflictMargin) {
      return `${runnerUp.id} also cleared the threshold at ${percent(runnerUp.score)}, but ${best.id} is well ahead at ${percent(best.score)}, so it is suggested on its own. ${runnerUp.id} is under References if it also applies.`;
    }
    return `${runnerUp.id} also scored ${percent(runnerUp.score)} and gives the same resolution, which supports this answer.`;
  }

  function reasonsFor(result: FindResult, best: ResolutionReference) {
    const reasons: string[] = [];
    reasons.push(`Match score ${percent(best.score)} is at or above the confidence threshold of ${percent(result.threshold)}.`);
    if (best.semantic !== null) {
      reasons.push(best.semanticVia === "resolution"
        ? `Meaning: the pasted issue is closest to ${best.id}'s resolution text (embedding similarity ${percent(best.semantic)} after a small discount for comparing with a resolution), compared on your machine.`
        : `Meaning: embedding similarity ${percent(best.semantic)} between the pasted issue and ${best.id}, compared on your machine.`);
    }
    reasons.push(best.sharedTerms.length
      ? `Key terms shared with the pasted issue: ${best.sharedTerms.slice(0, maxReasonTerms).join(", ")}.`
      : "No key terms are shared, so the match is on meaning alone (for example, different wording or language).");
    if (best.serviceMatch && best.service) reasons.push(`Same service: ${best.service}.`);
    reasons.push(...detailReasons(best));
    const runnerUp = result.references[1];
    if (runnerUp) reasons.push(runnerUpReason(result, runnerUp));
    return reasons;
  }

  /** A near miss as a one-line summary (ID, score, start of the resolution) that expands into its full card. */
  function nearMissRow(reference: ResolutionReference) {
    const row = element("details", undefined, "near-miss");
    const summary = element("summary");
    summary.append(
      element("strong", reference.id, "classification"),
      element("span", `Score ${percent(reference.score)}`, "score"),
      ...(isSetAside(reference) ? [element("span", "Set aside", "status inactive")] : []),
      ...(!isSetAside(reference) && reference.hasProblemOverlap === false ? [element("span", "No shared problem term", "status inactive")] : []),
      element("span", reference.resolution.replace(/\s+/g, " "), "near-miss-text"),
    );
    summary.setAttribute("aria-label", `${reference.id}, score ${percent(reference.score)}: ${reference.resolution}. Show details`);
    row.append(summary, referenceCard(reference, false));
    return row;
  }

  function referenceCard(reference: ResolutionReference, best: boolean) {
    const card = element("article", undefined, best ? "demo-record reference best" : "demo-record reference");
    const info = element("p", undefined, "record-info");
    info.append(element("strong", reference.id, "classification"), element("span", `Score ${percent(reference.score)}`, "score"));
    if (reference.sourceCase) info.append(element("span", `Source case ${reference.sourceCase}`));
    if (reference.incident) info.append(element("span", `Incident ${reference.incident}`));
    const details = element("dl");
    details.append(element("dt", "Resolution"), element("dd", reference.resolution));
    details.append(element("dt", "Saved"), element("dd", attribution(reference)));
    if (reference.service) details.append(element("dt", "Service"), element("dd", reference.service));
    details.append(
      element("dt", "Evidence"),
      element("dd", [
        reference.semantic === null ? "meaning not compared"
          : `meaning ${percent(reference.semantic)}${reference.semanticVia === "resolution" ? " (resolution text)" : ""}`,
        `key terms ${percent(reference.keyword)}`,
        reference.serviceMatch ? "same service" : null,
      ].filter(Boolean).join(" · ")),
    );
    if (detailFit(reference.emirates) !== "none") {
      const { saved, pasted } = reference.emirates!;
      details.append(element("dt", "Emirate"),
        element("dd", `Saved case names ${names(saved)}; the pasted issue names ${pasted.length ? names(pasted) : "none"}.`));
    }
    if (detailFit(reference.subjects) !== "none") {
      const { saved, pasted } = reference.subjects!;
      details.append(element("dt", "Subject"),
        element("dd", `Saved case is about ${names(saved)}; the pasted issue is about ${pasted.length ? names(pasted) : "none of these"}.`));
    }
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

  return { element, percent, when, attribution, describeMasking, redactionSection, reasonsFor, referenceCard, nearMissRow, isSetAside, setAsideReason };
}
