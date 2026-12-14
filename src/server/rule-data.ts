// What a rule's AI check may show the local model: the customer's permit or PoD data with identity
// fields, contact details, card and plate numbers, and attachments removed, and any identifier left
// in the remaining text masked. Never stored or logged.
import type { Json } from "../permits.ts";
import { legacyCheckRecord, type DataRecord, type RuleSource } from "../rules.ts";
import { maskIdentifiers } from "./issue-text.ts";

/** Fields never sent to a model: who the person is, how to reach them, and document or card numbers. */
const withheldKey = /name(en|ar)?$|emiratesid|mobile|phone|email|podcardno|cardno|plateNumber|chassis|trafficNumber|familyMemberId|attachment|base64/i;
// Names that end in "name" but describe the service, vehicle model or entity rather than a person.
const allowedNameKey = /^(serviceName(En|Ar)?|vehicleName(En|Ar)?|entityName)$/i;
const maxStringChars = 300;
const maxRecords = 10;
/** Upper bound on the data in one prompt, in characters of JSON. */
export const maxModelDataChars = 12_000;

function minimize(value: Json, depth = 0): Json | undefined {
  if (depth > 5) return undefined;
  if (Array.isArray(value)) return value.map((item) => minimize(item, depth + 1)).filter((item): item is Json => item !== undefined);
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .filter(([key]) => allowedNameKey.test(key) || !withheldKey.test(key))
      .map(([key, inner]) => [key, minimize(inner, depth + 1)] as const)
      .filter(([, inner]) => inner !== undefined);
    return Object.fromEntries(entries) as Json;
  }
  if (typeof value === "string") return value.length > maxStringChars ? undefined : maskIdentifiers(value).masked;
  return value;
}

/** The records of the chosen sources, minimized, as labelled JSON for the prompt. */
export function ruleDataForModel(records: readonly DataRecord[], sources: readonly RuleSource[]) {
  const chosen = records
    .filter((record) => legacyCheckRecord(record) && sources.includes(record.source))
    .slice(0, maxRecords)
    .map((record) => ({
      // Labels name application IDs (references) and replace any Emirates ID with a placeholder.
      label: maskIdentifiers(record.label).masked,
      data: minimize(record.record) ?? {},
    }));
  const text = chosen.map(({ label, data }) => `${label}:\n${JSON.stringify(data)}`).join("\n\n");
  return text.length > maxModelDataChars ? text.slice(0, maxModelDataChars) : text;
}
