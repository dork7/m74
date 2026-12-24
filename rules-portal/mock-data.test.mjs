import { test, describe } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createMockClient, mockScenarios, mockDate } from './mock-data.mjs';
import { addSampleRules, sampleRules } from './sample-rules.mjs';
import { createStore } from './store.mjs';
import { runLookups, issueType } from './lookups.mjs';
import { buildFacts } from './facts.mjs';
import { evaluate } from './engine.mjs';

const now = new Date();

function withStore(fn, existing) {
  const dir = mkdtempSync(join(tmpdir(), 'm74-mock-'));
  try {
    if (existing) writeFileSync(join(dir, 'rules.json'), JSON.stringify(existing));
    const store = createStore(dir);
    return fn(store);
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

/** The same steps as the server's check(): lookups, facts, then the rules. */
async function checkTicket(ticket, rules, at = now) {
  const lookup = await runLookups(ticket, createMockClient({ now: () => at }));
  const { facts, sources } = buildFacts({ applicationId: lookup.identifiers.applicationId, records: lookup.records });
  return { ...evaluate(rules, issueType(ticket), facts, sources, at), facts, records: lookup.records };
}

describe('each mock scenario matches its rule', () => {
  const rules = withStore((store) => { addSampleRules(store); return store.all(); });
  for (const scenario of mockScenarios(now)) {
    test(scenario.title, async () => {
      const { match } = await checkTicket(scenario.ticket, rules);
      assert.ok(match, `no rule matched ${scenario.id}`);
      assert.equal(match.team, scenario.expect.team);
      assert.ok(match.reply.includes(scenario.expect.replyIncludes), match.reply);
    });
  }
});

test('the PoD card scenario reads an expiry date in the past and names it in the reply', async () => {
  const scenario = mockScenarios(now).find((s) => s.id === 'pod-expired');
  const rules = withStore((store) => { addSampleRules(store); return store.all(); });
  const { match, facts } = await checkTicket(scenario.ticket, rules);
  assert.ok(facts['pod.expiryDate'] < mockDate(0, now));
  assert.equal(match.ruleId, 'sample-pod-expired');
  assert.ok(match.reply.includes(facts['pod.expiryDate'].replaceAll('-', '/')));
});

test('dates follow today, so an expired card is still expired years later', async () => {
  const later = new Date(Date.UTC(2031, 5, 1));
  const scenario = mockScenarios(later).find((s) => s.id === 'pod-expired');
  const rules = withStore((store) => { addSampleRules(store); return store.all(); });
  const { match } = await checkTicket(scenario.ticket, rules, later);
  assert.equal(match.ruleId, 'sample-pod-expired');
});

test('the error scenario records failed lookups, the empty one not-found', async () => {
  const [error, empty] = ['lookup-error', 'lookup-empty'].map((id) => mockScenarios(now).find((s) => s.id === id));
  assert.equal((await checkTicket(error.ticket, [])).records.find((r) => r.kind === 'request').status, 'failed');
  assert.equal((await checkTicket(empty.ticket, [])).records.find((r) => r.kind === 'request').status, 'not-found');
});

test('sample rules never overwrite or duplicate saved rules', () => {
  const owner = { id: 'mine', name: 'Owner rule', order: 1, enabled: true, issueType: 'any', conditions: [{ fact: 'request.editCount', op: 'atLeast', value: '3' }], team: 'X', reply: 'mine' };
  const edited = { ...sampleRules[0], reply: 'edited by the owner', order: 2 };
  withStore((store) => {
    const first = addSampleRules(store);
    assert.deepEqual(first.skipped.map((s) => s.id).sort(), ['sample-pod-expired', 'sample-vehicle-limit']);
    assert.deepEqual(store.all().find((r) => r.id === 'mine'), owner);
    assert.equal(store.all().find((r) => r.id === 'sample-pod-expired').reply, 'edited by the owner');
    const count = store.all().length;
    assert.equal(addSampleRules(store).added.length, 0);
    assert.equal(store.all().length, count);
  }, [owner, edited]);
});

test('mock identifiers are obviously invented', () => {
  for (const { customer, ticket } of mockScenarios(now)) {
    assert.match(customer.emiratesId, /^784000000000\d{3}$/);
    assert.match(customer.applicationNumber, /^PSMCD-000000\d{3}$/);
    for (const eid of ticket.match(/784\d{12}/g) ?? []) assert.match(eid, /^784000000000\d{3}$/);
  }
});
