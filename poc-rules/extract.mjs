// Reads the identifiers a ticket states. Fixed patterns (plate URL path, JSON or key: value, wording,
// Emirates ID, application ID) run first; the local model then reads the ticket into a strict schema.
// A model value is kept only when it is written in the ticket (or is a stated word with a confirmed
// code in plate-codes.json) and passes the tamm-client patterns. The model never calls a lookup.
import { readFileSync } from 'node:fs';
import { applicationIdPattern, normalizeEmiratesId, plateCodePattern, vehicleNumberPattern } from './tamm-client.mjs';
import { findPlate, plateParts } from './plate.mjs';

export const plateCodes = JSON.parse(readFileSync(new URL('./plate-codes.json', import.meta.url)));
export const identifierKeys = ['emiratesId', 'applicationId', 'podCardNumber', ...plateParts];
export const identifierLabels = { emiratesId: 'Emirates ID', applicationId: 'Application ID', podCardNumber: 'PoD card number', plateNumber: 'Plate number', plateSourceCode: 'Plate source code', plateColorCode: 'Plate color code', plateKindCode: 'Plate kind code' };

// The model reports plate source, colour and kind as written (a code or a word); code maps them to *Code keys.
const modelKeys = { emiratesId: 'emiratesId', applicationId: 'applicationId', podCardNumber: 'podCardNumber', plateNumber: 'plateNumber', plateSource: 'plateSourceCode', plateColor: 'plateColorCode', plateKind: 'plateKindCode' };
const maxValueLength = 40;
const podCardPattern = /^[A-Z0-9][A-Z0-9-]{3,19}$/i;
const emiratesIdInText = /\b784[\s-]?\d{4}[\s-]?\d{7}[\s-]?\d\b/g;
const applicationIdInText = /\b[A-Z]{2,8}-\d{6,12}\b/gi;
// A code written as digits must follow its own label closely ("plateSourceCode=1", "colour code 2").
const codeLabels = { plateSourceCode: 'source|emirate|origin', plateColorCode: 'colou?r', plateKindCode: 'kind|category|class' };
const codeLabelWindow = 30;
// "Abu Dhabi Police" names the authority, not the plate's emirate.
const authorityNames = /\babu\s+dhabi\s+police\b|\bad\s*police\b/gi;
const fromLabels = { path: 'AD Police URL path in the ticket', fields: 'plate fields in the ticket', wording: 'ticket wording', pattern: 'ID pattern in the ticket', model: 'local AI, found in the ticket' };

export const extractionSchema = {
  type: 'object',
  properties: {
    ...Object.fromEntries(Object.keys(modelKeys).map((key) => [key, { type: 'string' }])),
    about: { type: 'array', items: { type: 'string', enum: Object.keys(modelKeys) } },
  },
  required: [...Object.keys(modelKeys), 'about'],
  additionalProperties: false,
};

export function extractionPrompt(ticket) {
  return 'Read this customer-service ticket and return the identifiers it states, as JSON matching the schema. ' +
    'Copy each value exactly as written in the ticket; use an empty string when the ticket does not state it. Never guess or complete a value. ' +
    'emiratesId: 15-digit Emirates ID starting 784. applicationId: such as PPOD-123456789. podCardNumber: the PoD (People of Determination) card number. ' +
    'plateNumber: the vehicle plate number. plateSource: the plate emirate or source code. plateColor: the plate colour or colour code. plateKind: the plate kind (private, taxi, ...) or kind code. ' +
    'about: the keys whose record the problem concerns (for example plateNumber when the customer cannot add a vehicle), even when the value is not stated.\n' +
    `Ticket: ${ticket}`;
}

