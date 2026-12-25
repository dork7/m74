// Plate numbers here are invented.
import { test, expect } from 'vitest';
import { findPlate } from './plate.mjs';
import { identifiers, mergeIds, triage } from './core.mjs';

const plate = { plateNumber: '50001', plateSourceCode: '1', plateColorCode: '2', plateKindCode: '3' };
const connectionTicket = 'Adding a vehicle shows an error that it is unable to connect to Abu Dhabi Police.\n' +
  '/3.0/parkingPermits/adPolice/vehicle/platecombination?plateNumber=50001&plateSourceCode=1&plateColorCode=2&plateKindCode=3';
const vehicleCheck = { id: 1, position: 1, issueType: 'Add or verify a vehicle', technical: false, lookup: 'vehicle', field: 'plateNumber', operator: 'not found', expected: '', team: 'Reply to the customer directly', guidance: 'Ask for the registration card.' };
const technicalEntry = { id: 2, position: 2, issueType: 'Add or verify a vehicle', technical: true, resolution: 'AD Police connection failure', guidance: 'Escalate the AD Police connection', team: 'TAMM / API technical team' };

/** A fake client that counts vehicle lookups and answers with `answer` (a value, or a function that throws). */
function fakeClient(answer) {
  const client = { vehicleCalls: [], async vehicleRegistration(query) {
    client.vehicleCalls.push(query);
    return typeof answer === 'function' ? answer() : answer;
  } };
  return client;
}
const tammError = (code) => () => { throw Object.assign(new Error(code), { code }); };
const run = (issue, client, entries = [vehicleCheck, technicalEntry]) =>
  triage({ issueType: 'Add or verify a vehicle', entries, ids: identifiers(issue), client, issue });

test('path form: reads all four parts in any order, case-insensitive on adPolice', () => {
  for (const issue of [connectionTicket,
    'https://tamm.example.test/ADPolice/vehicle/platecombination?plateKindCode=3&PLATECOLORCODE=2&plateNumber=50001&plateSourceCode=1.']) {
    const found = findPlate(issue);
    expect(found.form).toBe('path');
    expect(found.query).toEqual(plate);
  }
});

test('conflicting query values make the plate ambiguous and prevent a lookup', async () => {
  const issue = connectionTicket.replace('plateNumber=50001', 'plateNumber=50001&plateNumber=50009');
  expect(findPlate(issue)).toMatchObject({ form: 'path', query: null, values: {}, problem: 'ambiguous' });
  const client = fakeClient({ data: {} });
  await run(issue, client);
  expect(client.vehicleCalls).toHaveLength(0);
});

test('conflicting aliases invalidate the ticket even alongside a complete path', () => {
  const issue = connectionTicket.replace('plateColorCode=2', 'plateColorCode=4&PLATECOLOURCODE=2');
  expect(findPlate(issue + '\n' + connectionTicket)).toMatchObject({ query: null, problem: 'ambiguous' });
});

test('repeated query values agree after decoding and trimming', () => {
  expect(findPlate(connectionTicket + '&plateNumber=50001&plateColourCode=%202%20').query).toEqual(plate);
});

test('wording form: labelled plate parts are read when each is stated once', () => {
  const found = findPlate('Plate number 50001, plate source 1, colour code: 2, plate kind 3. Cannot add the car.');
  expect(found.form).toBe('wording');
  expect(found.query).toEqual(plate);
});

test('JSON or key: value plate fields are read', () => {
  expect(findPlate('Vehicle: {"plateNumber": "50001", "plateSourceCode": 1, "plateColorCode": 2, "plateKindCode": 3}').query).toEqual(plate);
  expect(findPlate('plateNumber: 50001\nplateSourceCode: 1\nplateColorCode: 2\nplateKindCode: 3').form).toBe('fields');
});

test('ambiguous or bare numbers give no plate', () => {
  expect(findPlate('Plate number 50001 or plate number 50009, source 1, color 2, kind 3').query).toBeNull();
  expect(findPlate('Plate number 50001 or plate number 50009, source 1, color 2, kind 3').problem).toBe('ambiguous');
  expect(identifiers('Application number 123456789, call 0500000000').plateNumber).toBe('');
});

test('incomplete or invalid plate keeps the valid parts and names the missing ones', () => {
  const found = findPlate('/adPolice/vehicle/platecombination?plateNumber=50001&plateSourceCode=1&plateColorCode=12345');
  expect(found.query).toBeNull();
  expect(found.problem).toBe('incomplete');
  expect(found.values).toEqual({ plateNumber: '50001', plateSourceCode: '1' });
  expect(found.missing).toEqual(['plateColorCode', 'plateKindCode']);
});

