// Finds one AD Police plate combination in ticket text: first from an adPolice plate-combination
// path or URL, otherwise from plain wording when every part is stated once. Values are validated with
// the tamm-client patterns (plateQuery); nothing here is logged or stored.
import { plateQuery } from './tamm-client.mjs';

export const plateParts = ['plateNumber', 'plateSourceCode', 'plateColorCode', 'plateKindCode'];
export const plateLabels = { plateNumber: 'plate number', plateSourceCode: 'plate source code', plateColorCode: 'plate color code', plateKindCode: 'plate kind code' };

const maxTicketLength = 10000;
const plateCombinationPath = /adpolice\/vehicle\/platecombination\?([^\s"'<>]+)/gi;
// "plateNumber": "50001" or plateSourceCode: 1, as JSON or key: value text.
const plateFieldPattern = /["']?\b([A-Za-z_]{8,20})["']?\s*[:=]\s*["']?(\d{1,12})(?!\d)/g;
const trailingPunctuation = /[.,;:)\]]+$/;
const queryKeys = { platenumber: 'plateNumber', platesourcecode: 'plateSourceCode', platesource: 'plateSourceCode', platecolorcode: 'plateColorCode', platecolourcode: 'plateColorCode', platecolor: 'plateColorCode', platekindcode: 'plateKindCode', platekind: 'plateKindCode' };
// Each label must be followed directly by its value ("plate number 50001", "source code: 1").
const separator = String.raw`\s*(?:is|=|:|#|-)?\s*`;
const wordingPatterns = {
  plateNumber: new RegExp(String.raw`\bplate\s*(?:number|no\.?|#)?${separator}(\d+)(?!\d)`, 'gi'),
  plateSourceCode: new RegExp(String.raw`\b(?:plate\s*)?(?:source|emirate)\s*(?:code)?${separator}(\d+)(?!\d)`, 'gi'),
  plateColorCode: new RegExp(String.raw`\b(?:plate\s*)?colou?r\s*(?:code)?${separator}(\d+)(?!\d)`, 'gi'),
  plateKindCode: new RegExp(String.raw`\b(?:plate\s*)?(?:kind|category)\s*(?:code)?${separator}(\d+)(?!\d)`, 'gi'),
};

// plateQuery validates the whole set; check each part alone by filling the others with valid stand-ins.
const validFiller = { plateNumber: '1', plateSourceCode: '1', plateColorCode: '1', plateKindCode: '1' };
const validPart = (part, value) => Boolean(value) && Boolean(plateQuery({ ...validFiller, [part]: value }));

/** Plate parts that are absent or fail the tamm-client patterns. */
export function missingPlateParts(values) {
  return plateParts.filter((part) => !validPart(part, values?.[part]));
}

const noPlate = (form, values, problem) => ({ query: null, form, values, problem, missing: missingPlateParts(values) });

/** The plate parts named in one plate-combination query string, or null for conflicting values. */
function partsFromQuery(queryString) {
  const values = {};
  for (const [key, value] of new URLSearchParams(queryString.replace(trailingPunctuation, ''))) {
    const part = queryKeys[key.toLowerCase()];
    if (!part) continue;
    const trimmed = value.trim();
    if (values[part] !== undefined && values[part] !== trimmed) return null;
    values[part] = trimmed;
  }
  return values;
}

function fromPath(text) {
  const combinations = [...text.matchAll(plateCombinationPath)].map((match) => partsFromQuery(match[1]));
  if (combinations.includes(null)) return noPlate('path', {}, 'ambiguous');
  const distinct = new Map(combinations.map((values) => [plateParts.map((part) => values[part] ?? '').join('|'), values]));
  if (distinct.size === 0) return null;
  if (distinct.size > 1) return noPlate('path', {}, 'ambiguous');
  const [values] = distinct.values();
  return finish('path', values);
}

function fromFields(text) {
  const values = {};
  for (const [, key, value] of text.matchAll(plateFieldPattern)) {
    const part = queryKeys[key.toLowerCase().replace(/_/g, '')];
    if (!part) continue;
    if (values[part] !== undefined && values[part] !== value) return noPlate('fields', {}, 'ambiguous');
    values[part] = value;
  }
  return values.plateNumber ? finish('fields', values) : null;
}

function fromWording(text) {
  const values = {};
  for (const part of plateParts) {
    const found = new Set([...text.matchAll(wordingPatterns[part])].map((match) => match[1]));
    if (found.size > 1) return noPlate('wording', {}, 'ambiguous');
    if (found.size === 1) values[part] = [...found][0];
  }
  if (!Object.keys(values).length) return null;
  return finish('wording', values);
}

function finish(form, values) {
  const query = plateQuery(values);
  if (query) return { query, form, values: query, problem: '', missing: [] };
  return noPlate(form, keepValid(values), 'incomplete');
}

function keepValid(values) {
  return Object.fromEntries(Object.entries(values).filter(([part, value]) => validPart(part, value)));
}

/**
 * { query, form, values, problem, missing }: query is the complete, validated plate (or null);
 * form is 'path', 'fields' (JSON or key: value), 'wording' or ''; values holds the valid parts found, so a partial plate can be shown;
 * problem is '', 'incomplete' or 'ambiguous'.
 */
export function findPlate(text) {
  const issue = String(text ?? '').slice(0, maxTicketLength);
  return fromPath(issue) ?? fromFields(issue) ?? fromWording(issue) ?? noPlate('', {}, '');
}