const escapeRegExp = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const standalone = (text, value) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(value)}(?![\\p{L}\\p{N}])`, 'iu').test(text);

function groundEmiratesId(value, text) {
  const id = normalizeEmiratesId(value);
  if (!id) return { reason: 'not a valid Emirates ID' };
  const written = [...text.matchAll(emiratesIdInText)].some((match) => match[0].replace(/[\s-]/g, '') === id);
  return written ? { value: id } : { reason: 'not written in the ticket' };
}

function groundApplicationId(value, text) {
  const id = value.toUpperCase();
  if (!applicationIdPattern.test(id)) return { reason: 'not a valid application ID' };
  const written = [...text.matchAll(applicationIdInText)].some((match) => match[0].toUpperCase() === id);
  return written ? { value: id } : { reason: 'not written in the ticket' };
}

function groundToken(pattern, invalid) {
  return (value, text) => {
    if (!pattern.test(value)) return { reason: invalid };
    return standalone(text, value) ? { value } : { reason: 'not written in the ticket' };
  };
}

/** A plate code given as digits next to its label, or a stated word with a confirmed code. */
function groundCode(part, value, text, codes) {
  if (/^\d+$/.test(value)) {
    if (!plateCodePattern.test(value)) return { reason: 'not a valid plate code' };
    const labelled = new RegExp(`(?:${codeLabels[part]})[^\\d\\n]{0,${codeLabelWindow}}(?<!\\d)${value}(?!\\d)`, 'i');
    return labelled.test(text) ? { value } : { reason: 'code not written next to its label in the ticket' };
  }
  const word = value.toLowerCase().replace(/\s+/g, ' ').trim();
  const context = part === 'plateSourceCode' ? text.replace(authorityNames, ' ') : text;
  if (!word || !standalone(context, word)) return { reason: 'not written in the ticket' };
  const code = codes[part]?.[word];
  return code && plateCodePattern.test(String(code)) ? { value: String(code), word } : { reason: `no confirmed code for "${word}" in plate-codes.json` };
}

const grounders = {
  emiratesId: groundEmiratesId,
  applicationId: groundApplicationId,
  podCardNumber: groundToken(podCardPattern, 'not a valid PoD card number'),
  plateNumber: groundToken(vehicleNumberPattern, 'not a valid plate number'),
};

/** Keeps the model values that are written in the ticket; lists the others with the reason. */
export function groundModelValues(raw, text, codes = plateCodes) {
  const values = {};
  const rejected = [];
  for (const [modelKey, key] of Object.entries(modelKeys)) {
    const value = typeof raw?.[modelKey] === 'string' ? raw[modelKey].trim().slice(0, maxValueLength) : '';
    if (!value) continue;
    const grounded = grounders[key] ? grounders[key](value, text) : groundCode(key, value, text, codes);
    if (grounded.value) values[key] = { value: grounded.value, word: grounded.word };
    else rejected.push({ key, value, reason: grounded.reason });
  }
  const about = Array.isArray(raw?.about) ? [...new Set(raw.about.map((key) => modelKeys[key]).filter(Boolean))] : [];
  return { values, rejected, about };
}

/** Identifiers found by the fixed patterns, each with where it came from. */
export function patternValues(text) {
  const found = {};
  const id = [...text.matchAll(emiratesIdInText)][0]?.[0];
  if (id && normalizeEmiratesId(id)) found.emiratesId = { value: normalizeEmiratesId(id), from: 'pattern' };
  const app = [...text.matchAll(applicationIdInText)][0]?.[0];
  if (app && applicationIdPattern.test(app.toUpperCase())) found.applicationId = { value: app.toUpperCase(), from: 'pattern' };
  const plate = findPlate(text);
  for (const [part, value] of Object.entries(plate.values)) found[part] = { value, from: plate.form };
  return { found, plateProblem: plate.problem };
}

function mergeFound(patterns, model) {
  const found = { ...patterns };
  const notes = {};
  for (const [key, { value, word }] of Object.entries(model.values)) {
    const fromModel = word ? `local AI, "${word}" mapped by plate-codes.json` : fromLabels.model;
    if (!found[key]) found[key] = { value, from: 'model', label: fromModel };
    else notes[key] = found[key].value === value ? 'local AI agreed' : `local AI read ${value}; the ticket pattern wins`;
  }
  return Object.entries(found).map(([key, entry]) => ({ key, label: identifierLabels[key], value: entry.value,
    from: entry.label ?? fromLabels[entry.from], note: notes[key] ?? '' }));
}

// With two plates in the ticket, a plate the model picked would hide the ambiguity.
function withoutPlate(model) {
  const dropped = Object.entries(model.values).filter(([key]) => plateParts.includes(key))
    .map(([key, { value }]) => ({ key, value, reason: 'the ticket names more than one plate' }));
  const values = Object.fromEntries(Object.entries(model.values).filter(([key]) => !plateParts.includes(key)));
  return { ...model, values, rejected: [...model.rejected, ...dropped] };
}

/**
 * { ids, found, rejected, about, model }: ids has every identifier key ('' when absent); found lists
 * each value with its source; rejected lists model values dropped and why; model is 'used' or why not.
 */
export async function readTicket(ticket, extractWithModel) {
  const text = String(ticket ?? '').normalize('NFC');
  const patterns = patternValues(text);
  let model = { values: {}, rejected: [], about: [] };
  let modelStatus = 'used';
  try {
    model = groundModelValues(await extractWithModel(text), text);
  } catch {
    modelStatus = 'unavailable, patterns only';
  }
  if (patterns.plateProblem === 'ambiguous') model = withoutPlate(model);
  const found = mergeFound(patterns.found, model);
  const ids = Object.fromEntries(identifierKeys.map((key) => [key, found.find((entry) => entry.key === key)?.value ?? '']));
  return { ids, found, rejected: model.rejected, about: model.about, plateProblem: patterns.plateProblem, model: modelStatus };
}
