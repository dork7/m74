import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validateSuggestions, promptFields, buildPrompt } from './suggest.mjs';
import { responseTree, runFacts, apiOfFact } from './apis.mjs';
import { runApi } from './lookups.mjs';
import { seedRules } from './store.mjs';

const knownFacts = new Set(['permit.isRenewable', 'permit.expiryDate', 'permit.inActiveList', 'request.itcReferenceNumber']);
const issueTypes = ['Renew permit', 'View or download the document'];
const good = { name: 'Not renewable yet', issueType: 'Renew permit', conditions: [{ fact: 'permit.isRenewable', op: 'isFalse' }, { fact: 'permit.expiryDate', op: 'dateOnOrAfterToday', value: '' }], team: 'Zayed Authority customer service', reply: 'Expires on {permit.expiryDate}.' };

test('a valid suggestion passes unchanged, with values cleared on unary ops', () => {
  const { suggestions, dropped } = validateSuggestions({ rules: [{ ...good, conditions: [{ fact: 'permit.isRenewable', op: 'isFalse', value: 'x' }] }] }, { knownFacts, issueTypes });
  assert.equal(dropped.length, 0);
  assert.equal(suggestions[0].valid, true);
  assert.deepEqual(suggestions[0].rule.conditions, [{ fact: 'permit.isRenewable', op: 'isFalse', value: '' }]);
});

test('an invented fact and a bad op are dropped and reported; the rest of the rule survives', () => {
  const output = { rules: [{ ...good, conditions: [...good.conditions, { fact: 'permit.customerMood', op: 'equals', value: 'angry' }, { fact: 'permit.isRenewable', op: 'biggerThan', value: '1' }] }] };
  const { suggestions } = validateSuggestions(output, { knownFacts, issueTypes });
  assert.equal(suggestions[0].rule.conditions.length, 2);
  assert.ok(suggestions[0].problems.some((p) => p.includes('permit.customerMood')));
  assert.ok(suggestions[0].problems.some((p) => p.includes('biggerThan')));
  assert.equal(suggestions[0].valid, true);
});

test('a suggestion with only invented facts is dropped entirely', () => {
  const { suggestions, dropped } = validateSuggestions([{ name: 'Made up', conditions: [{ fact: 'ticket.angry', op: 'isTrue' }], team: 'Q-Mobility', reply: '' }], { knownFacts, issueTypes });
  assert.equal(suggestions.length, 0);
  assert.equal(dropped[0].name, 'Made up');
});

test('unknown placeholders, teams and issue types flag the suggestion so it cannot be added as is', () => {
  const { suggestions } = validateSuggestions({ rules: [{ ...good, reply: 'Ref {request.madeUpRef}', team: 'Mars team', issueType: 'Fly a kite' }] }, { knownFacts, issueTypes });
  assert.equal(suggestions[0].valid, false);
  assert.equal(suggestions[0].problems.length, 3);
});

test('non-JSON-shaped model output yields nothing', () => {
  assert.deepEqual(validateSuggestions('nonsense', { knownFacts, issueTypes }), { suggestions: [], dropped: [] });
  assert.deepEqual(validateSuggestions({ rules: [null] }, { knownFacts, issueTypes }).suggestions, []);
});

test('fields sent to the model are masked even if the browser sent raw values', () => {
  const fields = promptFields([{ fact: 'request.requestorEmiratesId', type: 'text', example: '784199012345678' }, { fact: 'request.note', example: 'call 784199012345678' }, { fact: 'bad fact; drop', example: 'x' }]);
  assert.equal(fields.length, 2);
  const prompt = buildPrompt({ api: { name: 'Permit request', endpoint: 'getParkingPermitRequest', description: 'd' }, fields, issueTypes, resolutions: [], seedRules });
  assert.ok(!/784\d{12}/.test(prompt));
});

test('a single API run maps response fields to fact paths and shows full values', async () => {
  const client = { landingPage: async () => ({ data: [{ zhoApplicationId: 'TEST-123456789', isRenewable: false, expiryDate: '2027/07/15', beneficiaryFullNameEn: 'Sample Person' }] }) };
  const run = await runApi('landing', { emiratesId: '784000000000001', applicationNumber: 'TEST-123456789' }, client);
  const tree = responseTree(run.records[0]);
  const leaves = [];
  const walk = (n) => (n.children ? n.children.forEach(walk) : leaves.push(n));
  walk(tree);
  assert.equal(leaves.find((l) => l.key === 'isRenewable').fact, 'permit.isRenewable');
  assert.equal(leaves.find((l) => l.key === 'beneficiaryFullNameEn').value, 'Sample Person');
  const { facts } = runFacts('landing', run.records, { applicationNumber: 'TEST-123456789' });
  assert.equal(facts['permit.inActiveList'], true);
  assert.equal(facts['permit.expiryDate'], '2027-07-15');
  assert.equal(apiOfFact('permit.isRenewable'), 'landing');
  assert.equal(apiOfFact('lookup.AD Police vehicle.status'), 'vehicle');
});

test('bad input is refused before any call', async () => {
  await assert.rejects(runApi('request', { applicationNumber: 'nope' }, {}), /application number/);
  await assert.rejects(runApi('pod', { emiratesId: '123' }, {}), /Emirates ID/);
  await assert.rejects(runApi('vehicle', { plateNumber: '1' }, {}), /plate/);
});

test('comparison suggestions: numbers, today ± N and known facts pass; invented compare targets and junk values are dropped', () => {
  const known = new Set([...knownFacts, 'permit.editCount', 'request.permitEndDate', 'request.permitStartDate']);
  const output = { rules: [{ ...good, conditions: [
    { fact: 'permit.editCount', op: 'greaterThan', value: '2' },
    { fact: 'permit.expiryDate', op: 'greaterThan', value: 'today + 30' },
    { fact: 'request.permitEndDate', op: 'lessThan', value: 'request.permitStartDate' },
    { fact: 'request.permitEndDate', op: 'lessThan', value: 'request.inventedDate' },
    { fact: 'permit.editCount', op: 'atMost', value: 'many' },
  ] }] };
  const { suggestions } = validateSuggestions(output, { knownFacts: known, issueTypes });
  assert.deepEqual(suggestions[0].rule.conditions.map((c) => `${c.op} ${c.value}`), ['greaterThan 2', 'greaterThan today + 30', 'lessThan request.permitStartDate']);
  assert.ok(suggestions[0].problems.some((p) => p.includes('request.inventedDate')));
  assert.ok(suggestions[0].problems.some((p) => p.includes('"many"')));
});
