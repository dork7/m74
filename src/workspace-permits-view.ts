import { elementFactory } from "./dom";
import { animateFabFromCorner } from "./fab-animation";
import type { ApplicationLookup, IssueLookup, IssueLookupOutcome, IssueLookupResponse, Json, Permit, PermitApi, Settled, VehicleRegistration } from "./permits";

const detailErrors: Record<string, string> = {
  "auth-failed": "The permit service rejected the portal's credentials.",
  "not-found": "No record was found.",
  timeout: "The permit service took too long to respond.",
  unreachable: "The permit service couldn't be reached.",
  "invalid-response": "The permit service returned a response the portal couldn't read.",
};

const statusKey = /(status|stage|state)$/i;
// Strings this long made only of base64 characters are attachments, not text fields.
const minAttachmentChars = 200;
// Long enough for the browser to start the download before the object URL is released.
const objectUrlLifetimeMs = 10_000;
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

/** An in-progress request (isRequestOpen "true" on the landing page) rather than an issued permit. */
export function isOpenRequest(permit: { summary: Json }) {
  const flag = caseInsensitive(permit.summary, "isRequestOpen");
  return flag === true || (typeof flag === "string" && flag.toLowerCase() === "true");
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

/** A permit-service error code as the fixed message shown to the agent. */
export const lookupErrorMessage = (code: string) => detailErrors[code] ?? "The permit service returned an error.";

/** A vehicle's plate combination as written for the agent, e.g. "plate 12345 · colour 1 · source 1 · kind 1". */
export const plateCodes = (vehicle: VehicleRegistration) =>
  [`plate ${vehicle.plateNumber}`, vehicle.plateColorCode && `colour ${vehicle.plateColorCode}`, vehicle.plateSourceCode && `source ${vehicle.plateSourceCode}`,
    vehicle.plateKindCode && `kind ${vehicle.plateKindCode}`, vehicle.trafficNumber && `traffic no. ${vehicle.trafficNumber}`].filter(Boolean).join(" · ");

/**
 * Whether a response holds any data: false for a "not found" error, success: false, or an empty
 * data/result payload (including nested data.data). Other errors are "unavailable", not "no data".
 */
export function hasData(settled: Settled | undefined): boolean {
  if (!settled || "error" in settled) return false;
  let node: Json | undefined = settled.data;
  for (let depth = 0; depth < 4; depth++) {
    if (isEmpty(node)) return false;
    if (!isRecord(node)) return true;
    if (caseInsensitive(node, "success") === false) return false;
    const key: string | undefined = Object.keys(node).find((candidate) => /^(data|result)$/i.test(candidate));
    if (key === undefined) return true;
    node = node[key];
  }
  return !isEmpty(node);
}

/** The service's own English explanation, e.g. error.descEn on a success: false response. */
export function serviceMessage(response: Json | undefined) {
  const error = caseInsensitive(response, "error");
  const text = caseInsensitive(error, "descEn") ?? caseInsensitive(error, "message");
  return typeof text === "string" && text.trim() ? text.trim() : undefined;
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

  const element = elementFactory(page);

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
        setTimeout(() => URL.revokeObjectURL(url), objectUrlLifetimeMs);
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
      if (typeof value === "string" && value.length > minAttachmentChars && base64Pattern.test(value)) {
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
    if ("error" in settled) return element("p", `${title}: ${lookupErrorMessage(settled.error)}`, "demo-notice");
    const data = unwrap(settled.data);
    if (isRecord(data)) return section(title, fields(data), 0);
    if (Array.isArray(data)) {
      const wrap = element("div");
      data.forEach((item, index) => wrap.append(section(`${title} ${index + 1}`, isRecord(item) ? fields(item) : element("p", JSON.stringify(item)), 0)));
      return wrap;
    }
    return element("p", `${title}: ${String(data ?? "No data")}`);
  }


  /** Opens the side sheet for one permit: summary, request details and the beneficiary's PoD details. */
  function openSheet(permit: Permit, podById: Record<string, Settled>, lookedUpBy: string, trigger: HTMLElement) {
    const subtitle = [`Application ${permit.zhoApplicationId}`];
    if (permit.beneficiaryEmiratesId) subtitle.push(`Beneficiary ${formatEmiratesId(permit.beneficiaryEmiratesId)}`);
    subtitle.push(lookedUpBy);

    const pod = permit.beneficiaryEmiratesId ? podById[permit.beneficiaryEmiratesId] : undefined;
    const body: HTMLElement[] = [badges(
      permit.summary,
      "data" in permit.details ? unwrap(permit.details.data) : null,
      pod && "data" in pod ? unwrap(pod.data) : null,
    )];
    if (isRecord(permit.summary)) body.push(section("Summary", fields(permit.summary), 0));
    body.push(settledBody(permit.details, "Request details"));
    for (const vehicle of permit.vehicles ?? []) body.push(vehicleSection(vehicle));
    body.push(pod ? settledBody(pod, "Person of Determination details")
      : element("p", "No beneficiary Emirates ID on this permit, so PoD details weren't requested.", "hint"));
    openSheetWith(`${isOpenRequest(permit) ? "Open request" : "Permit"} ${permitNumber(permit)}`, subtitle.join(" · "), body, trigger);
  }

  function closeSheet() {
    if (typeof sheet.close === "function" && sheet.open) sheet.close();
    else sheet.removeAttribute("open");
    for (const fab of fabs.querySelectorAll("button")) fab.setAttribute("aria-expanded", "false");
    returnFocus?.focus();
    returnFocus = undefined;
  }

  /** Opens the sheet with arbitrary content (PoD card, "no data found", lookup errors). */
  function openSheetWith(title: string, subtitle: string, body: HTMLElement[], trigger: HTMLElement) {
    sheetTitle.textContent = title;
    sheetSubtitle.textContent = subtitle;
    sheetBody.replaceChildren(...body);
    returnFocus = trigger;
    for (const button of fabs.querySelectorAll("button")) button.setAttribute("aria-expanded", String(button === trigger));
    if (typeof sheet.showModal === "function") {
      if (!sheet.open) sheet.showModal();
    } else {
      sheet.setAttribute("open", "");
    }
    sheetBody.scrollTop = 0;
    sheetClose.focus();
  }

  type FabKind = "permit" | "pod" | "vehicle" | "empty" | "error";

  /**
   * A floating button with a small caption (what it is), a main label (application ID, card number, or state)
   * and an optional subtitle (whose Emirates ID it belongs to).
   */
  function makeFab(kind: FabKind, caption: string, label: string, onOpen: (button: HTMLButtonElement) => void, subtitle?: string) {
    const button = element("button", undefined, `permit-fab permit-fab-${kind}`);
    button.type = "button";
    button.setAttribute("aria-haspopup", "dialog");
    button.setAttribute("aria-expanded", "false");
    button.setAttribute("aria-controls", sheet.id);
    const description = `${caption}: ${label}${subtitle ? ` · ${subtitle}` : ""}`;
    button.setAttribute("aria-label", description);
    button.title = description;
    const icon = { permit: "🅿", pod: "♿", vehicle: "🚗", empty: "∅", error: "!" }[kind];
    const text = element("span", undefined, "permit-fab-text");
    text.append(element("span", caption, "permit-fab-caption"), element("span", label, "permit-fab-label"));
    if (subtitle) text.append(element("span", subtitle, "permit-fab-subtitle"));
    button.append(element("span", icon, "permit-fab-icon"), text);
    button.addEventListener("click", () => onOpen(button));
    return button;
  }

  function fab(permit: Permit, podById: Record<string, Settled>, lookedUpBy: string) {
    const beneficiary = permit.beneficiaryEmiratesId ? `Beneficiary ${formatEmiratesId(permit.beneficiaryEmiratesId)}` : undefined;
    return makeFab("permit", isOpenRequest(permit) ? "Open request" : "Parking permit", permit.zhoApplicationId, (button) => openSheet(permit, podById, lookedUpBy, button), beneficiary);
  }

  /** An application ID from the issue that the permit service has no request for. */
  function noApplicationFab(applicationId: string, details: Settled) {
    const unavailable = "error" in details && details.error !== "not-found";
    return makeFab(unavailable ? "error" : "empty", "Parking permit", unavailable ? "Unavailable" : "No data found", (button) => openSheetWith(
      unavailable ? "Permit details unavailable" : "No permit request found", `Application ${applicationId}`,
      unavailable ? [settledBody(details, "Request details")]
        : explanation("The permit service has no parking permit request for this application ID.", "data" in details ? details.data : undefined),
      button,
    ));
  }

  /** The PoD card button when there is no beneficiary Emirates ID to look up. */
  function noBeneficiaryPodFab(applicationId: string) {
    return makeFab("empty", "PoD card", "No data found", (button) => openSheetWith(
      "No PoD card found", `Application ${applicationId}`,
      [element("p", "No beneficiary Emirates ID came back for this application, so PoD details couldn't be requested.")],
      button,
    ));
  }

  function explanation(text: string, response: Json | undefined) {
    const nodes = [element("p", text)];
    const message = serviceMessage(response);
    if (message) nodes.push(element("p", `Permit service: ${message}`, "hint"));
    return nodes;
  }

  function noPermitsFab(emiratesId: string, landing: Json) {
    return makeFab("empty", "Parking permits", "No data found", (button) => openSheetWith(
      "No parking permits found",
      `Emirates ID ${formatEmiratesId(emiratesId)}`,
      explanation("The permit service has no parking permits for this Emirates ID.", landing),
      button,
    ));
  }

  function errorFab(subtitle: string, message: string) {
    return makeFab("error", "Parking permits", "Unavailable", (button) => openSheetWith(
      "Permit lookup unavailable",
      subtitle,
      [element("p", message, "demo-notice")],
      button,
    ));
  }

  function podFab(emiratesId: string, settled: Settled) {
    const subtitle = `Emirates ID ${formatEmiratesId(emiratesId)}`;
    if (hasData(settled) && "data" in settled) {
      const data = unwrap(settled.data);
      const cardNumber = firstMatch([data], /^podCard(No|Number)$/i);
      return makeFab("pod", "PoD card", cardNumber ?? "Details", (button) => openSheetWith(
        `PoD card${cardNumber ? ` ${cardNumber}` : ""}`, subtitle,
        [badges(data), settledBody(settled, "Person of Determination details")], button,
      ), subtitle);
    }
    const unavailable = "error" in settled && settled.error !== "not-found";
    return makeFab(unavailable ? "error" : "empty", "PoD card", unavailable ? "Unavailable" : "No data found", (button) => openSheetWith(
      unavailable ? "PoD details unavailable" : "No PoD card found", subtitle,
      unavailable ? [settledBody(settled, "Person of Determination details")]
        : explanation("The permit service has no People of Determination card for this Emirates ID.", "data" in settled ? settled.data : undefined),
      button,
    ), subtitle);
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

  const vehicleTitle = (vehicle: VehicleRegistration) => `Vehicle registration (AD Police) · plate ${vehicle.plateNumber}`;

  /** One vehicle's AD Police registration as a sheet section: details, "no record", or why it wasn't fetched. */
  function vehicleSection(vehicle: VehicleRegistration): HTMLElement {
    const { registration } = vehicle;
    if (!registration) return element("p", `${vehicleTitle(vehicle)}: the plate details are incomplete, so AD Police wasn't asked.`, "hint");
    if ("error" in registration) return settledBody(registration, vehicleTitle(vehicle));
    if (!hasData(registration)) {
      const wrap = element("div");
      wrap.append(element("h3", vehicleTitle(vehicle), "finder-section-title"),
        ...explanation("AD Police has no vehicle registered with this plate combination.", registration.data));
      return wrap;
    }
    return settledBody(registration, vehicleTitle(vehicle));
  }

  /** A button for a vehicle whose plate combination was written in the issue. */
  function vehicleFab(vehicle: VehicleRegistration) {
    const { registration } = vehicle;
    const found = registration !== null && hasData(registration);
    const unavailable = registration !== null && "error" in registration && registration.error !== "not-found";
    const kind: FabKind = found ? "vehicle" : unavailable ? "error" : "empty";
    const label = found ? `Plate ${vehicle.plateNumber}` : unavailable ? "Unavailable" : "No data found";
    return makeFab(kind, "Vehicle", label, (button) => openSheetWith(
      found ? `Vehicle · plate ${vehicle.plateNumber}` : unavailable ? "Vehicle details unavailable" : "No vehicle found",
      plateCodes(vehicle),
      found && registration && "data" in registration ? [badges(unwrap(registration.data)), vehicleSection(vehicle)] : [vehicleSection(vehicle)],
      button,
    ), found ? undefined : `Plate ${vehicle.plateNumber}`);
  }

  function showVehicleLookups(vehicles: VehicleRegistration[], messages: string[]) {
    for (const vehicle of vehicles) fabs.append(vehicleFab(vehicle));
    const found = vehicles.filter((vehicle) => vehicle.registration && hasData(vehicle.registration)).length;
    if (vehicles.length) messages.push(`${found} of ${vehicles.length} vehicle${vehicles.length === 1 ? "" : "s"} found at AD Police.`);
  }

  /** PoD buttons for each Emirates ID not shown yet (a beneficiary can appear in more than one lookup). */
  function appendPods(podById: Record<string, Settled>, shownPods: Set<string>) {
    for (const [podId, settled] of Object.entries(podById)) {
      if (shownPods.has(podId)) continue;
      shownPods.add(podId);
      fabs.append(podFab(podId, settled));
    }
  }

  function showEmiratesIdLookups(lookups: IssueLookup[], shownPods: Set<string>, messages: string[]) {
    let count = 0;
    for (const lookup of lookups) {
      const id = formatEmiratesId(lookup.emiratesId);
      if (!lookup.result) {
        messages.push(`${id}: ${lookup.error ?? "The lookup failed."}`);
        fabs.append(errorFab(`Emirates ID ${id}`, lookup.error ?? "The lookup failed."));
        continue;
      }
      const { permits, pod, landing } = lookup.result;
      permits.forEach((permit) => fabs.append(fab(permit, pod, `Looked up for ${id}`)));
      if (!permits.length) {
        messages.push(`${id}: no parking permits found.`);
        fabs.append(noPermitsFab(lookup.emiratesId, landing));
      }
      appendPods(pod, shownPods);
      count += permits.length;
    }
    return count;
  }

  function showApplicationLookups(applications: ApplicationLookup[], shownPods: Set<string>, messages: string[]) {
    let count = 0;
    for (const application of applications) {
      const { applicationId, result } = application;
      if (!result) {
        messages.push(`${applicationId}: ${application.error ?? "The lookup failed."}`);
        fabs.append(errorFab(`Application ${applicationId}`, application.error ?? "The lookup failed."));
        continue;
      }
      if (!hasData(result.permit.details)) {
        messages.push(`${applicationId}: no permit request found.`);
        fabs.append(noApplicationFab(applicationId, result.permit.details));
      } else {
        fabs.append(fab(result.permit, result.pod, `Looked up by application ID`));
        count++;
      }
      if (Object.keys(result.pod).length) appendPods(result.pod, shownPods);
      else fabs.append(noBeneficiaryPodFab(applicationId));
    }
    return count;
  }

  /** A placeholder in the FAB stack while the lookup runs; a status, not a button, since there is nothing to open yet. */
  function loadingFab() {
    const placeholder = element("div", undefined, "permit-fab permit-fab-loading");
    placeholder.setAttribute("role", "status");
    const text = element("span", undefined, "permit-fab-text");
    text.append(element("span", "Permit details", "permit-fab-caption"), element("span", "Loading…", "permit-fab-label"));
    placeholder.append(element("span", undefined, "permit-fab-spinner"), text);
    placeholder.setAttribute("aria-label", "Loading permit details");
    return placeholder;
  }

  /** Each newly shown FAB expands from the viewport's bottom-right corner into its heading position. */
  function animateFabs() {
    [...fabs.children].forEach((fab, index) => animateFabFromCorner(fab as HTMLElement, index));
  }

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
    /**
     * Looks up the Emirates IDs and application IDs in `issue` and shows their FABs. Later calls supersede
     * earlier ones. With `announce`, the section shows progress at once; otherwise it stays hidden unless something is found.
     */
    async show(issue: string, announce = true): Promise<IssueLookupOutcome | null> {
      reset();
      const request = current;
      panel.hidden = !announce;
      status.textContent = "Looking up permits for the IDs in this issue…";
      // Shown only when the issue visibly has an ID; otherwise it would flash on every search while the AI checks.
      if (announce) {
        fabs.append(loadingFab());
        fabs.hidden = false;
        animateFabs();
      }
      try {
        const response = await api.lookupIssue(issue);
        if (request !== current) return null;
        fabs.replaceChildren();
        fabs.hidden = true;
        if (!response.lookups.length && !response.applications?.length && !response.vehicles?.length) {
          panel.hidden = true;
          status.textContent = "";
          return response;
        }
        panel.hidden = false;
        const shownPods = new Set<string>();
        const messages: string[] = [];
        showVehicleLookups(response.vehicles ?? [], messages);
        const count = showEmiratesIdLookups(response.lookups, shownPods, messages)
          + showApplicationLookups(response.applications ?? [], shownPods, messages);
        if (count) messages.unshift(`${count} permit${count === 1 ? "" : "s"} found.`);
        if (response.found > response.lookups.length) {
          messages.push(`${response.found} Emirates IDs found; showing the first ${response.lookups.length}.`);
        }
        const byAi = (response.applications ?? []).filter((application) => application.source === "ai").map((application) => application.applicationId);
        if (byAi.length) messages.push(`Application ID${byAi.length === 1 ? "" : "s"} found by AI: ${byAi.join(", ")}.`);
        messages.push("Open the details with the buttons beside the Agent workspace heading.");
        status.textContent = messages.join(" ");
        fabs.hidden = !fabs.childElementCount;
        if (!fabs.hidden) animateFabs();
        return response;
      } catch (error) {
        if (request !== current) return null;
        fabs.replaceChildren();
        fabs.hidden = true;
        status.textContent = error instanceof Error ? error.message : "The permit lookup failed.";
        const code = error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : "upstream-error";
        return { lookupError: code };
      }
    },
  };
}
