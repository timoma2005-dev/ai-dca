import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { fileURLToPath } from 'node:url';

registerHooks({
  load(url, context, nextLoad) {
    if (url.endsWith('/hongli/embed.html')) {
      const html = readFileSync(fileURLToPath(url), 'utf8');
      return { format: 'module', shortCircuit: true, source: `export default ${JSON.stringify(html)};` };
    }
    return nextLoad(url, context);
  },
});
const { collectHongli, hongli, mergeIndexSeries, updateHongli } = await import('../deploy/cf-edge/src/hongli.js');

function makeEnv(authStatus = 200, initial = null) {
  let stored = initial;
  let assetReads = 0;
  let kvWrites = 0;
  const checks = [];
  const env = {
    AUTH: {
      idFromName(name) { assert.equal(name, 'main'); return name; },
      get() { return { fetch: async (request) => {
        checks.push(request);
        return new Response(null, { status: authStatus });
      } }; },
    },
    ASSETS: {
      async get(key) { assert.equal(key, '/__data/hongli/data.json'); assetReads++; return stored; },
      async put(key, value) { assert.equal(key, '/__data/hongli/data.json'); kvWrites++; stored = JSON.parse(value); },
    },
  };
  return { env, checks, get reads() { return assetReads; }, get writes() { return kvWrites; }, get stored() { return stored; } };
}

const url = (route, init) => new Request('https://fast.freebacktrack.tech/api/hongli/' + route, init);

test('CSI merge replaces only valid index closes and preserves history', () => {
  assert.deepEqual(mergeIndexSeries([['20261223', 10]], [
    { indexCode: 'H20269', tradeDate: '20261223', close: 11 },
    { indexCode: 'H20955', tradeDate: '20261224', close: 12 },
    { indexCode: 'H20269', tradeDate: '20261224', close: 13 },
    { indexCode: 'H20269', tradeDate: '20261225', close: -1 },
    { indexCode: 'H20269', tradeDate: 'bad', close: 19 },
  ], 'H20269'), [['20261223', 11], ['20261224', 13]]);
});

test('daily collection requests all three CSI indices from their latest stored dates', async () => {
  const base = { indices: {
    first: { code: 'H20269', series: [['20261223', 10]] },
    second: { code: 'H20955', series: [['20261224', 20]] },
    third: { code: '931446', series: [['20261225', 30]] },
  } };
  const calls = [];
  const data = await collectHongli(base, async (address) => {
    const u = new URL(address);
    calls.push(u.searchParams);
    return Response.json({ code: '200', data: [{ indexCode: u.searchParams.get('indexCode'), tradeDate: '20261229', close: 99 }] });
  }, new Date('2026-12-30T02:00:00Z'));
  assert.deepEqual(calls.map((x) => x.get('startDate')), ['20261216', '20261217', '20261218']);
  assert.deepEqual(calls.map((x) => x.get('endDate')), ['20261230', '20261230', '20261230']);
  assert.deepEqual(Object.values(data.indices).map((x) => x.series.at(-1)), Array(3).fill(null).map(() => ['20261229', 99]));
});

test('all dashboard paths require AuthDO permission before accessing data or HTML', async () => {
  for (const status of [401, 403]) {
    const ctx = makeEnv(status);
    for (const [route, init] of [['embed'], ['data.json'], ['refresh', { method: 'POST', headers: { origin: 'https://fast.freebacktrack.tech' } }]]) {
      const response = await hongli(url(route, init), ctx.env);
      assert.equal(response.status, status);
      assert.equal(response.headers.get('cache-control'), 'private, no-store');
    }
    assert.equal(ctx.reads, 0);
    assert.equal(ctx.writes, 0);
    assert.equal(ctx.checks.length, 3);
    for (const check of ctx.checks) assert.equal(new URL(check.url).searchParams.get('perm'), 'api:hongli');
  }
});

test('refresh rejects a cross-origin cookie request before touching auth or KV', async () => {
  const ctx = makeEnv();
  const response = await hongli(url('refresh', { method: 'POST', headers: { origin: 'https://other.example', cookie: 'aidca_session=test' } }), ctx.env);
  assert.equal(response.status, 403);
  assert.equal(ctx.checks.length, 0);
  assert.equal(ctx.reads, 0);
});

test('auth backend failure fails closed and never reads data', async () => {
  const ctx = makeEnv(503);
  assert.equal((await hongli(url('data.json'), ctx.env)).status, 503);
  assert.equal(ctx.reads, 0);
});

test('private HTML and seed are never placed in public static assets', () => {
  assert.equal(existsSync(new URL('../public/hongli/index.html', import.meta.url)), false);
  assert.equal(existsSync(new URL('../public/hongli/data.json', import.meta.url)), false);
  assert.equal(existsSync(new URL('../public/hongli/static/vendor/echarts.min.js', import.meta.url)), true);
});

test('authorized HTML is private; data falls back to the private bundled seed', async () => {
  const ctx = makeEnv();
  const embed = await hongli(url('embed', { headers: { cookie: 'aidca_session=test' } }), ctx.env);
  assert.equal(embed.status, 200);
  assert.equal(embed.headers.get('cache-control'), 'private, no-store');
  assert.equal(embed.headers.get('content-security-policy'), "frame-ancestors 'self'");
  assert.equal(ctx.checks[0].headers.get('cookie'), 'aidca_session=test');
  const data = await hongli(url('data.json'), ctx.env);
  assert.equal(data.status, 200);
  assert.equal((await data.json()).indices['hongli-dibo'].code, 'H20269');
});

test('failed refresh cannot overwrite last good KV data', async () => {
  const ctx = makeEnv();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('failed', { status: 503 });
  try {
    const response = await hongli(url('refresh', { method: 'POST', headers: { origin: 'https://fast.freebacktrack.tech' } }), ctx.env);
    assert.equal(response.status, 502);
    assert.equal(ctx.writes, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
  await assert.rejects(updateHongli(ctx.env, async () => new Response('failed', { status: 503 })), /CSI/);
  assert.equal(ctx.writes, 0);
});
