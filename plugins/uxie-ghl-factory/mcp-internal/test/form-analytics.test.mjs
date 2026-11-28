// get_form_analytics reads the builder's Analytics tab routes with the query the API accepts (W9 forms.analytics.tab, 2026-11-28).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { TOOLS, makeGatewayFactory } from '../core/tools.mjs';
import { makeGateway } from '../core/gateway.mjs';
import { tempDir } from './_tmp.mjs';

const tool = TOOLS.find((t) => t.name === 'get_form_analytics');
const fake = (responses = {}) => {
  const seen = [];
  const deps = { state: {}, makeGw: () => ({ call: async (method, path) => {
    seen.push({ method, path });
    const p = path.split('?')[0];
    return responses[p] ?? { ok: true, status: 200, json: p === '/forms/graph/data' ? { xAxis: ['2026-11-27'], yAxis: [3] } : { count: 3 } };
  } }) };
  return { seen, deps };
};

test('both routes are GETs with medium=form, mediumId and eventType; formId, type and unique are never sent', async () => {
  const { seen, deps } = fake();
  const r = await tool.handler({ locationId: 'LOC', formId: 'F1', fromDate: '2026-11-01', toDate: '2026-11-27' }, deps);
  assert.equal(r.ok, true);
  assert.deepEqual(seen.map((s) => [s.method, s.path.split('?')[0]]), [['GET', '/forms/stats/count'], ['GET', '/forms/graph/data']]);
  for (const s of seen) {
    const q = Object.fromEntries(new URL(`http://x${s.path}`).searchParams);
    assert.deepEqual(q, { locationId: 'LOC', medium: 'form', mediumId: 'F1', fromDate: '2026-11-01', toDate: '2026-11-27', eventType: 'page_view' });
  }
  assert.deepEqual(r.data.count, { count: 3 });
  assert.deepEqual(r.data.graph, { xAxis: ['2026-11-27'], yAxis: [3] });
});

test('include picks one route; eventType view passes through', async () => {
  const { seen, deps } = fake();
  const r = await tool.handler({ locationId: 'LOC', formId: 'F1', fromDate: 'a', toDate: 'b', eventType: 'view', include: 'graph' }, deps);
  assert.equal(r.ok, true);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path.split('?')[0], '/forms/graph/data');
  assert.equal(new URL(`http://x${seen[0].path}`).searchParams.get('eventType'), 'view');
  assert.equal(r.data.count, undefined);
});

test('a 422 from the API is returned as a failure, not data', async () => {
  const { deps } = fake({ '/forms/stats/count': { ok: false, status: 422, json: { message: ['eventType must be a string'] } } });
  const r = await tool.handler({ locationId: 'LOC', formId: 'F1', fromDate: 'a', toDate: 'b' }, deps);
  assert.equal(r.ok, false);
});

test('eventType is page_view or view only', () => {
  const shape = tool.inputSchema.shape ?? tool.inputSchema._def?.shape?.();
  assert.throws(() => shape.eventType.parse('submission'));
});

// bl-1413: the fake gateway above never saw the host, so the tool shipped pointing at backend. This runs the REAL gateway over a fake fetch.
test('both requests reach the services host with the bearer and token-id headers (real gateway, fake fetch)', async () => {
  const dir = tempDir('form-analytics-');
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const exp = Math.floor(Date.now() / 1000) + 3600;
  const jwt = `eyJhbGciOiJIUzI1NiJ9.${b64({ authClassId: 'u-1', exp })}.sig`;
  const tokenId = `eyJhbGciOiJIUzI1NiJ9.${b64({ iss: 'securetoken.google.com/highlevel-backend', role: 'admin', type: 'agency', exp })}.sig`;
  const tokenFile = join(dir, 'tok.txt');
  writeFileSync(tokenFile, `Bearer ${jwt}\ntoken-id: ${tokenId}\n`);
  const seen = [];
  const fetchImpl = async (url, init) => { seen.push({ url: new URL(url), headers: init.headers, method: init.method }); return new Response(JSON.stringify({ count: 1, xAxis: [], yAxis: [] }), { status: 200 }); };
  const state = { tokenFile, allowedLocations: ['LOC'] };
  const deps = { state, makeGw: makeGatewayFactory({ state, gatewayImpl: (o) => makeGateway({ ...o, fetchImpl, throttleMs: 0, jitterMs: 0 }) }) };
  const r = await tool.handler({ locationId: 'LOC', formId: 'F1', fromDate: 'a', toDate: 'b' }, deps);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(seen.map((s) => [s.method, s.url.host, s.url.pathname]), [['GET', 'services.leadconnectorhq.com', '/forms/stats/count'], ['GET', 'services.leadconnectorhq.com', '/forms/graph/data']]);
  for (const s of seen) { assert.ok(s.headers.authorization); assert.ok(s.headers['token-id']); }
});
