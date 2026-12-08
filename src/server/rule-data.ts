// Rule AI receives the chosen permit or PoD records with attachment fields removed.
// The data is not stored or logged.
import type { Json } from "../permits.ts";
import type { DataRecord, RuleSource } from "../rules.ts";

const attachmentKey = /attachment|base64/i;
/** Upper bound on the data in one prompt, in characters of JSON. */
export const maxModelDataChars = 12_000;

function prepare(value: Json): Json {
  if (Array.isArray(value)) return value.map((item) => prepare(item));
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value)
      .filter(([field]) => !attachmentKey.test(field))
      .map(([field, inner]) => [field, prepare(inner)])) as Json;
  }
  return value;
}

/** The complete chosen records, apart from attachments, as labelled JSON. */
export function ruleDataForModel(records: readonly DataRecord[], sources: readonly RuleSource[]) {
  const chosen = records
    .filter((record) => sources.includes(record.source))
    .map((record) => ({
      label: record.label,
      data: prepare(record.record),
    }));
  const text = chosen.map(({ label, data }) => `${label}:\n${JSON.stringify(data)}`).join("\n\n");
  if (text.length > maxModelDataChars) throw new Error("data-too-large");
  return text;
}
