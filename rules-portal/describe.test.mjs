import { test } from 'vitest';
import assert from 'node:assert/strict';
import { validateDescribed, knownFactList, buildDescribePrompt, factType, checkDescription, plainOutput } from './describe.mjs';

const runFacts = { 'permit.editCount': 0, 'permit.isRenewable': false, 'permit.expiryDate': '2027-07-15', 'permit.inActiveList': true, 'permit.serviceNameEn': 'Sample permit', 'permit.beneficiaryEmiratesId': '784000000000001', 'lookup.Permit list.status': 'ok' };
const catalog = [{ fact: 'request.itcReferenceNumber', label: 'Itc Reference Number', example: '2-••••' }, { fact: 'pod.expiryDate', label: 'Expiry Date', example: '2029-09-05' }, { fact: 'request.permitStartDate', label: 'Permit Start Date', example: '2026-12-08' }];
const facts = knownFactList(runFacts, catalog);
const issueTypes = ['Renew permit', 'View or download the document'];
const base = { name: 'x', issueType: 'any', team: 'Zayed Authority customer service', reply: '' };
const run = (output) => validateDescribed({ ...base, ...output }, { description: 'send to Zayed; editCount below 3, at least 1, and not equal to 2; not renewable; not active; permit expiryDate after today plus 30 days', facts, issueTypes });

test('a correct mapping passes with no questions', () => {
  const r = run({ conditions: [{ fact: 'permit.editCount', op: 'lessThan', value: '3' }, { fact: 'permit.isRenewable', op: 'isFalse', value: 'ignored' }, { fact: 'permit.expiryDate', op: 'greaterThan', value: 'today + 30' }, { fact: 'permit.expiryDate', op: 'greaterThan', value: 'request.permitStartDate' }] });
  assert.deepEqual(r.questions, []);
  assert.equal(r.rule.conditions.length, 4);
  assert.equal(r.rule.conditions[1].value, '');
  assert.match(r.rule.description, /send to Zayed/);
});

test('an invented field becomes a question with real candidates, never a condition', () => {
  const r = run({ conditions: [{ fact: 'permit.replacementCount', op: 'lessThan', value: '3' }, { fact: 'editCount', op: 'lessThan', value: '3' }] });
  assert.equal(r.rule.conditions.length, 0);
  assert.equal(r.questions[0].kind, 'fact');
  assert.match(r.questions[0].text, /permit.replacementCount/);
  assert.deepEqual(r.questions[1].options, ['permit.editCount']);
  assert.ok(r.questions.every((q) => q.options.every((o) => facts.some((f) => f.fact === o) || o.includes(' '))));
});

test('an ambiguous field (two expiry dates) is asked, not guessed', () => {
  const r = run({ conditions: [{ fact: 'expiryDate', op: 'greaterThan', value: 'today + 30' }] });
  assert.equal(r.rule.conditions.length, 0);
  assert.deepEqual(r.questions[0].options.slice(0, 2).sort(), ['permit.expiryDate', 'pod.expiryDate']);
});

test('comparison symbols from the model map exactly to ops', () => {
  const r = run({ conditions: [{ fact: 'permit.editCount', op: '<', value: '3' }, { fact: 'permit.editCount', op: '>=', value: '1' }, { fact: 'permit.editCount', op: '!=', value: '2' }] });
  assert.deepEqual(r.rule.conditions.map((c) => c.op), ['lessThan', 'atLeast', 'notEquals']);
});

test('a wrong op is asked with the list of real ops', () => {
  const r = run({ conditions: [{ fact: 'permit.editCount', op: 'below', value: '3' }] });
  assert.equal(r.questions[0].kind, 'op');
  assert.ok(r.questions[0].options.includes('lessThan'));
});

test('values that do not parse for the field type are asked', () => {
  const cases = [
    { fact: 'permit.editCount', op: 'lessThan', value: 'a few' },
    { fact: 'permit.expiryDate', op: 'greaterThan', value: 'next month' },
    { fact: 'permit.expiryDate', op: 'greaterThan', value: '30' },
    { fact: 'permit.editCount', op: 'equals', value: 'three' },
    { fact: 'permit.isRenewable', op: 'equals', value: 'no' },
    { fact: 'permit.expiryDate', op: 'equals', value: 'soon' },
    { fact: 'permit.serviceNameEn', op: 'greaterThan', value: '3' },
    { fact: 'permit.editCount', op: 'isTrue' },
    { fact: 'permit.expiryDate', op: 'lessThan', value: 'request.inventedDate' },
  ];
  for (const c of cases) {
    const r = run({ conditions: [c] });
    assert.equal(r.rule.conditions.length, 0, JSON.stringify(c));
    assert.equal(r.questions[0].kind, 'value', JSON.stringify(c));
  }
});

test('unknown placeholders, missing team and unknown issue type are asked', () => {
  const r = run({ conditions: [{ fact: 'permit.inActiveList', op: 'isFalse' }], reply: 'Ref {request.itcReference}', team: '', issueType: 'Fly a kite' });
  assert.deepEqual(r.questions.map((q) => q.kind).sort(), ['issueType', 'placeholder', 'team']);
  assert.ok(r.questions.find((q) => q.kind === 'placeholder').options.includes('request.itcReferenceNumber'));
});

