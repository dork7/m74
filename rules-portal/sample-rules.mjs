// Sample rules for the ticket scenarios in mock-data.mjs, written the way the owner defines rules in the portal:
// which API field, which comparison, which value, then the team and the reply.
// The "renewal too early" (r3) and "Q-Mobility document" (r1) scenarios use the starter rules in store.mjs.

/** Vehicle replacements allowed per year before the permit locks vehicle changes. */
export const vehicleChangeLimit = 3;

export const sampleRules = [
  { id: 'sample-pod-expired', name: 'PoD card expired, cannot apply for a parking permit', issueType: 'any',
    description: 'If the PoD card expiry date is before today, the customer cannot apply for a parking permit until they renew the PoD card.',
    conditions: [{ fact: 'pod.expiryDate', op: 'dateBeforeToday' }],
    team: 'Zayed Authority customer service',
    reply: "There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can guide the customer as their People of Determination card expired on {pod.expiryDate}. The customer must renew the PoD card first, then apply for the parking permit." },
  { id: 'sample-permit-expired', name: 'Permit expired, PoD card valid: renew the permit', issueType: 'Renew permit',
    description: 'If the permit end date is before today and the PoD card is still valid, tell the customer to renew the permit.',
    conditions: [{ fact: 'request.permitEndDate', op: 'dateBeforeToday' }, { fact: 'pod.expiryDate', op: 'dateOnOrAfterToday' }],
    team: 'Reply to the customer directly',
    reply: 'Your parking permit expired on {request.permitEndDate}. Your People of Determination card is valid until {pod.expiryDate}, so you can apply for the permit renewal on TAMM now.' },
  { id: 'sample-vehicle-limit', name: 'Vehicle change limit reached', issueType: 'any',
    description: `If the vehicle replacement count is at least ${vehicleChangeLimit}, the customer has used every vehicle change for the year.`,
    conditions: [{ fact: 'request.editCount', op: 'atLeast', value: String(vehicleChangeLimit) }],
    team: 'Zayed Authority customer service',
    reply: "There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can assist the user as they have already exceeded the maximum number of allowed vehicle replacement requests in a year. They are not eligible to apply again until {request.approvalEndDate}." },
  // The status and payment-link fields are the mock's names; no known API response has confirmed them yet.
  { id: 'sample-waiting-payment', name: 'Application pending payment (? field not confirmed)', issueType: 'any',
    description: 'If the application status is waiting for payment, Zayed Authority customer service guides the customer to pay with the payment link. (? field not confirmed: request.requestStatusNameEn and request.paymentLink are the mock data names.)',
    conditions: [{ fact: 'request.requestStatusNameEn', op: 'equals', value: 'Waiting for payment' }],
    team: 'Zayed Authority customer service',
    reply: "There's no technical issue, kindly assign the ticket to Zayed Authority customer service, so they can guide the customer as the status of the application is pending payment. Please guide the customer to proceed with the payment to get the permit: {request.paymentLink}" },
  { id: 'sample-details-missing', name: 'Address or contact details missing', issueType: 'any',
    description: 'If the address on the permit request is empty, ask the customer to update their address and contact details.',
    conditions: [{ fact: 'request.addressEn', op: 'isEmpty' }],
    team: 'Reply to the customer directly',
    reply: 'Your application is missing your address or contact details. Please update your address and mobile number in your TAMM profile, then submit the application again.' },
  { id: 'sample-vehicle-not-found', name: 'Vehicle not found for the applicant', issueType: 'Add or verify a vehicle',
    description: 'If AD Police does not find the vehicle and the result code is not 412, ask the customer for the vehicle registration document.',
    conditions: [{ fact: 'vehicle.found', op: 'isFalse' }, { fact: 'vehicle.errorCode', op: 'notEquals', value: '412' }],
    team: 'Reply to the customer directly',
    reply: 'We are not able to find the vehicle details in the Abu Dhabi Police system. Kindly share the vehicle registration document of the vehicle you want to add.' },
  { id: 'sample-lookup-failed', name: 'Permit request lookup failed or returned nothing', issueType: 'any',
    description: 'If the permit request lookup failed or found nothing, send the ticket to the TAMM / API technical team.',
    conditions: [{ fact: 'lookup.Permit request.status', op: 'oneOf', value: 'failed, not-found' }],
    team: 'TAMM / API technical team',
    reply: 'Kindly assign the ticket to the TAMM / API technical team: the permit request lookup for this application failed or returned nothing, so the application data could not be checked.' },
];

const conditionKey = (c) => `${c.fact}|${c.op}|${String(c.value ?? '').replace(/\s+/g, '').toLowerCase()}`;
const conditionsKey = (rule) => (rule.conditions || []).map(conditionKey).sort().join('&');

/** The stored rule that already checks the same conditions as the sample (or has its id), if any. */
export function equivalentRule(rules, sample) {
  return rules.find((rule) => rule.id === sample.id || conditionsKey(rule) === conditionsKey(sample));
}

/**
 * Adds the sample rules the store lacks, after the existing rules and in sample order. Never changes or
 * duplicates a stored rule. Returns the added rules and the skipped ones with the rule that covers each.
 */
export function addSampleRules(store, samples = sampleRules) {
  const added = [], skipped = [];
  for (const sample of samples) {
    const rules = store.all();
    const covering = equivalentRule(rules, sample);
    if (covering) { skipped.push({ id: sample.id, name: sample.name, coveredBy: covering.name || covering.id }); continue; }
    const order = Math.max(0, ...rules.map((rule) => Number(rule.order) || 0)) + 1;
    added.push(store.upsert({ ...sample, enabled: true, order }));
  }
  return { added, skipped };
}
