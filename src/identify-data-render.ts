// Renders the Identify data check (ADR 0007): what was looked up, whether the customer's records support the
// resolution, and each cited value, marked confirmed only when it is really in the record.

export interface DataCheckFinding { label: string; field: string; value: string; meaning: string; confirmed: boolean }
export interface DataCheckLookup { label: string; source: "permit" | "pod" | "vehicle"; status: "found" | "not-found" | "failed"; code?: string }
export interface DataCheckResult {
  id: string;
  verdict: "supports" | "contradicts" | "cannot-check" | "no-data";
  claim: string;
  summary: string;
  findings: DataCheckFinding[];
  lookups: DataCheckLookup[];
  overruled: boolean;
  model: string | null;
}

const verdictText: Record<DataCheckResult["verdict"], string> = {
  supports: "Customer data supports this resolution",
  contradicts: "Customer data contradicts this resolution",
  "cannot-check": "Couldn't confirm with customer data",
  "no-data": "No customer data to check",
};
const statusText = { found: "found", "not-found": "not found", failed: "lookup failed" } as const;
const noDataHint = "Add an Emirates ID, permit application ID or plate to the issue, then check again.";

function paragraph(page: Document, text: string, className = "") {
  const element = page.createElement("p");
  element.textContent = text;
  if (className) element.className = className;
  return element;
}

function lookupsLine(page: Document, lookups: readonly DataCheckLookup[]) {
  const text = lookups.map((lookup) => `${lookup.label}: ${statusText[lookup.status]}`).join(" · ");
  return paragraph(page, `Looked up: ${text}`, "hint");
}

function findingsList(page: Document, findings: readonly DataCheckFinding[]) {
  const list = page.createElement("ul");
  list.className = "data-check-findings";
  for (const finding of findings) {
    const item = page.createElement("li");
    item.dataset.confirmed = String(finding.confirmed);
    const evidence = page.createElement("code");
    evidence.textContent = `${finding.field} = ${finding.value}`;
    const mark = page.createElement("span");
    mark.className = "data-check-mark";
    mark.textContent = finding.confirmed ? "Confirmed in data" : "Unconfirmed: not in a matching record";
    item.append(`${finding.label}: `, evidence, ` — ${finding.meaning} `, mark);
    list.append(item);
  }
  return list;
}

/** Fills a card's data-check area with the result. */
export function renderDataCheck(area: HTMLElement, result: DataCheckResult) {
  const page = area.ownerDocument;
  area.dataset.verdict = result.verdict;
  const parts: HTMLElement[] = [paragraph(page, verdictText[result.verdict], "data-check-verdict")];
  if (result.verdict === "no-data") parts.push(paragraph(page, noDataHint, "hint"));
  if (result.claim) parts.push(paragraph(page, `Resolution's claim: ${result.claim}`));
  if (result.summary) parts.push(paragraph(page, result.summary));
  if (result.overruled) parts.push(paragraph(page, "The AI's verdict was set aside because none of its evidence was confirmed in a record of the kind the resolution is about.", "hint"));
  if (result.findings.length) parts.push(findingsList(page, result.findings));
  if (result.lookups.length) parts.push(lookupsLine(page, result.lookups));
  if (result.model) parts.push(paragraph(page, `Checked by the local AI (${result.model}). Nothing is stored.`, "hint"));
  area.replaceChildren(...parts);
}

/** Shows that the data check is running, or why it couldn't run. */
export function renderDataCheckStatus(area: HTMLElement, text: string, verdict = "") {
  area.dataset.verdict = verdict;
  area.replaceChildren(paragraph(area.ownerDocument, text, "hint"));
}
