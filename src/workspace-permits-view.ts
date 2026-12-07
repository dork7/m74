import type { Json, PermitApi, PermitLookupResult, Settled } from "./permits";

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

/**
 * Permit number shown on the FAB and sheet title. The ZHO service sends it as referenceNumber on the
 * landing page and itcReferenceNumber in the request details; a permitNumber-like field wins if present.
 * Falls back to the application ID.
 */
export function permitNumber(permit: { zhoApplicationId: string; summary: Json; details: Settled }) {
  const candidates = [permit.summary, "data" in permit.details ? unwrap(permit.details.data) : null];
  for (const pattern of [/^permit_?(number|no|num)$/i, /^referenceNumber$/i, /^itcReferenceNumber$/i]) {
    const found = firstMatch(candidates, pattern);
    if (found) return found;
  }
  return permit.zhoApplicationId;
}

function firstMatch(candidates: Json[], pattern: RegExp) {
  for (const record of candidates) {
    const visit = (value: Json | undefined, depth: number): string | undefined => {
      if (!isRecord(value) || depth > 3) return undefined;
      for (const [key, inner] of Object.entries(value)) {
        if (pattern.test(key) && (typeof inner === "string" || typeof inner === "number") && String(inner).trim()) return String(inner).trim();
      }
      for (const inner of Object.values(value)) {
        const found = visit(inner, depth + 1);
        if (found) return found;
      }
      return undefined;
    };
    const found = visit(record, 0);
    if (found) return found;
  }
  return undefined;
}

/** File type from the file name, or from the first bytes of the base64 content. */
export function attachmentMime(name: string, base64: string) {
  const extension = name.toLowerCase().split(".").pop() ?? "";
  const byExtension: Record<string, string> = {
    pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif",
    doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  };
  if (byExtension[extension]) return byExtension[extension];
  const head = base64.slice(0, 8);
  if (head.startsWith("JVBER")) return "application/pdf";
  if (head.startsWith("/9j/")) return "image/jpeg";
  if (head.startsWith("iVBOR")) return "image/png";
  return "application/octet-stream";
}

/** Display name of an attachment: a sibling "…Name" field for "…Base64", the object's name field, or the label. */
export function attachmentName(owner: { [key: string]: Json } | undefined, key: string) {
  const prefix = key.replace(/base64$/i, "");
  const sibling = prefix ? caseInsensitive(owner, `${prefix}Name`) : undefined;
  const named = sibling ?? caseInsensitive(owner, "fileName") ?? caseInsensitive(owner, "name") ?? caseInsensitive(owner, "documentName");
  return typeof named === "string" && named.trim() ? named.trim() : humanize(prefix || key);
}

/**
 * Permit lookups for a pasted issue: a status line in the page, one floating button per permit
 * (labelled with its permit number), and a side sheet with that permit's details.
 */
