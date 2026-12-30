import { buildSwitchGuide } from '../cndata/demo/teaser.js';
import { POOLS } from './rotatorDo.js';
import { fetchCollectorFundMetrics } from '../cndata/notify/collectorFundMetrics.js';

// 换基引导「平时谁贵谁便宜」（切换方案新版）：原来 NDX 池读纳指雷达（:8084，已下线）、标普池读服务器每晚生成的 json，迁 CF 后两者都没了。
// 这里每天按日线口径重建：溢价 = 腾讯日 K 收盘 / 天天基金单位净值 - 1（%），近 260 个交易日，存 KV /__data/switch-guide/{pool}.json，
// 形状同旧雷达 {date, computedAt, etfs:[{code,name,premium}], premiumHistory:[{date,premiums}]}；「今天」优先用云端 collector 的实时 IOPV 溢价。
const DAYS = 260;
const UA = { 'User-Agent': 'Mozilla/5.0' };
const KEY = (pool) => `/__data/switch-guide/${pool}.json`;
const sym = (c) => (/^[569]/.test(c) ? 'sh' : 'sz') + c;
const niceName = (n) => n.replace(/^纳100ETF/, '纳指100ETF').replace(/^标普500ETF/, '标普500ETF');

async function closes(code) {
  const s = sym(code);
  const r = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${s},day,,,${DAYS + 20},`, { headers: UA });
  const d = await r.json();
  const rows = d?.data?.[s]?.day || d?.data?.[s]?.qfqday || [];
  return Object.fromEntries(rows.filter((x) => Number(x[2]) > 0).map((x) => [x[0], Number(x[2])]));
}
async function navs(code) {
  const r = await fetch(`https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?FCODE=${code}&IsShareNet=true&pageIndex=1&pagesize=${DAYS + 20}&deviceid=Wap&plat=Wap&product=EFund&version=2.0.0`, { headers: UA });
  const d = await r.json();
  return Object.fromEntries((d?.Datas || []).filter((x) => Number(x.DWJZ) > 0).map((x) => [x.FSRQ, Number(x.DWJZ)]));
}

export async function buildGuideData(env, pool) {
  const funds = POOLS[pool];
  const per = {};
  for (const code of Object.keys(funds)) {
    const [c, n] = await Promise.all([closes(code), navs(code)]);
    per[code] = Object.fromEntries(Object.keys(c).filter((d) => n[d]).map((d) => [d, Math.round((c[d] / n[d] - 1) * 1e4) / 100]));
  }
  const dates = [...new Set(Object.values(per).flatMap((m) => Object.keys(m)))].sort().slice(-DAYS);
  const premiumHistory = dates.map((date) => ({ date, premiums: Object.fromEntries(Object.keys(funds).filter((c) => per[c][date] !== undefined).map((c) => [c, per[c][date]])) }))
    .filter((r) => Object.keys(r.premiums).length >= 2);
  // QDII 净值晚一天才齐：统计用到「全部有值」的最后一天为止，今天的值取每只自己最新一天
  const n = Object.keys(funds).length;
  while (premiumHistory.length && Object.keys(premiumHistory.at(-1).premiums).length < n) premiumHistory.pop();
  const last = premiumHistory.at(-1);
  const latest = (code) => { const ds = Object.keys(per[code]).sort(); return ds.length ? per[code][ds.at(-1)] : null; };
  const data = {
    date: last?.date || '', computedAt: new Date().toISOString(), pool,
    etfs: Object.entries(funds).map(([code, name]) => ({ code, name: niceName(name), premium: latest(code) })).filter((e) => e.premium !== null),
    premiumHistory,
  };
  await env.ASSETS.put(KEY(pool), JSON.stringify(data));
  return { pool, days: premiumHistory.length, last: data.date, etfs: data.etfs.length };
}

export async function updateSwitchGuides(env) {
  return [await buildGuideData(env, 'ndx'), await buildGuideData(env, 'sp500')];
}

// GET /api/notify/switch/guide[?pool=sp500]：先问 AuthDO（api:fund-switch），再用 KV 日线 + 实时溢价算统计。
export async function switchGuideRoute(request, url, env) {
  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const ch = new Headers();
  for (const k of ['authorization', 'cookie']) if (request.headers.get(k)) ch.set(k, request.headers.get(k));
  const admin = env.ADMIN_TOKEN && request.headers.get('x-admin-token') === env.ADMIN_TOKEN;
  const check = admin ? { ok: true } : await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:fund-switch', url.origin), { headers: ch }));
  if (!check.ok) return new Response(await check.text(), { status: check.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const pool = url.searchParams.get('pool') === 'sp500' ? 'sp500' : 'ndx';
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, max-age=300' };
  const data = await env.ASSETS.get(KEY(pool), { type: 'json' });
  if (!data) return new Response(JSON.stringify({ ok: false, code: 'GUIDE_UNAVAILABLE', error: '溢价数据暂不可用' }), { status: 503, headers });
  try {
    const live = await fetchCollectorFundMetrics(data.etfs.map((e) => e.code), { timeoutMs: 6000 });
    const today = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 10);
    for (const it of live.ok ? live.payload.items : []) {
      const e = data.etfs.find((x) => x.code === it.code);
      if (e && it.quality?.status === 'ok' && Number.isFinite(Number(it.premiumPercent)) && String(it.asOf).startsWith(today)) e.premium = Number(it.premiumPercent);
    }
  } catch { /* 实时溢价拿不到就用最近收盘口径 */ }
  const guide = buildSwitchGuide(data, null);
  if (!guide) return new Response(JSON.stringify({ ok: false, code: 'GUIDE_UNAVAILABLE', error: '溢价数据暂不可用' }), { status: 503, headers });
  return new Response(JSON.stringify({ ok: true, data: pool === 'sp500' ? { ...guide, pool } : guide }), { headers });
}
