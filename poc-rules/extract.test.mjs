// Fake local-model answers; all identifiers here are invented.
import { test, expect } from 'vitest';
import { extractionSchema, groundModelValues, readTicket } from './extract.mjs';
import { ollama, planLookups, triage } from './core.mjs';

const empty = { emiratesId: '', applicationId: '', podCardNumber: '', plateNumber: '', plateSource: '', plateColor: '', plateKind: '', about: [] };
const model = (answer) => async () => ({ ...empty, ...answer });
const pathTicket = 'Unable to connect to Abu Dhabi Police when adding a vehicle. /3.0/parkingPermits/adPolice/vehicle/platecombination?plateNumber=50001&plateSourceCode=1&plateColorCode=2&plateKindCode=3';
const codes = { plateSourceCode: { 'abu dhabi': '1' }, plateColorCode: {}, plateKindCode: { private: '3' } };
const technicalEntry = { id: 2, position: 1, issueType: 'Add or verify a vehicle', technical: true, resolution: 'AD Police connection failure', guidance: 'Escalate', team: 'TAMM / API technical team' };

test('a model value that is not in the ticket is dropped with the reason', async () => {
  const reading = await readTicket('Cannot add my car, plate number 50001.', model({ plateNumber: '50009', applicationId: 'PPOD-000000009', about: ['plateNumber'] }));
  expect(reading.ids.plateNumber).toBe('50001');
  expect(reading.ids.applicationId).toBe('');
  expect(reading.rejected).toEqual([
    { key: 'applicationId', value: 'PPOD-000000009', reason: 'not written in the ticket' },
    { key: 'plateNumber', value: '50009', reason: 'not written in the ticket' },
  ]);
});

test('when the model and the pattern disagree, the pattern wins and the UI says so', async () => {
  const reading = await readTicket('Plate number 50001 (the old car was 50002).', model({ plateNumber: '50002' }));
  expect(reading.ids.plateNumber).toBe('50001');
  expect(reading.found.find((f) => f.key === 'plateNumber').note).toBe('local AI read 50002; the ticket pattern wins');
});

test('model finds a plate number the patterns miss, grounded in the text', async () => {
  const reading = await readTicket('The car 50001 cannot be added, AD Police error.', model({ plateNumber: '50001', about: ['plateNumber'] }));
  expect(reading.ids.plateNumber).toBe('50001');
  expect(reading.found[0].from).toBe('local AI, found in the ticket');
  expect(reading.about).toEqual(['plateNumber']);
});

test('path form is a fast path and the model cross-checks it', async () => {
  const reading = await readTicket(pathTicket, model({ plateNumber: '50001', plateSource: '1' }));
  expect(reading.ids).toMatchObject({ plateNumber: '50001', plateSourceCode: '1', plateColorCode: '2', plateKindCode: '3' });
  expect(reading.found.find((f) => f.key === 'plateNumber')).toMatchObject({ from: 'AD Police URL path in the ticket', note: 'local AI agreed' });
});

test('model unavailable falls back to the patterns', async () => {
  const reading = await readTicket(pathTicket, async () => { throw new Error('down'); });
  expect(reading.model).toBe('unavailable, patterns only');
  expect(reading.ids.plateNumber).toBe('50001');
});

test('stated words map to codes only through the code table; the authority name is not a plate source', () => {
  const text = 'Unable to connect to Abu Dhabi Police. Abu Dhabi private plate 50001.';
  const grounded = groundModelValues({ ...empty, plateNumber: '50001', plateSource: 'Abu Dhabi', plateKind: 'private', plateColor: 'red' }, text, codes);
  expect(grounded.values.plateSourceCode).toEqual({ value: '1', word: 'abu dhabi' });
  expect(grounded.values.plateKindCode).toEqual({ value: '3', word: 'private' });
  expect(grounded.rejected).toEqual([{ key: 'plateColorCode', value: 'red', reason: 'not written in the ticket' }]);
  const authorityOnly = groundModelValues({ ...empty, plateSource: 'Abu Dhabi' }, 'Unable to connect to Abu Dhabi Police, plate 50001.', codes);
  expect(authorityOnly.rejected[0].reason).toBe('not written in the ticket');
  const unconfirmed = groundModelValues({ ...empty, plateKind: 'private' }, 'Private plate 50001.', { plateKindCode: {} });
  expect(unconfirmed.rejected[0].reason).toBe('no confirmed code for "private" in plate-codes.json');
});

test('digit codes must be written next to their label', () => {
  const grounded = groundModelValues({ ...empty, plateSource: '1', plateColor: '3' }, 'Plate 50001, source 1, waited 3 days.', codes);
  expect(grounded.values.plateSourceCode.value).toBe('1');
  expect(grounded.rejected).toEqual([{ key: 'plateColorCode', value: '3', reason: 'code not written next to its label in the ticket' }]);
});

test('two plates in the ticket: the model cannot pick one', async () => {
  const reading = await readTicket('Plate number 50001 or plate number 50009, source 1, colour 2, kind 3.', model({ plateNumber: '50009' }));
  expect(reading.ids.plateNumber).toBe('');
  expect(reading.rejected[0].reason).toBe('the ticket names more than one plate');
});

test('code plans the AD Police lookup from a plate or a vehicle question, never the model', () => {
  expect([...planLookups({ checks: [], ids: { plateNumber: '50001' } })]).toEqual([['vehicle', 'the ticket gives a plate number']]);
  expect([...planLookups({ checks: [], ids: {}, about: ['plateNumber'] })]).toEqual([['vehicle', 'the ticket is about a vehicle plate']]);
  expect([...planLookups({ checks: [], ids: {}, about: ['applicationId'] })]).toEqual([]);
});

test('plate number with missing parts: lookup not run, missing parts shown, ?', async () => {
  const reading = await readTicket('Cannot add the vehicle, plate number 50001.', model({ plateNumber: '50001', plateSource: 'Abu Dhabi', about: ['plateNumber'] }));
  let calls = 0;
  const result = await triage({ issueType: 'Add or verify a vehicle', entries: [technicalEntry], ids: reading.ids, about: reading.about,
    client: { vehicleRegistration: async () => { calls++; return { data: {} }; } } });
  expect(calls).toBe(0);
  expect(result.verification.status).toBe('?');
  expect(result.lookups[0].outcome).toContain('plate source code, plate color code, plate kind code');
});

test('extraction goes only to local Ollama with the strict schema', async () => {
  const sent = [];
  const fakeFetch = async (url, init) => { sent.push({ url, body: JSON.parse(init.body) }); return new Response(JSON.stringify({ message: { content: JSON.stringify(empty) } })); };
  await ollama(fakeFetch).extract(pathTicket);
  expect(sent).toHaveLength(1);
  expect(sent[0].url).toBe('http://127.0.0.1:11434/api/chat');
  expect(sent[0].body.format).toEqual(extractionSchema);
});
