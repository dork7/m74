import { test } from 'vitest';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createStore } from './store.mjs';

test('restores missing starters once and preserves the authored rule', () => {
  const dir = mkdtempSync(join(tmpdir(), 'm74-rules-'));
  try {
    const authored = { id: 'mine', name: 'My rule', order: 1, enabled: true, conditions: [{ fact: 'request.editCount', op: 'atLeast', value: '3' }] };
    writeFileSync(join(dir, 'rules.json'), JSON.stringify([authored]));
    const first = createStore(dir).all();
    assert.deepEqual(first.find(r => r.id === 'mine'), authored);
    assert.deepEqual(['r1', 'r2', 'r3', 'r4'].sort(), first.filter(r => r.id !== 'mine').map(r => r.id).sort());
    assert.ok(first.findIndex(r => r.id === 'r4') < first.findIndex(r => r.id === 'r3'));
    const snapshot = readFileSync(join(dir, 'rules.json'), 'utf8');
    createStore(dir);
    assert.equal(readFileSync(join(dir, 'rules.json'), 'utf8'), snapshot);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a fresh store checks the Special Medical Case rule before the generic renewal rule', async () => {
  const { evaluate } = await import('./engine.mjs');
  const dir = mkdtempSync(join(tmpdir(), 'm74-rules-'));
  try {
    const rules = createStore(dir).all();
    // Facts on which the generic "renewal too early" rule would also match.
    const facts = { 'request.serviceNameEn': 'Special Medical Case Parking Permit', 'permit.inActiveList': true, 'permit.isRenewable': 'false', 'permit.expiryDate': '2099-01-01' };
    const { match, results } = evaluate(rules, 'Renew permit', facts);
    assert.equal(match.ruleId, 'r4');
    assert.equal(results.find(r => r.ruleId === 'r3').status, 'matched');
    assert.match(match.reply, /apply for new special medical parking permit/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('a failed lookup leaves a rule unchecked instead of supplying a cause', async () => {
  const { evaluate } = await import('./engine.mjs');
  const { buildFacts } = await import('./facts.mjs');
  const { facts, sources } = buildFacts({ applicationId: 'PSMCD-000000000', records: [
    { name: 'Permit list (requester)', kind: 'landing', status: 'failed', raw: null },
    { name: 'Permit list (beneficiary)', kind: 'landing', status: 'ok', raw: { data: [] } },
  ] });
  assert.equal('permit.inActiveList' in facts, false);
  const rule = { id: 'q', order: 1, issueType: 'any', conditions: [{ fact: 'permit.inActiveList', op: 'isFalse' }], team: 'Q-Mobility' };
  assert.equal(evaluate([rule], 'any', facts, sources).results[0].status, 'could-not-check');
});
