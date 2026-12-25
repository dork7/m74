// Rules portal Staging / Production switch: GET/POST /api/environment, results that record which
// environment answered, separate tokens and separate learned fields. Two fake ZHO servers on 127.0.0.1
// stand in for staging and production; invented identifiers only.
import { createServer } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';

const applicationId = 'PPSED-123456789';
const ticket = `Please check ${applicationId}`;

/** A fake ZHO that answers getAuthToken and getParkingPermitRequest, recording every request. */
function fakeZho(name) {
  const requests = [];
  let tokens = 0;
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    requests.push({ path: url.pathname, method: req.method, authHeader: req.headers.authheader ?? null });
    res.writeHead(200, { 'content-type': 'application/json' });
    if (url.pathname.endsWith('/getAuthToken')) return res.end(JSON.stringify({ token: `${name}-token-${++tokens}` }));
    if (url.pathname.endsWith('/getParkingPermitRequest')) return res.end(JSON.stringify({ success: true, data: { zhoApplicationId: applicationId, [`${name}OnlyField`]: 'yes' } }));
    return res.end(JSON.stringify({ success: true, data: [] }));
  });
  return { server, requests, listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port))) };
}

const staging = fakeZho('staging'), production = fakeZho('production');
let base, portal, envDir, dataDir, productionPort;
const settings = (port, user) => `TAMM_BASE_URL=http://127.0.0.1:${port}/zho\nTAMM_USERNAME=${user}\nTAMM_PASSWORD=secret\n`;
const call = async (method, path, body) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  return { status: res.status, body: await res.json() };
};
const switchTo = (environment, confirm) => call('POST', '/api/environment', { environment, confirm });

beforeAll(async () => {
  envDir = mkdtempSync(join(tmpdir(), 'rules-portal-env-'));
  dataDir = mkdtempSync(join(tmpdir(), 'rules-portal-data-'));
  let stagingPort;
  [stagingPort, productionPort] = await Promise.all([staging.listen(), production.listen()]);
  writeFileSync(join(envDir, '.env.staging'), settings(stagingPort, 'stage'));
  vi.stubEnv('RULES_PORTAL_ENV_DIR', envDir);
  vi.stubEnv('RULES_PORTAL_DATA_DIR', dataDir);
  vi.stubEnv('RULES_PORTAL_MOCK', '0');
  vi.stubEnv('RULES_PORTAL_ENV', '');
  vi.stubEnv('TAMM_ENV', '');
  ({ server: portal } = await import('./server.mjs'));
  await new Promise((resolve) => portal.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${portal.address().port}`;
});

afterAll(async () => {
  await Promise.all([portal, staging.server, production.server].map((s) => new Promise((resolve) => s.close(resolve))));
  vi.unstubAllEnvs();
  rmSync(envDir, { recursive: true, force: true });
  rmSync(dataDir, { recursive: true, force: true });
});

describe('Staging / Production switch', () => {
  test('starts on staging and records staging on every check', async () => {
    const state = await call('GET', '/api/environment');
    expect(state.body).toMatchObject({ environment: 'staging', mock: false, answeredBy: 'staging', message: null, environments: { staging: { configured: true }, production: { configured: false } } });
    const check = await call('POST', '/api/check', { ticket });
    expect(check.body.environment).toBe('staging');
    expect(check.body.lookups[0]).toMatchObject({ status: 'ok' });
    expect(production.requests).toHaveLength(0);
  });

  test('refuses production without confirmation, and unknown environments', async () => {
    expect((await switchTo('production')).status).toBe(400);
    expect((await switchTo('qa', true)).status).toBe(400);
    expect((await call('GET', '/api/environment')).body.environment).toBe('staging');
  });

  test('says production settings are missing when production is chosen but not configured', async () => {
    const state = await switchTo('production', true);
    expect(state.body).toMatchObject({ environment: 'production', answeredBy: 'production' });
    expect(state.body.message).toMatch(/^Production settings missing: fill \.env\.production/);
    const check = await call('POST', '/api/check', { ticket });
    expect(check.body.environment).toBe('production');
    expect(check.body.lookups[0]).toMatchObject({ status: 'failed', errorCode: 'production-not-configured' });
    expect(staging.requests.filter((r) => r.path.endsWith('/getParkingPermitRequest'))).toHaveLength(1);
  });

  test('uses production once .env.production is filled, with its own token and learned fields', async () => {
    writeFileSync(join(envDir, '.env.production'), settings(productionPort, 'prod'));
    const state = await call('GET', '/api/environment');
    expect(state.body).toMatchObject({ environment: 'production', message: null, environments: { production: { configured: true } } });
    const check = await call('POST', '/api/check', { ticket });
    expect(check.body.environment).toBe('production');
    expect(check.body.facts['request.productionOnlyField']).toBe('yes');
    const run = await call('POST', '/api/apis/run', { api: 'request', input: { applicationNumber: applicationId } });
    expect(run.body).toMatchObject({ environment: 'production', mode: 'real' });

    await switchTo('staging');
    await call('POST', '/api/check', { ticket });
    const lookups = (zho) => zho.requests.filter((r) => !r.path.endsWith('/getAuthToken'));
    for (const r of lookups(staging)) expect(r.authHeader).toMatch(/^staging-token-/);
    for (const r of lookups(production)) expect(r.authHeader).toMatch(/^production-token-/);
    expect(staging.requests.filter((r) => r.path.endsWith('/getAuthToken'))).toHaveLength(1);
    expect(production.requests.filter((r) => r.path.endsWith('/getAuthToken'))).toHaveLength(1);
    expect(new Set([...staging.requests, ...production.requests].map((r) => r.method))).toEqual(new Set(['GET']));

    const catalog = (dir) => JSON.parse(readFileSync(join(dir, 'catalog.json'), 'utf8')).map((f) => f.fact);
    expect(catalog(join(dataDir, 'production'))).toContain('request.productionOnlyField');
    expect(catalog(join(dataDir, 'production'))).not.toContain('request.stagingOnlyField');
    expect(catalog(dataDir)).toContain('request.stagingOnlyField');
    expect(catalog(dataDir)).not.toContain('request.productionOnlyField');
  });

  test('mock data overrides both environments', async () => {
    await switchTo('production', true);
    await call('POST', '/api/mode', { mode: 'mock' });
    const before = production.requests.length;
    const state = await call('GET', '/api/environment');
    expect(state.body).toMatchObject({ environment: 'production', mock: true, answeredBy: 'mock' });
    const check = await call('POST', '/api/check', { ticket });
    expect(check.body).toMatchObject({ mode: 'mock', environment: 'mock' });
    expect(production.requests.length).toBe(before);
    expect(existsSync(join(dataDir, 'mock', 'catalog.json'))).toBe(true);
    await call('POST', '/api/mode', { mode: 'real' });
    await switchTo('staging');
  });
});
