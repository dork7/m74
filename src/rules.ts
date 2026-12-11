import type { IssueLookupResponse, Json, Settled } from "./permits";
export type RuleSource = "permit" | "pod" | "vehicle";
export interface DataRecord { source: RuleSource; label: string; record: Json; status: "found" | "not-found" | "failed"; code?: string; beneficiaryId?: string; }

const isRecord = (value: Json | undefined): value is { [key: string]: Json } =>
  Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** The payload inside { success, data } / { result } envelopes. */
export function payload(settled: Settled | undefined): Json | undefined {
  if (!settled || !("data" in settled)) return undefined;
  let node: Json = settled.data;
  // success: false is the service's "no data" answer.
  const top = node;
  if (isRecord(top) && Object.keys(top).some((key) => key.toLowerCase() === "success" && top[key] === false)) return undefined;
  for (let depth = 0; depth < 3 && isRecord(node); depth++) {
    const key = Object.keys(node).find((candidate) => /^(data|result)$/i.test(candidate));
    if (key === undefined || !(isRecord(node[key]) || Array.isArray(node[key]))) break;
    node = node[key];
  }
  return node;
}

/** Landing-page summary and request details merged into one record (details win). */
function permitRecord(summary: Json, details: Settled, zhoApplicationId: string): Json {
  const detail = payload(details);
  return { ...(isRecord(summary) ? summary : {}), ...(isRecord(detail) ? detail : {}), zhoApplicationId };
}

const beneficiary = (permit: { beneficiaryEmiratesId: string | null }) =>
  (permit.beneficiaryEmiratesId ? { beneficiaryId: permit.beneficiaryEmiratesId } : {});

/** Permit records: one per permit found, a not-found record for a completed lookup with none, a failed record per error. */
function permitRecords(response: IssueLookupResponse): DataRecord[] {
  const records: DataRecord[] = [];
  for (const lookup of response.lookups) {
    if (lookup.error !== undefined || !lookup.result) {
      records.push({ source: "permit", label: "Parking permit lookup", record: {}, status: "failed", ...(lookup.code ? { code: lookup.code } : {}) });
      continue;
    }
    if (!lookup.result.permits.length) records.push({ source: "permit", label: "Parking permit", record: {}, status: "not-found" });
    for (const permit of lookup.result.permits) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`,
        record: permitRecord(permit.summary, permit.details, permit.zhoApplicationId), status: "found", ...beneficiary(permit) });
    }
  }
  for (const application of response.applications ?? []) {
    const permit = application.result?.permit;
    const detail = permit && payload(permit.details);
    if (application.error !== undefined) {
      records.push({ source: "permit", label: `Application ${application.applicationId}`, record: {}, status: "failed",
        ...(application.code ? { code: application.code } : {}) });
    } else if (permit && "error" in permit.details) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`, record: {}, status: "failed",
        code: permit.details.error, ...beneficiary(permit) });
    } else if (permit && isRecord(detail) && Object.keys(detail).length) {
      records.push({ source: "permit", label: `Application ${permit.zhoApplicationId}`,
        record: permitRecord(null, permit.details, permit.zhoApplicationId), status: "found", ...beneficiary(permit) });
    }
  }
  return records;
}

/** One record per PoD card looked up: found, confirmed missing, or failed. */
function podRecords(response: IssueLookupResponse): DataRecord[] {
  const pods = new Map<string, Settled>();
  const results = [...response.lookups.map((lookup) => lookup.result), ...(response.applications ?? []).map((application) => application.result)];
  for (const result of results) for (const [id, settled] of Object.entries(result?.pod ?? {})) if (!pods.has(id)) pods.set(id, settled);
  return [...pods].map(([id, settled]): DataRecord => {
    const record = payload(settled);
    const label = `PoD card for ${id}`;
    if (isRecord(record) && Object.keys(record).length) return { source: "pod", label, record, status: "found", beneficiaryId: id };
    // A completed lookup with no card is evidence for rules that handle missing PoD cards.
    if ("data" in settled || settled.error === "not-found") return { source: "pod", label, record: { found: false, emiratesId: id }, status: "not-found", beneficiaryId: id };
    // Other errors don't establish that there's no card: code checks stop and say the lookup failed.
    return { source: "pod", label, record: {}, status: "failed", code: settled.error, beneficiaryId: id };
  });
}

/** Every permit and PoD record in a permit lookup, each PoD card once. */
export function lookupRecords(response: IssueLookupResponse): DataRecord[] {
  return [...permitRecords(response), ...podRecords(response)];
}

/** Stands for a permit lookup that failed as a whole, so rule checks report it rather than asking for an ID. */
export function failedLookupRecords(): DataRecord[] {
  return [
    { source: "permit", label: "Parking permit lookup", record: {}, status: "failed" },
    { source: "pod", label: "PoD card lookup", record: {}, status: "failed" },
  ];
}

