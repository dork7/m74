import { test } from 'vitest';
import assert from 'node:assert/strict';
import { buildFacts, activePermit } from './facts.mjs';
import { runLookups } from './lookups.mjs';
import { evaluate } from './engine.mjs';
import { seedRules } from './store.mjs';

// Made-up customer: 784000000000301, ticket application PSMCD-000000301.
const eid = '784000000000301', other = '784000000000302', service = 'People of Determination Parking Permit';
const request = { zhoApplicationId: 'PSMCD-000000301', serviceId: 1, serviceNameEn: service, requestorEmiratesId: eid, beneficiaryEmiratesId: eid };
const permit = (id, changes = {}) => ({ zhoApplicationId: id, serviceId: 1, serviceNameEn: service, beneficiaryEmiratesId: eid, expiryDate: '2099/01/31', approvalEndDate: '2099/12/23', isRenewable: 'false', isEditable: 'true', ...changes });
const records = (permits) => [
  { name: 'Permit request', kind: 'request', status: 'ok', raw: { success: true, data: request } },
  { name: 'Permit list (requester)', kind: 'landing', status: 'ok', raw: { success: true, data: permits } },
];
const factsFor = (permits) => buildFacts({ applicationId: 'PSMCD-000000301', records: records(permits) }).facts;

test('exact match: the ticket application is the active permit', () => {
  const facts = factsFor([permit('PSMCD-000000301'), permit('PSMCD-000000399', { approvalEndDate: '2100/01/01' })]);
  assert.equal(facts['permit.inActiveList'], true);
  assert.equal(facts['permit.activeApplicationId'], 'PSMCD-000000301');
  assert.equal(facts['permit.replacesTicketApplication'], false);
});

test('replaced application: a same-service permit for the customer fills the permit facts and renewal-too-early matches', () => {
  const facts = factsFor([permit('PSMCD-000000302')]);
  assert.equal(facts['permit.inActiveList'], true);
  assert.equal(facts['permit.replacesTicketApplication'], true);
  assert.equal(facts['permit.activeApplicationId'], 'PSMCD-000000302');
  assert.equal(facts['permit.expiryDate'], '2099-01-31');
  assert.equal(facts['permit.isRenewable'], 'false');
  const { match } = evaluate(seedRules, 'Renew permit', facts);
  assert.equal(match.ruleId, 'r3');
});

test('no permit at all: not in the active list and no permit facts', () => {
  const facts = factsFor([]);
  assert.equal(facts['permit.inActiveList'], false);
  assert.equal('permit.expiryDate' in facts, false);
  assert.equal('permit.activeApplicationId' in facts, false);
});

test('a permit for a different service only does not replace the ticket application', () => {
  const facts = factsFor([permit('PSMCD-000000303', { serviceId: 2, serviceNameEn: 'Special Medical Case Parking Permit' })]);
  assert.equal(facts['permit.inActiveList'], false);
  assert.equal('permit.expiryDate' in facts, false);
});

test('a permit for another beneficiary in the requester list is not used', () => {
  const facts = factsFor([permit('PSMCD-000000304', { beneficiaryEmiratesId: other })]);
  assert.equal(facts['permit.inActiveList'], false);
});

test('several matches: the latest approval/expiry wins and the others are listed', () => {
  const facts = factsFor([permit('PSMCD-000000305', { approvalEndDate: '2098/01/01' }), permit('PSMCD-000000306'), permit('PSMCD-000000307', { serviceId: 2, serviceNameEn: 'Other' })]);
  assert.equal(facts['permit.activeApplicationId'], 'PSMCD-000000306');
  assert.equal(facts['permit.otherActiveApplications'], 'PSMCD-000000305');
});

test('without a permit request only an exact match counts', () => {
  assert.equal(activePermit('PSMCD-000000301', null, [{ entry: permit('PSMCD-000000302'), source: 'x' }]).found, null);
});

test('the beneficiary permit list is queried when the beneficiary differs from the requester', async () => {
  const asked = [];
  const client = {
    permitRequest: async () => ({ success: true, data: { ...request, requestorEmiratesId: other } }),
    landingPage: async (id) => { asked.push(id); return { success: true, data: id === eid ? [permit('PSMCD-000000308')] : [] }; },
    podDetails: async () => ({ success: false, code: 404, descEn: 'not found' }),
  };
  const lookup = await runLookups('unable to renew PSMCD-000000301', client);
  assert.deepEqual(asked.sort(), [eid, other].sort());
  const { facts } = buildFacts({ applicationId: lookup.identifiers.applicationId, records: lookup.records });
  assert.equal(facts['permit.activeApplicationId'], 'PSMCD-000000308');
  assert.equal(facts['permit.replacesTicketApplication'], true);
});