test('model questions keep only real fact options; empty output asks for a field', () => {
  const r = run({ conditions: [], questions: [{ text: 'Which reference?', options: ['request.itcReferenceNumber', 'made.up'] }] });
  assert.deepEqual(r.questions[0].options, ['request.itcReferenceNumber']);
  assert.match(validateDescribed('junk', { description: 'd', facts, issueTypes }).questions[0].text, /No condition/);
});

test('fact types, masked prompt and description limits', () => {
  assert.deepEqual(['true', 3, '2027-07-15', 'x', ''].map(factType), ['boolean', 'number', 'date', 'text', 'unknown']);
  const prompt = buildDescribePrompt({ description: 'editCount should be less than 3', api: null, facts, issueTypes });
  assert.ok(!/784\d{12}/.test(prompt));
  assert.ok(!prompt.includes('lookup.'));
  assert.throws(() => checkDescription(' '), /Describe/);
});

test('a flipped negation is asked, not trusted ("not active" read as isTrue)', () => {
  const r = validateDescribed({ ...base, team: 'Q-Mobility', conditions: [{ fact: 'permit.inActiveList', op: 'isTrue' }, { fact: 'permit.isRenewable', op: 'equals', value: 'false' }] }, { description: 'permit is not active and not renewable, send to Q-Mobility', facts, issueTypes });
  assert.deepEqual(r.rule.conditions, [{ fact: 'permit.isRenewable', op: 'equals', value: 'false' }]);
  assert.equal(r.questions[0].kind, 'polarity');
  assert.deepEqual(r.questions[0].options, ['isTrue', 'isFalse']);
});

test('a team or issue type the description does not name is not taken from the model', () => {
  const r = validateDescribed({ ...base, team: 'Q-Mobility', issueType: 'Renew permit', conditions: [{ fact: 'permit.editCount', op: 'lessThan', value: '3' }] }, { description: 'editCount should be less than 3', facts, issueTypes });
  assert.equal(r.rule.team, '');
  assert.equal(r.rule.issueType, 'any');
  assert.ok(r.questions.some((q) => q.kind === 'team'));
  assert.equal(r.notes.length, 2);
  const named = validateDescribed({ ...base, team: 'Q-Mobility', issueType: 'Renew permit', conditions: [{ fact: 'permit.editCount', op: 'lessThan', value: '3' }] }, { description: 'cannot renew and editCount below 3, send to Q-Mobility', facts, issueTypes });
  assert.equal(named.rule.team, 'Q-Mobility');
  assert.equal(named.rule.issueType, 'Renew permit');
});

test('an unstated fetched condition is a clarification, not a saved mapping', () => {
  const result = validateDescribed({ ...base, team: 'Q-Mobility', conditions: [
    { fact: 'permit.serviceNameEn', op: 'equals', value: 'Sample permit' },
    { fact: 'permit.inActiveList', op: 'isFalse' },
  ] }, { description: 'When the service is Sample permit, send to Q-Mobility', facts, issueTypes });
  assert.deepEqual(result.rule.conditions.map(c => c.fact), ['permit.serviceNameEn']);
  assert.equal(result.questions[0].kind, 'grounding');
  const numeric = validateDescribed({ ...base, conditions: [{ fact: 'permit.editCount', op: 'atLeast', value: '3' }] }, { description: 'send to Zayed when vehicle replacements are exhausted', facts, issueTypes });
  assert.equal(numeric.questions[0].kind, 'grounding');
});

test('the model cannot mark its own guess as confirmed; only the owner answer can', () => {
  const output = { conditions: [{ fact: 'permit.inActiveList', op: 'isFalse', confirmed: true }] };
  assert.equal(plainOutput(output).conditions[0].confirmed, undefined);
  assert.equal(plainOutput(output, { keepConfirmed: true }).conditions[0].confirmed, true);
  const r = validateDescribed({ ...base, ...plainOutput(output) }, { description: 'send to Zayed', facts, issueTypes });
  assert.equal(r.questions[0].kind, 'grounding');
});

test('a date that exists in two sources is asked unless the description names the source', () => {
  const output = { ...base, conditions: [{ fact: 'pod.expiryDate', op: 'dateBeforeToday' }] };
  const vague = validateDescribed(output, { description: 'When the card has expired, send to Zayed', facts, issueTypes });
  assert.equal(vague.rule.conditions.length, 0);
  assert.equal(vague.questions[0].kind, 'fact');
  assert.deepEqual(vague.questions[0].options.sort(), ['permit.expiryDate', 'pod.expiryDate']);
  const named = validateDescribed(output, { description: 'When the PoD card has expired, send to Zayed', facts, issueTypes });
  assert.deepEqual(named.questions, []);
  const picked = validateDescribed({ ...output, conditions: [{ ...output.conditions[0], confirmed: true }] }, { description: 'When the card has expired, send to Zayed', facts, issueTypes });
  assert.deepEqual(picked.questions, []);
});

test('the catalog keeps full examples for the screen but the model prompt gets them masked', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createCatalog } = await import('./catalog.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'm74-catalog-'));
  try {
    const catalog = createCatalog(dir);
    catalog.learn({ 'request.requestorEmiratesId': '784000000000001', 'request.beneficiaryFullNameEn': 'Sample Person' });
    assert.equal(catalog.all().find((x) => x.fact === 'request.requestorEmiratesId').example, '784000000000001');
    const known = knownFactList({}, catalog.all());
    const prompt = buildDescribePrompt({ description: 'requestor ID is present', api: null, facts: known, issueTypes });
    assert.ok(!prompt.includes('784000000000001') && !prompt.includes('Sample Person'));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
