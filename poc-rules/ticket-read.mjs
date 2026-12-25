// Step 1 (local AI reads): ticket -> { issueType, symptom, claims, identifiers }.
// The prompt carries a one-line guide per issue type ("pick the step that fails, not the service"),
// which is what made qwen2.5:14b pick the right type in the owner's tests. Identifiers the model
// reads are kept only when readTicket (extract.mjs) finds them written in the ticket and valid.
import { readTicket } from './extract.mjs';

export const issueTypes = [
  'Renew permit',
  'Apply for a new permit',
  'Amend permit / replace vehicle',
  'Add or verify a vehicle',
  'View or download the document',
  'PoD card: apply or renew',
  'Application status or payment',
  'Form rejected: details incomplete',
];
export const unknownIssueType = 'unknown';

const maxSymptomLength = 500;
const maxClaims = 10;
const maxClaimLength = 300;
const identifierKeys = ['applicationNumber', 'emiratesId', 'podCardNumber', 'plateNumber', 'plateSourceCode', 'plateColorCode', 'plateKindCode', 'trafficNumber'];

export const readSchema = {
  type: 'object',
  properties: {
    issueType: { type: 'string', enum: [...issueTypes, unknownIssueType] },
    symptom: { type: 'string' },
    claims: { type: 'array', items: { type: 'string' } },
    identifiers: {
      type: 'object',
      properties: Object.fromEntries(identifierKeys.map((key) => [key, { type: ['string', 'null'] }])),
      required: identifierKeys,
    },
  },
  required: ['issueType', 'symptom', 'claims', 'identifiers'],
};

export function readPrompt(ticket) {
  const types = [...issueTypes, unknownIssueType];
  return `You read TAMM support tickets about parking permits and People of Determination (PoD) cards. Return ONLY JSON with this shape:
{"issueType": one of ${JSON.stringify(types)},
 "symptom": "what the user says is wrong, in the ticket's own words",
 "claims": ["facts the ticket asserts"],
 "identifiers": {"applicationNumber": null, "emiratesId": null, "podCardNumber": null, "plateNumber": null, "plateSourceCode": null, "plateColorCode": null, "plateKindCode": null, "trafficNumber": null}}
Issue type guide: pick the step that fails, not the service being used. "Add or verify a vehicle" = adding, validating or finding a vehicle fails (AD Police or plate errors), also during a new application or renewal. "Apply for a new permit" = the application itself fails or is not allowed. "View or download the document" = the permit or card document will not show or download.
Copy identifier values exactly as written in the ticket; use null when not stated. Never guess.

Ticket:
${ticket}`;
}

const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');

/** The model's identifiers in the shape extract.mjs grounds (plate parts as written, code or word). */
function asExtraction(identifiers) {
  const value = (key) => text(identifiers?.[key], maxClaimLength);
  return {
    emiratesId: value('emiratesId'), applicationId: value('applicationNumber'), podCardNumber: value('podCardNumber'),
    plateNumber: value('plateNumber'), plateSource: value('plateSourceCode'), plateColor: value('plateColorCode'), plateKind: value('plateKindCode'),
    about: [],
  };
}

/**
 * Reads the ticket with one local-model call. Returns { issueType, symptom, claims, reading, model }:
 * reading is extract.mjs's grounded identifiers (ids, found, rejected). Without the model, the fixed
 * patterns still read the identifiers and the issue type is unknown.
 */
export async function readTicketWithAi(ticket, readWithModel) {
  let raw = null;
  let model = 'used';
  try {
    raw = await readWithModel(ticket);
  } catch {
    model = 'unavailable, patterns only';
  }
  const issueType = issueTypes.includes(raw?.issueType) ? raw.issueType : unknownIssueType;
  const claims = Array.isArray(raw?.claims) ? raw.claims.map((claim) => text(claim, maxClaimLength)).filter(Boolean).slice(0, maxClaims) : [];
  const reading = await readTicket(ticket, async () => {
    if (!raw) throw new Error('model unavailable');
    return asExtraction(raw.identifiers);
  });
  return { issueType, symptom: text(raw?.symptom, maxSymptomLength), claims, reading, model };
}