test('lookup error the customer reports is confirmed, and the lookup runs once', async () => {
  const client = fakeClient(tammError('upstream-error'));
  const result = await run(connectionTicket, client);
  expect(client.vehicleCalls).toEqual([plate]);
  expect(result.outcome).toBe('technical');
  expect(result.trace[0]).toMatchObject({ status: '?', reason: 'Lookup failed: upstream-error' });
  expect(result.verification.status).toBe('✔');
  expect(result.verification.text).toContain('upstream-error');
  expect(result.lookups).toEqual([{ lookup: 'vehicle', label: 'AD Police vehicle lookup', why: 'playbook check vehicle.plateNumber; the ticket gives a plate number', ran: true, outcome: 'Failed: upstream-error' }]);
});

test('lookup verifies a technical ticket even when no playbook check uses it', async () => {
  const client = fakeClient(tammError('timeout'));
  const result = await run(connectionTicket, client, [technicalEntry]);
  expect(client.vehicleCalls).toHaveLength(1);
  expect(result.verification.status).toBe('✔');
});

test('vehicle found means the connection error is not reproduced', async () => {
  const client = fakeClient({ data: { plateNumber: '50001', registrationStatus: 'Active', expiryDate: '2027/01/01' } });
  const result = await run(connectionTicket, client);
  expect(client.vehicleCalls).toHaveLength(1);
  expect(result.outcome).toBe('technical');
  expect(result.trace[0].status).toBe('✘');
  expect(result.verification.status).toBe('✘');
  expect(result.verification.text).toContain('registration status Active');
  expect(result.lookups[0].outcome).toBe('Answered: vehicle found, registration status Active');
});

test('vehicle not found is the data cause, not a connection error', async () => {
  const client = fakeClient(tammError('not-found'));
  const result = await run(connectionTicket, client);
  expect(client.vehicleCalls).toHaveLength(1);
  expect(result.outcome).toBe('cause');
  expect(result.team).toBe('Reply to the customer directly');
  expect(result.verification.status).toBe('✘');
});

test('incomplete plate skips the lookup and shows ?', async () => {
  const client = fakeClient({ data: {} });
  const result = await run('Unable to connect to Abu Dhabi Police for plate number 50001.', client);
  expect(client.vehicleCalls).toHaveLength(0);
  expect(result.trace[0].status).toBe('?');
  expect(result.verification.status).toBe('?');
  expect(result.verification.text).toContain('plate source code');
  expect(result.lookups[0]).toMatchObject({ lookup: 'vehicle', ran: false });
});

test('own-side failures cannot confirm the cause', async () => {
  const result = await run(connectionTicket, fakeClient(tammError('not-configured')));
  expect(result.verification.status).toBe('?');
});

test('tickets with nothing about vehicles skip the AD Police lookup', async () => {
  const client = fakeClient({ data: {} });
  const result = await run('The document page is blank.', client, [technicalEntry]);
  expect(client.vehicleCalls).toHaveLength(0);
  expect(result.verification).toBeNull();
  expect(result.lookups).toEqual([]);
});

test('empty form fields keep the plate found in the ticket; typed values win', () => {
  const typed = { emiratesId: '', plateNumber: ' ', plateSourceCode: '', plateColorCode: '7', plateKindCode: '', extra: 'x' };
  const ids = mergeIds(identifiers(connectionTicket), typed);
  expect(ids).toEqual({ emiratesId: '', applicationId: '', ...plate, plateColorCode: '7' });
});

test('service envelope: success false with "not registered" is a vehicle not found', async () => {
  const client = fakeClient({ success: false, status: 'error', data: {}, error: { code: 412, descEn: 'Vehicle not found. This vehicle is not registered.' } });
  const result = await run(connectionTicket, client);
  expect(result.outcome).toBe('cause');
  expect(result.cause).toBe('vehicle plate number: not found');
  expect(result.lookups[0].outcome).toBe('Answered: no record found');
  expect(result.verification.status).toBe('✘');
});

test('service envelope: any other success false is an upstream failure, without the upstream text', async () => {
  const client = fakeClient({ success: false, status: 'error', data: {}, error: { code: 500, descEn: 'Unable to connect to the provider (invented detail)' } });
  const result = await run(connectionTicket, client);
  expect(result.outcome).toBe('technical');
  expect(result.verification.status).toBe('✔');
  expect(JSON.stringify(result)).not.toContain('invented detail');
});
