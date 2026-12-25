import { test, describe } from 'vitest';
import assert from 'node:assert/strict';
import { noDetailsFallback, noDetailsRule, hasLookupInput, isBuiltInRuleId, builtInRules, unrecognisedIssueType } from './engine.mjs';
import { identifiers, issueType } from './lookups.mjs';
import { checkTicket } from './check.mjs';
import { createMockClient } from './mock-data.mjs';
import { seedRules } from './store.mjs';
import { sampleRules } from './sample-rules.mjs';

// Invented identifiers only (test data, not from real cases).
const message = 'Please provide permit information or Emirates ID to perform the complete analysis.';
const catalog = { learn() {} };
const allRules = [...seedRules, ...sampleRules.map((rule, i) => ({ ...rule, enabled: true, order: 10 + i }))];
const check = (ticket, { rules = allRules, client = createMockClient() } = {}) => checkTicket(ticket, { rules, client, catalog, mode: 'mock' });
const alwaysRule = { id: 'always', name: 'Always', enabled: true, order: 1, issueType: 'any', conditions: [], team: 'Q-Mobility', reply: 'Saved reply' };

describe('built-in "No details to look up" rule', () => {
  test('uses the owner\'s wording, in plain words and with no field names', () => {
    assert.equal(noDetailsRule.reply, message);
    assert.equal(noDetailsRule.name, 'No details to look up');
    assert.doesNotMatch(`${noDetailsRule.name} ${noDetailsRule.description} ${noDetailsRule.reply}`, /[a-z][A-Z]|\w\.\w|[{}_]/);
    assert.deepEqual(builtInRules, [noDetailsRule]);
    assert.ok(isBuiltInRuleId(noDetailsRule.id));
    assert.ok(!isBuiltInRuleId('r1'));
  });

  test('applies only with no identifier, no recognised issue and no match', () => {
    const none = { applicationId: null, emiratesIds: [], plate: null };
    assert.deepEqual(noDetailsFallback({ identifiers: none, issueType: unrecognisedIssueType, match: null }), { ruleId: noDetailsRule.id, name: noDetailsRule.name, message });
    assert.equal(noDetailsFallback({ identifiers: { ...none, applicationId: 'TEST-123456789' }, issueType: 'any', match: null }), null);
    assert.equal(noDetailsFallback({ identifiers: { ...none, emiratesIds: ['784000000000001'] }, issueType: 'any', match: null }), null);
    assert.equal(noDetailsFallback({ identifiers: { ...none, plate: { plateNumber: '12345' } }, issueType: 'any', match: null }), null);
    assert.equal(noDetailsFallback({ identifiers: none, issueType: 'Renew permit', match: null }), null);
    assert.equal(noDetailsFallback({ identifiers: none, issueType: 'any', match: { ruleId: 'r1' } }), null);
  });

  test('reads lookup input with the same identifier reader as the check', () => {
    assert.equal(hasLookupInput(identifiers('hello, my thing is not working')), false);
    assert.equal(issueType('hello, my thing is not working'), unrecognisedIssueType);
    assert.equal(hasLookupInput(identifiers('please check TEST-123456789')), true);
    assert.equal(hasLookupInput(identifiers('my id is 784000000000001')), true);
    assert.equal(hasLookupInput(identifiers('plateNumber: 12345 plateSourceCode: 1 plateColorCode: 49 plateKindCode: 1')), true);
    // An incomplete plate cannot be looked up, so it is no lookup input.
    assert.equal(hasLookupInput(identifiers('plateNumber: 12345')), false);
  });
});

describe('ticket check with the built-in rule', () => {
  test('a ticket with nothing to look up and no recognised issue shows the message', async () => {
    const result = await check('hello, my thing is not working');
    assert.equal(result.match, null);
    assert.equal(result.lookups.length, 0);
    assert.equal(result.fallback.message, message);
    assert.equal(result.fallback.name, 'No details to look up');
  });

  test('the rule test (one rule) shows it too when that rule does not match', async () => {
    const result = await check('hello, my thing is not working', { rules: [seedRules[0]] });
    assert.equal(result.fallback?.message, message);
  });

  test('works the same with any lookup client (real mode makes no call either)', async () => {
    const calls = [];
    const client = new Proxy({}, { get: (_, name) => async () => { calls.push(name); return null; } });
    const result = await check('hello, my thing is not working', { client });
    assert.deepEqual(calls, []);
    assert.equal(result.fallback?.message, message);
  });

  test('is not shown when the ticket has an identifier', async () => {
    for (const ticket of ['hello TEST-123456789', 'hello 784000000000001', 'hello plateNumber=12345&plateSourceCode=1&plateColorCode=49&plateKindCode=1']) {
      const result = await check(ticket);
      assert.equal(result.fallback, null, ticket);
    }
  });

  test('is not shown when the issue type is recognised', async () => {
    for (const ticket of ['I cannot renew my permit', 'my vehicle is not added', 'the document page is blank']) {
      const result = await check(ticket);
      assert.notEqual(result.read.issueType, unrecognisedIssueType, ticket);
      assert.equal(result.fallback, null, ticket);
    }
  });

  test('is not shown when a saved rule matched', async () => {
    const result = await check('hello, my thing is not working', { rules: [alwaysRule] });
    assert.equal(result.match?.ruleId, 'always');
    assert.equal(result.fallback, null);
  });

  test('the streamed results event carries the fallback', async () => {
    const events = [];
    await checkTicket('hello, my thing is not working', { rules: allRules, client: createMockClient(), catalog, mode: 'mock', onEvent: (e) => events.push(e) });
    assert.equal(events.find((e) => e.type === 'results')?.fallback?.message, message);
  });
});