export function mountPermitCards(panel: HTMLElement, api: PermitApi) {
  const page = panel.ownerDocument;
  const status = panel.querySelector<HTMLElement>("#permit-status")!;
  const fabs = page.querySelector<HTMLElement>("#permit-fabs")!;
  const sheet = page.querySelector<HTMLDialogElement>("#permit-sheet")!;
  const sheetTitle = sheet.querySelector<HTMLElement>("#permit-sheet-title")!;
  const sheetSubtitle = sheet.querySelector<HTMLElement>("#permit-sheet-subtitle")!;
  const sheetBody = sheet.querySelector<HTMLElement>("#permit-sheet-body")!;
  const sheetClose = sheet.querySelector<HTMLButtonElement>("#permit-sheet-close")!;
  let current = 0;
  let returnFocus: HTMLElement | undefined;

  function element<K extends keyof HTMLElementTagNameMap>(tag: K, text?: string, className?: string) {
    const node = page.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function downloadLink(value: string, owner: { [key: string]: Json } | undefined, key: string) {
    const name = attachmentName(owner, key);
    const mime = String(caseInsensitive(owner, "mimeType") ?? caseInsensitive(owner, "contentType") ?? attachmentMime(name, value));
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
      } else if (/name$/i.test(key) && typeof caseInsensitive(record, key.replace(/name$/i, "Base64")) === "string") {
        continue; // shown on the attachment's download button
      } else {
        const text = value === "true" || value === true ? "Yes" : value === "false" || value === false ? "No" : String(value);
        list.append(element("dt", humanize(key)), element("dd", text));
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

  type Permit = PermitLookupResult["permits"][number];

  /** Opens the side sheet for one permit: summary, request details and the beneficiary's PoD details. */
  function openSheet(permit: Permit, lookup: PermitLookupResult, trigger: HTMLElement) {
    sheetTitle.textContent = `Permit ${permitNumber(permit)}`;
    const subtitle = [`Application ${permit.zhoApplicationId}`];
    if (permit.beneficiaryEmiratesId) subtitle.push(`Beneficiary ${formatEmiratesId(permit.beneficiaryEmiratesId)}`);
    subtitle.push(`Looked up for ${formatEmiratesId(lookup.emiratesId)}`);
    sheetSubtitle.textContent = subtitle.join(" · ");

    const pod = permit.beneficiaryEmiratesId ? lookup.pod[permit.beneficiaryEmiratesId] : undefined;
    const body: HTMLElement[] = [badges(
      permit.summary,
      "data" in permit.details ? unwrap(permit.details.data) : null,
      pod && "data" in pod ? unwrap(pod.data) : null,
    )];
    if (isRecord(permit.summary)) body.push(section("Summary", fields(permit.summary), 0));
    body.push(settledBody(permit.details, "Request details"));
    body.push(pod ? settledBody(pod, "Person of Determination details")
      : element("p", "No beneficiary Emirates ID on this permit, so PoD details weren't requested.", "hint"));
    sheetBody.replaceChildren(...body);

    returnFocus = trigger;
    for (const fab of fabs.querySelectorAll("button")) fab.setAttribute("aria-expanded", String(fab === trigger));
    if (typeof sheet.showModal === "function") {
      if (!sheet.open) sheet.showModal();
    } else {
      sheet.setAttribute("open", "");
    }
    sheetBody.scrollTop = 0;
    sheetClose.focus();
  }

  function closeSheet() {
    if (typeof sheet.close === "function" && sheet.open) sheet.close();
    else sheet.removeAttribute("open");
    for (const fab of fabs.querySelectorAll("button")) fab.setAttribute("aria-expanded", "false");
    returnFocus?.focus();
    returnFocus = undefined;
  }

  function fab(permit: Permit, lookup: PermitLookupResult) {
    const button = element("button", undefined, "permit-fab");
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", sheet.id);
    const number = permitNumber(permit);
    button.setAttribute("aria-label", `Open permit ${number}`);
    button.title = `Permit ${number}`;
    button.append(element("span", "🅿", "permit-fab-icon"), element("span", number, "permit-fab-label"));
    button.addEventListener("click", () => openSheet(permit, lookup, button));
    return button;
  }

  sheetClose.addEventListener("click", closeSheet);
  // Native dialogs fire "cancel" on Esc; the fallback needs its own key handler.
  sheet.addEventListener("cancel", (event) => {
    event.preventDefault();
    closeSheet();
  });
  sheet.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.preventDefault();
      closeSheet();
    }
  });
  // A click on the dialog itself (its backdrop), not its content, closes it.
  sheet.addEventListener("click", (event) => {
    if (event.target === sheet) closeSheet();
  });

  function reset() {
    current++;
    if (sheet.open || sheet.hasAttribute("open")) closeSheet();
    fabs.replaceChildren();
    fabs.hidden = true;
  }

  return {
    clear() {
      reset();
      panel.hidden = true;
      status.textContent = "";
    },
    /** Looks up the Emirates IDs in `issue` and shows one FAB per permit. Later calls supersede earlier ones. */
    async show(issue: string) {
      reset();
      const request = current;
      panel.hidden = false;
      status.textContent = "Looking up permits for the Emirates ID in this issue…";
      try {
        const { found, lookups } = await api.lookupIssue(issue);
        if (request !== current) return;
        const messages: string[] = [];
        let count = 0;
        for (const lookup of lookups) {
          const id = formatEmiratesId(lookup.emiratesId);
          if (!lookup.result) {
            messages.push(`${id}: ${lookup.error ?? "The lookup failed."}`);
            continue;
          }
          const { permits } = lookup.result;
          if (!permits.length) messages.push(`${id}: no parking permits found.`);
          for (const permit of permits) fabs.append(fab(permit, lookup.result));
          count += permits.length;
        }
        if (count) messages.unshift(`${count} permit${count === 1 ? "" : "s"} found. Open ${count === 1 ? "it" : "one"} with the permit button${count === 1 ? "" : "s"} at the bottom right.`);
        if (found > lookups.length) messages.push(`${found} Emirates IDs found; showing the first ${lookups.length}.`);
        status.textContent = messages.join(" ");
        fabs.hidden = count === 0;
      } catch (error) {
        if (request !== current) return;
        status.textContent = error instanceof Error ? error.message : "The permit lookup failed.";
      }
    },
  };
}
