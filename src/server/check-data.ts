// Customer data for the Identify data check (ADR 0007). Permit, PoD card and AD Police vehicle records are
// minimized here before the local model sees them: attachments are dropped, personal fields are reduced to
// whether a value is present, identifiers left in other values are masked, and dates are marked against
// today's UAE date. The data is never stored or logged.
import type { IssueLookupResponse, Json } from "../permits.ts";
import { lookupRecords, payload, type DataRecord } from "../rules.ts";
import { maskIdentifiers } from "./issue-text.ts";

/** Upper bound on the data in one prompt, in characters of JSON. */
export const maxCheckDataChars = 12_000;
const attachmentKey = /attachment|base64|photo|image|document(?:s|file)?$/i;
/** Fields that identify or contact a person: the model learns only whether a value is there. */
const personalKey = /name|address|mobile|phone|email|contact|emirates ?id|\beid\b|passport|unified|card ?no|card ?number|chassis|traffic ?(?:file|no|number)|beneficiaryId/i;
const present = "[PROVIDED]";
const missing = "[EMPTY]";
const datePattern = /^(\d{4})[-/](\d{1,2})[-/](\d{1,2})|^(\d{1,2})[-/](\d{1,2})[-/](\d{4})/;
const uaeTimeZone = "Asia/Dubai";

/** Today's date in the UAE as YYYY-MM-DD. */
export function uaeToday(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: uaeTimeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** A date written in a record, as YYYY-MM-DD, or null. Day-first is assumed for dd/mm/yyyy, as UAE services write it. */
export function readDate(value: string): string | null {
  const match = datePattern.exec(value.trim());
  if (!match) return null;
  const [year, month, day] = match[1] ? [match[1], match[2], match[3]] : [match[6], match[5], match[4]];
  const iso = `${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

/** A date value with its place relative to today, so the model never has to compare dates itself. */
function markDate(value: string, today: string) {
  const date = readDate(value);
  if (!date) return value;
  const relation = date < today ? "before today" : date === today ? "today" : "after today";
  return `${value} (${relation})`;
}

function minimize(value: Json, today: string, key = ""): Json {
  if (personalKey.test(key) && (value === null || typeof value !== "object")) {
    return value === null || value === "" ? missing : present;
  }
  if (Array.isArray(value)) return value.map((item) => minimize(item, today));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([field]) => !attachmentKey.test(field))
      .map(([field, inner]) => [field, minimize(inner, today, field)])) as Json;
  }
  return typeof value === "string" ? markDate(maskIdentifiers(value).masked, today) : value;
}

export interface CheckRecord { ref: string; label: string; source: DataRecord["source"]; status: DataRecord["status"]; code?: string; data: Json }

/** AD Police registrations for the plates written in the issue. */
function vehicleRecords(response: IssueLookupResponse): DataRecord[] {
  return (response.vehicles ?? []).map((vehicle): DataRecord => {
    const label = `Vehicle ${vehicle.plateNumber}`;
    if (!vehicle.registration) return { source: "vehicle", label, record: {}, status: "failed", code: "incomplete-plate" };
    if ("error" in vehicle.registration) {
      return vehicle.registration.error === "not-found"
        ? { source: "vehicle", label, record: { found: false }, status: "not-found" }
        : { source: "vehicle", label, record: {}, status: "failed", code: vehicle.registration.error };
    }
    const record = payload(vehicle.registration);
    return record && typeof record === "object" && Object.keys(record).length
      ? { source: "vehicle", label, record, status: "found" }
      : { source: "vehicle", label, record: { found: false }, status: "not-found" };
  });
}

/** Every permit, PoD card and vehicle record from one issue lookup, minimized, with a short reference for the model. */
export function checkRecords(response: IssueLookupResponse, today: string): CheckRecord[] {
  return [...lookupRecords(response), ...vehicleRecords(response)].map((record, index) => ({
    ref: `R${index + 1}`, label: record.label, source: record.source, status: record.status,
    ...(record.code ? { code: record.code } : {}), data: minimize(record.record, today),
  }));
}

/** The records as the model reads them: references and kinds instead of labels, which name the customer. */
export function checkDataText(records: readonly CheckRecord[]) {
  const kinds = { permit: "Parking permit", pod: "PoD card", vehicle: "Vehicle (AD Police)" };
  const text = records.map((record) => [
    `${record.ref} · ${kinds[record.source]} · lookup ${record.status}${record.code ? ` (${record.code})` : ""}`,
    JSON.stringify(record.data),
  ].join("\n")).join("\n\n");
  if (text.length > maxCheckDataChars) throw new Error("data-too-large");
  return text;
}

/** The values found under a field name anywhere in a record, matched case-insensitively. */
function valuesAt(data: Json, field: string): Json[] {
  const wanted = field.split(".").pop()!.toLowerCase();
  const found: Json[] = [];
  const walk = (node: Json) => {
    if (Array.isArray(node)) node.forEach(walk);
    else if (node && typeof node === "object") {
      for (const [key, inner] of Object.entries(node)) {
        if (key.toLowerCase() === wanted) found.push(inner);
        walk(inner);
      }
    }
  };
  walk(data);
  return found;
}

/** Compares values without the "(before today)" mark, case and spacing. */
const comparable = (value: Json) => String(value).replace(/\s*\((?:before today|today|after today)\)\s*$/, "").replace(/\s+/g, " ").trim().toLowerCase();

/**
 * True when the cited field holds the cited value in the cited record, as the model was shown it, and that
 * record is of the kind the claim is about: a vehicle record is no evidence about a permit.
 */
export function findingConfirmed(records: readonly CheckRecord[], finding: { record: string; field: string; value: string }, claimAbout?: CheckRecord["source"]) {
  const record = records.find((item) => item.ref === finding.record);
  if (!record || !finding.field.trim() || (claimAbout && record.source !== claimAbout)) return false;
  return valuesAt(record.data, finding.field).some((value) => (value === null || typeof value !== "object") && comparable(value) === comparable(finding.value));
}
