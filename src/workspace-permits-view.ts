import type { IssueLookup, Json, PermitApi, PermitLookupResult, Settled } from "./permits";

const detailErrors: Record<string, string> = {
  "auth-failed": "The permit service rejected the portal's credentials.",
  "not-found": "No record was found.",
  timeout: "The permit service took too long to respond.",
  unreachable: "The permit service couldn't be reached.",
  "invalid-response": "The permit service returned a response the portal couldn't read.",
};

const statusKey = /(status|stage|state)$/i;
const base64Pattern = /^[A-Za-z0-9+/=\r\n]+$/;

/** "beneficiaryEmiratesId" → "Beneficiary emirates id", "POD_TYPE" → "Pod type". */
export function humanize(key: string) {
  const spaced = key
    .replace(/[_-]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

export function formatEmiratesId(id: string) {
  return /^784\d{12}$/.test(id) ? `${id.slice(0, 3)}-${id.slice(3, 7)}-${id.slice(7, 14)}-${id.slice(14)}` : id;
}

const isEmpty = (value: Json | undefined) =>
  value === null || value === undefined || value === "" || (Array.isArray(value) && value.length === 0) ||
  (typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === 0);

const isRecord = (value: Json | undefined): value is { [key: string]: Json } =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

function caseInsensitive(record: Json | undefined, name: string): Json | undefined {
  if (!isRecord(record)) return undefined;
  const key = Object.keys(record).find((candidate) => candidate.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : record[key];
}

/** Unwraps the common { result: … } / { data: … } envelope when it is the only meaningful content. */
function unwrap(value: Json): Json {
  if (!isRecord(value)) return value;
  for (const key of ["result", "data", "response", "payload"]) {
    const inner = caseInsensitive(value, key);
    if (isRecord(inner) || Array.isArray(inner)) return inner;
  }
  return value;
}

export function mountPermitCards(panel: HTMLElement, api: PermitApi) {
  const page = panel.ownerDocument;
  const container = panel.querySelector<HTMLElement>("#permit-cards")!;
  const status = panel.querySelector<HTMLElement>("#permit-status")!;
  let current = 0;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function downloadLink(value: string, owner: { [key: string]: Json } | undefined, key: string) {
    const name = String(caseInsensitive(owner, "fileName") ?? caseInsensitive(owner, "name") ?? caseInsensitive(owner, "documentName") ?? key);
    const mime = String(caseInsensitive(owner, "mimeType") ?? caseInsensitive(owner, "contentType") ?? "application/octet-stream");
    const link = element("button", `Download ${name}`, "download");
    link.type = "button";
    link.addEventListener("click", () => {
      try {
        const bytes = Uint8Array.from(atob(value.replace(/\s/g, "")), (char) => char.charCodeAt(0));
        const url = URL.createObjectURL(new Blob([bytes], { type: mime }));
        const anchor = page.createElement("a");
        anchor.href = url;
        anchor.download = name;
        anchor.click();
        setTimeout(() => URL.revokeObjectURL(url), 10_000);
      } catch {
        link.textContent = `${name} couldn't be decoded`;
        link.disabled = true;
      }
    });
    return link;
  }

  /** Definition list of a record's fields; nested records and lists become sub-sections. */
  function fields(record: { [key: string]: Json }, depth = 0): HTMLElement {
    const wrapper = element("div", undefined, "permit-fields");
    const list = element("dl");
    let hidden = 0;
    for (const [key, value] of Object.entries(record)) {
      if (isEmpty(value)) {
        hidden++;
        continue;
      }
      if (typeof value === "string" && value.length > 200 && base64Pattern.test(value)) {
        list.append(element("dt", humanize(key)));
        const cell = element("dd");
        cell.append(downloadLink(value, record, key));
        list.append(cell);
      } else if (isRecord(value)) {
        wrapper.append(section(humanize(key), fields(value, depth + 1), depth));
      } else if (Array.isArray(value)) {
        if (value.every((item) => !isRecord(item) && !Array.isArray(item))) {
          list.append(element("dt", humanize(key)), element("dd", value.join(", ")));
        } else {
          const items = element("div", undefined, "permit-list");
          value.forEach((item, index) => {
            const card = element("div", undefined, "permit-subcard");
            card.append(element("p", `${humanize(key)} ${index + 1}`, "permit-subtitle"));
            card.append(isRecord(item) ? fields(item, depth + 1) : element("p", JSON.stringify(item)));
            items.append(card);
          });
          wrapper.append(section(`${humanize(key)} (${value.length})`, items, depth));
        }
      } else {
        list.append(element("dt", humanize(key)), element("dd", String(value)));
      }
    }
    if (list.childElementCount) wrapper.prepend(list);
    if (hidden) wrapper.append(element("p", `${hidden} empty field${hidden === 1 ? "" : "s"} hidden`, "hint"));
    return wrapper;
  }

  function section(title: string, body: HTMLElement, depth: number) {
    const details = element("details", undefined, "permit-section");
    details.open = depth === 0;
    details.append(element("summary", title), body);
    return details;
  }

  function badges(...records: Json[]) {
    const row = element("p", undefined, "record-info");
    const seen = new Set<string>();
    for (const record of records) {
      if (!isRecord(record)) continue;
      for (const [key, value] of Object.entries(record)) {
        if (!statusKey.test(key) || typeof value !== "string" || !value || seen.has(value)) continue;
        seen.add(value);
        row.append(element("span", `${humanize(key)}: ${value}`, "status"));
      }
    }
    return row;
  }

  function settledBody(settled: Settled, title: string) {
    if ("error" in settled) return element("p", `${title}: ${detailErrors[settled.error] ?? "The permit service returned an error."}`, "demo-notice");
    const data = unwrap(settled.data);
    if (isRecord(data)) return section(title, fields(data), 0);
    if (Array.isArray(data)) {
      const wrap = element("div");
      data.forEach((item, index) => wrap.append(section(`${title} ${index + 1}`, isRecord(item) ? fields(item) : element("p", JSON.stringify(item)), 0)));
      return wrap;
    }
    return element("p", `${title}: ${String(data ?? "No data")}`);
  }

  function permitCard(permit: PermitLookupResult["permits"][number], index: number, total: number) {
    const card = element("article", undefined, "demo-record permit-card");
    const header = element("p", undefined, "record-info");
    header.append(element("strong", `Permit ${total > 1 ? `${index + 1} of ${total}` : ""}`.trim(), "classification"), element("span", permit.zhoApplicationId));
    card.append(header, badges(permit.summary, "data" in permit.details ? unwrap(permit.details.data) : null));
    if (permit.beneficiaryEmiratesId) card.append(element("p", `Beneficiary ${formatEmiratesId(permit.beneficiaryEmiratesId)}`, "attribution"));
    if (isRecord(permit.summary)) card.append(section("Summary", fields(permit.summary), 0));
    card.append(settledBody(permit.details, "Request details"));
    return card;
  }

  function podCard(emiratesId: string, settled: Settled) {
    const card = element("article", undefined, "demo-record permit-card");
    const header = element("p", undefined, "record-info");
    header.append(element("strong", "PoD details", "classification"), element("span", formatEmiratesId(emiratesId)));
    card.append(header);
    if ("data" in settled) card.append(badges(unwrap(settled.data)));
    card.append(settledBody(settled, "Person of Determination"));
    return card;
  }

  function lookupGroup(lookup: IssueLookup) {
    const group = element("section", undefined, "permit-group");
    group.setAttribute("aria-label", `Permits for ${formatEmiratesId(lookup.emiratesId)}`);
    group.append(element("h3", `Emirates ID ${formatEmiratesId(lookup.emiratesId)}`, "finder-section-title"));
    if (!lookup.result) {
      group.append(element("p", lookup.error ?? "The lookup failed.", "demo-notice"));
      return group;
    }
    const { permits, pod } = lookup.result;
    group.append(element("p", permits.length
      ? `${permits.length} permit${permits.length === 1 ? "" : "s"} found.`
      : "No parking permits found for this Emirates ID.", "hint"));
    const grid = element("div", undefined, "permit-grid");
    permits.forEach((permit, index) => grid.append(permitCard(permit, index, permits.length)));
    for (const [id, settled] of Object.entries(pod)) grid.append(podCard(id, settled));
    group.append(grid);
    return group;
  }

  return {
    clear() {
      current++;
      panel.hidden = true;
      container.replaceChildren();
      status.textContent = "";
    },
    /** Looks up the Emirates IDs in `issue` and renders the cards. Later calls supersede earlier ones. */
    async show(issue: string) {
      const request = ++current;
      panel.hidden = false;
      container.replaceChildren();
      status.textContent = "Looking up permits for the Emirates ID in this issue…";
      try {
        const { found, lookups } = await api.lookupIssue(issue);
        if (request !== current) return;
        status.textContent = found > lookups.length
          ? `${found} Emirates IDs found; showing the first ${lookups.length}.` : "";
        container.replaceChildren(...lookups.map(lookupGroup));
      } catch (error) {
        if (request !== current) return;
        status.textContent = error instanceof Error ? error.message : "The permit lookup failed.";
      }
    },
  };
}
