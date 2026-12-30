import EMBED_HTML from './hongli/embed.html';
import ECHARTS_JS from './pullback/echarts.min.js.txt';

// 红利低波年线看板（adminHongli，仅超级管理员，权限 api:hongli）。原服务器 /opt/ai-dca-hongli 已丢失，2026-12-30 搬到 edge。
// GET /api/hongli/embed、/api/hongli/data.json、/api/hongli/status、/api/hongli/static/vendor/echarts.min.js；POST /api/hongli/refresh。
// 数据：KV ASSETS /__data/hongli/data.json（{updatedAt, indices:{key:{code,name,fullName,isTotalReturn,series:[[yyyymmdd, close]]}}}）。
// 采集：中证指数 perf 接口，每次取最近 120 天并入历史；cron 工作日北京 19:05。回测在前端算。
const KEY = '/__data/hongli/data.json';
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const ymd = (ts) => new Date(ts + 8 * 3600e3).toISOString().slice(0, 10).replace(/-/g, '');

export async function refreshHongli(env) {
  const cur = await env.ASSETS.get(KEY, { type: 'json' });
  if (!cur?.indices) throw new Error('KV 中没有基础数据');
  const end = ymd(Date.now());
  const start = ymd(Date.now() - 120 * 86400e3);
  const out = {};
  for (const [key, idx] of Object.entries(cur.indices)) {
    const res = await fetch(`https://www.csindex.com.cn/csindex-home/perf/index-perf?indexCode=${idx.code}&startDate=${start}&endDate=${end}`, { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://www.csindex.com.cn/' } });
    if (!res.ok) throw new Error(`${idx.code} HTTP ${res.status}`);
    const d = await res.json();
    const rows = (d?.data || []).filter((r) => r?.tradeDate && Number.isFinite(Number(r.close))).map((r) => [String(r.tradeDate), Number(r.close)]);
    if (!rows.length) throw new Error(`${idx.code} 无数据`);
    const map = new Map(idx.series);
    for (const [dt, c] of rows) map.set(dt, c);
    idx.series = [...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1));
    out[key] = { added: rows.length, last: idx.series[idx.series.length - 1] };
  }
  cur.updatedAt = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19).replace('T', ' ');
  await env.ASSETS.put(KEY, JSON.stringify(cur));
  return { ok: true, updatedAt: cur.updatedAt, indices: out };
}

export async function hongli(request, url, env) {
  // echarts 是公开库，不鉴权（免得 iframe 里脚本单独失败）
  if (url.pathname === '/api/hongli/static/vendor/echarts.min.js') return new Response(ECHARTS_JS, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const ch = new Headers();
  for (const k of ['authorization', 'cookie']) if (request.headers.get(k)) ch.set(k, request.headers.get(k));
  const admin = env.ADMIN_TOKEN && request.headers.get('x-admin-token') === env.ADMIN_TOKEN;
  const check = admin ? { ok: true } : await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:hongli', url.origin), { headers: ch }));
  if (!check.ok) return new Response(await check.text(), { status: check.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const path = url.pathname.replace(/^\/api\/hongli/, '').replace(/\/$/, '');
  if (request.method === 'POST' && path === '/refresh') {
    try { return json(await refreshHongli(env)); } catch (e) { return json({ ok: false, error: String(e?.message || e) }, 502); }
  }
  if (!['GET', 'HEAD'].includes(request.method)) return json({ ok: false, error: 'method not allowed' }, 405);
  if (path === '/embed') return new Response(EMBED_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
  if (path === '/data.json' || path === '/data/index_data.json') {
    const body = await env.ASSETS.get(KEY, { type: 'arrayBuffer' });
    return body ? new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } }) : json({ ok: false, error: '数据尚未采集' }, 404);
  }
  if (path === '/status') {
    const d = await env.ASSETS.get(KEY, { type: 'json' });
    if (!d) return json({ ok: false, hasData: false });
    const indices = Object.fromEntries(Object.entries(d.indices || {}).map(([k, v]) => [k, { code: v.code, rows: v.series.length, first: v.series[0]?.[0], last: v.series.at(-1)?.[0], close: v.series.at(-1)?.[1] }]));
    return json({ ok: true, hasData: true, updatedAt: d.updatedAt, indices });
  }
  return json({ ok: false, error: 'not found' }, 404);
}
