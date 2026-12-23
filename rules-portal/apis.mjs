// The APIs the rules portal can call, and how one API's response maps onto rule facts.
import { findPermits } from '../poc-rules/tamm-client.mjs';
import { buildFacts, flatten, normalizeDate, unwrap } from './facts.mjs';
import { mask } from './lookups.mjs';

export const apis = [
  { id: 'request', name: 'Permit request', endpoint: 'getParkingPermitRequest', prefix: 'request',
    description: 'The permit application: service, dates, status, vehicles and the Q-Mobility (ITC) reference.',
    inputs: [{ key: 'applicationNumber', label: 'Application number', placeholder: 'PPSED-123456789' }],
    derived: [] },
  { id: 'landing', name: 'Permit list', endpoint: 'parkingPermitLandingPage', prefix: 'permit',
    description: "A person's active permits (TAMM lists only active ones), with renew/edit flags and expiry.",
    inputs: [{ key: 'emiratesId', label: 'Emirates ID', placeholder: '784XXXXXXXXXXXX' },
      { key: 'applicationNumber', label: 'Application number (optional, to test permit.inActiveList)', placeholder: 'PPSED-123456789', optional: true }],
    derived: ['permit.inActiveList', 'permit.count'] },
  { id: 'pod', name: 'PoD details', endpoint: 'getPODDetails', prefix: 'pod',
    description: 'People of Determination card for an Emirates ID: card number and expiry.',
    inputs: [{ key: 'emiratesId', label: 'Emirates ID', placeholder: '784XXXXXXXXXXXX' }],
    derived: [] },
  { id: 'vehicle', name: 'AD Police vehicle', endpoint: 'ADPolice/vehicle/platecombination', prefix: 'vehicle',
    description: 'Abu Dhabi Police vehicle registration for a plate. On code 412 the other plate categories are probed.',
    inputs: [{ key: 'plateNumber', label: 'Plate number' }, { key: 'plateSourceCode', label: 'Source', placeholder: '1' },
      { key: 'plateColorCode', label: 'Colour / category', placeholder: '1' }, { key: 'plateKindCode', label: 'Kind', placeholder: '1' }],
    derived: ['vehicle.found', 'vehicle.errorCode', 'vehicle.foundUnderOtherCategory'] },
];
export const apiById = new Map(apis.map((a) => [a.id, a]));

/** Which API a fact comes from, by its prefix (lookup.<name>.status facts by the call name). */
export function apiOfFact(fact) {
  const head = String(fact).split('.')[0];
  const byPrefix = apis.find((a) => a.prefix === head);
  if (byPrefix) return byPrefix.id;
  if (head === 'lookup') return apis.find((a) => String(fact).slice(7).startsWith(a.name))?.id ?? null;
  return null;
}

/** Facts from one API run. The permit list without an application number describes its first entry. */
export function runFacts(apiId, records, input = {}) {
  const applicationId = input.applicationNumber ? String(input.applicationNumber).trim().toUpperCase() : undefined;
  const built = buildFacts({ applicationId, records });
  if (apiId === 'landing' && !applicationId) {
    const call = records.find((r) => r.kind === 'landing' && r.status === 'ok');
    const first = call && findPermits(unwrap(call.raw))[0];
    if (first) flatten(first, 'permit', built.facts, call.name, built.sources);
  }
  return built;
}

/** Where in the raw response each fact prefix starts (objects found by identity). */
function factRoots(record) {
  if (record.status !== 'ok' || record.raw == null) return [];
  const data = unwrap(record.raw);
  if (record.kind === 'request') return findPermits(data).slice(0, 1).map((node) => ({ node, prefix: 'request' }));
  if (record.kind === 'landing') return findPermits(data).map((node) => ({ node, prefix: 'permit' }));
  if (record.kind === 'pod') return [{ node: data, prefix: 'pod' }];
  if (record.kind === 'vehicle') return [{ node: data, prefix: 'vehicle' }];
  return [];
}

/**
 * The response as a tree of nodes {key, fact, type, value, masked, children}. Leaf values are masked;
 * `fact` is the rule fact path the field feeds, or null when it feeds none.
 */
export function responseTree(record) {
  const roots = factRoots(record);
  const walk = (raw, key, fact) => {
    const root = roots.find((r) => r.node === raw);
    const here = root ? root.prefix : fact;
    if (raw !== null && typeof raw === 'object') {
      const entries = Array.isArray(raw) ? raw.map((v, i) => [String(i), v]) : Object.entries(raw);
      return { key, fact: here, type: Array.isArray(raw) ? 'array' : 'object', children: entries.map(([k, v]) => walk(v, k, here ? `${here}.${k}` : null)) };
    }
    const shown = mask(raw, key);
    return { key, fact: here, type: leafType(raw), value: shown, masked: shown !== raw };
  };
  return walk(record.raw ?? null, '(response)', null);
}

export function leafType(value) {
  if (value === null || value === undefined || value === '') return 'empty';
  if (typeof value === 'boolean' || value === 'true' || value === 'false') return 'boolean';
  if (typeof value === 'number') return 'number';
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(String(normalizeDate(value)).slice(0, 10)) && /\d{2}/.test(value)) return 'date';
  return 'text';
}
