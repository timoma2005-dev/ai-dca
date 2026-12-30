// 首页「场内走势」3月/半年/1年 日收盘溢价（原 services/etf-history/build_home_premium.py + cron 12:45/22:45，随服务器下线）。
// 原始收盘/净值缓存在 KV /__data/etf-history/home-premium-cache.json，每次只重抓最近 RECHECK 天；输出 /__data/etf-history/home-premium.json。
// 同一份数据也供 /api/market-collector/premium/{code}（换基对手方分析，原 market-collector 接口）使用。
import { handleDemoTeaserRoute, SWITCH_THRESHOLD } from '../cndata/demo/teaser.js';
import { fetchCollectorFundMetrics } from '../cndata/notify/collectorFundMetrics.js';

const DAYS = 400;
const RECHECK = 12;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124 Safari/537.36' };
const OUT = '/__data/etf-history/home-premium.json';
const CACHE = '/__data/etf-history/home-premium-cache.json';
export const FUNDS = [
  ['513100', '纳指ETF国泰', 'nasdaq-100'], ['159501', '纳指ETF嘉实', 'nasdaq-100'], ['159941', '纳指ETF广发', 'nasdaq-100'],
  ['159696', '纳指ETF易方达', 'nasdaq-100'], ['159659', '纳斯达克100ETF招商', 'nasdaq-100'], ['159632', '纳斯达克ETF华安', 'nasdaq-100'],
  ['513300', '纳斯达克ETF华夏', 'nasdaq-100'], ['513870', '纳指ETF富国', 'nasdaq-100'], ['513110', '纳指ETF华泰柏瑞', 'nasdaq-100'],
  ['159660', '纳指ETF汇添富', 'nasdaq-100'], ['513390', '纳指100ETF博时', 'nasdaq-100'], ['159513', '纳斯达克100ETF大成', 'nasdaq-100'],
  ['161130', '纳斯达克100LOF', 'nasdaq-100'],
  ['513500', '标普500ETF博时', 'sp500'], ['513650', '标普500ETF南方', 'sp500'], ['159612', '标普500ETF国泰', 'sp500'],
  ['159655', '标普500ETF华夏', 'sp500'], ['161125', '标普500LOF', 'sp500'],
  ['159577', '美国50ETF汇添富', 'us-50'], ['513850', '美国50ETF易方达', 'us-50'],
  ['159509', '纳指科技ETF景顺', 'nasdaq-tech'], ['161128', '标普信息科技LOF', 'nasdaq-tech'],
  ['563020', '红利低波ETF易方达', 'all'],
];
const GROUPS = [{ key: 'all', label: '全部' }, { key: 'nasdaq-100', label: '纳指 100' }, { key: 'sp500', label: '标普 500' },
  { key: 'us-50', label: '美国50' }, { key: 'nasdaq-tech', label: '美国科技' }];

const shDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);
const sym = (c) => (/^[56]/.test(c) ? 'sh' : 'sz') + c;

async function closes(code, from, to) {
  const s = sym(code);
  const r = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${s},day,${from},${to},40,`, { headers: UA });
  const j = await r.json();
  const rows = j?.data?.[s]?.day || j?.data?.[s]?.qfqday || [];
  return Object.fromEntries(rows.map((x) => [x[0], Number(x[2])]).filter((x) => x[1] > 0));
}
async function navs(code) {
  const r = await fetch(`https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?FCODE=${code}&IsShareNet=true&pageIndex=1&pagesize=20&deviceid=Wap&plat=Wap&product=EFund&version=2.0.0`, { headers: UA });
  const j = await r.json();
  return Object.fromEntries((j?.Datas || []).map((x) => [x.FSRQ, Number(x.DWJZ)]).filter((x) => x[1] > 0));
}

export async function updateHomePremium(env) {
  const end = shDay();
  const start = shDay(Date.now() - DAYS * 86400e3);
  const from = shDay(Date.now() - RECHECK * 86400e3);
  const raw = (await env.ASSETS.get(CACHE, { type: 'json' })) || {};
  const fails = [];
  await Promise.all(FUNDS.map(async ([code]) => {
    const c = raw[code] || (raw[code] = { close: {}, nav: {} });
    try {
      const [cl, nv] = await Promise.all([closes(code, from, end), navs(code)]);
      Object.assign(c.close, cl);
      Object.assign(c.nav, nv);
    } catch (e) { fails.push(`${code}:${e?.message || e}`); }
    for (const k of ['close', 'nav']) c[k] = Object.fromEntries(Object.entries(c[k]).filter(([d]) => d >= start));
  }));
  await env.ASSETS.put(CACHE, JSON.stringify(raw));
  const count = {};
  for (const [code] of FUNDS) for (const d of Object.keys(raw[code].close)) count[d] = (count[d] || 0) + 1;
  const half = Math.floor(FUNDS.length / 2);
  const dates = Object.keys(count).filter((d) => count[d] >= half).sort();
  while (dates.length && FUNDS.filter(([c]) => raw[c].nav[dates.at(-1)]).length < half) dates.pop();
  const funds = FUNDS.map(([code, name, groupKey]) => {
    const c = raw[code].close; const n = raw[code].nav;
    return {
      code, name, groupKey,
      prem: dates.map((d) => (c[d] && n[d] ? Math.round((c[d] / n[d] - 1) * 1e6) / 1e4 : null)),
      close: dates.map((d) => c[d] ?? null),
    };
  });
  const out = { schemaVersion: 1, generatedAt: new Date().toISOString(), start: dates[0] || null, end: dates.at(-1) || null, groups: GROUPS, dates, funds, note: '溢价=收盘价/同日单位净值-1；QDII 净值 T+1 公布' };
  await env.ASSETS.put(OUT, JSON.stringify(out));
  return { days: dates.length, start: out.start, end: out.end, fails };
}

// 初次导入（沙箱跑原 python 脚本生成的缓存目录合并而来）：POST body = {code:{close,nav}}
export async function importHomePremiumCache(env, body) {
  await env.ASSETS.put(CACHE, JSON.stringify(body));
  return updateHomePremium(env);
}

// GET /api/market-collector/premium/{code}?interval=1d&limit=180 → {symbol, interval, points:[{date, premiumPercent}]}
export async function premiumHistoryRoute(url, env) {
  const m = url.pathname.match(/^\/api\/market-collector\/premium\/(\d{6})$/);
  if (!m) return null;
  const headers = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'public, max-age=600' };
  const data = await env.ASSETS.get(OUT, { type: 'json' });
  const f = data?.funds?.find((x) => x.code === m[1]);
  if (!f) return new Response(JSON.stringify({ error: 'not_found', symbol: m[1] }), { status: 404, headers });
  const limit = Math.min(Math.max(Number(url.searchParams.get('limit')) || 180, 1), 400);
  const points = data.dates.map((date, i) => ({ date, premiumPercent: f.prem[i] })).filter((p) => Number.isFinite(p.premiumPercent)).slice(-limit);
  return new Response(JSON.stringify({ symbol: m[1], name: f.name, interval: '1d', source: 'close/nav daily', points }), { headers });
}

// /api/notify/demo-teaser/{radar,switch}：原来读纳指雷达（:8084，已下线）。改用 KV 日线溢价（switch-guide/ndx.json）+ 云端实时溢价，
// 拼出雷达形状 {date, etfs, bestPair, recentOpportunities} 与 premiumHistory，交给原 teaser 逻辑。
async function radarLike(env) {
  const data = await env.ASSETS.get('/__data/switch-guide/ndx.json', { type: 'json' });
  if (!data?.etfs?.length) throw new Error('switch-guide data missing');
  try {
    const live = await fetchCollectorFundMetrics(data.etfs.map((e) => e.code), { timeoutMs: 6000 });
    const today = shDay();
    for (const it of live.ok ? live.payload.items : []) {
      const e = data.etfs.find((x) => x.code === it.code);
      if (e && it.quality?.status === 'ok' && Number.isFinite(Number(it.premiumPercent)) && String(it.asOf).startsWith(today)) { e.premium = Number(it.premiumPercent); data.date = today; }
    }
  } catch { /* 用最近收盘口径 */ }
  const hist = data.premiumHistory || [];
  const daySpread = (p) => { const v = Object.values(p).map(Number).filter(Number.isFinite); return v.length >= 2 ? Math.max(...v) - Math.min(...v) : null; };
  const spreads = hist.map((d) => daySpread(d.premiums)).filter((v) => v !== null);
  const prem = data.etfs.map((e) => Number(e.premium)).filter(Number.isFinite);
  const spread = prem.length >= 2 ? +(Math.max(...prem) - Math.min(...prem)).toFixed(2) : null;
  const bestPair = spread === null ? {} : {
    spread,
    percentile: spreads.length ? Math.round((spreads.filter((s) => s <= spread).length / spreads.length) * 100) : null,
    historyDays: spreads.length,
  };
  const recentOpportunities = hist.slice(-30).map((d) => ({ date: d.date, spread: daySpread(d.premiums) }))
    .filter((r) => r.spread !== null && r.spread >= SWITCH_THRESHOLD).map((r) => ({ ...r, spread: +r.spread.toFixed(2) })).slice(-5).reverse();
  return { date: data.date, computedAt: data.computedAt, premiumSource: 'close/nav daily + live iopv', etfs: data.etfs, bestPair, recentOpportunities, premiumHistory: hist };
}

export async function demoTeaserRoute(request, url, env) {
  const name = url.pathname.split('/').pop();
  if (!['radar', 'switch'].includes(name)) return null;
  const fetchImpl = async (target) => {
    const d = await radarLike(env);
    const body = String(target).endsWith('/features') ? { data: d.premiumHistory } : { data: d };
    return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
  };
  const headers = Object.fromEntries(request.headers);
  const r = await handleDemoTeaserRoute(request.method, url, headers, { fetchImpl });
  if (!r) return null;
  return new Response(JSON.stringify(r.body), { status: r.status || 200, headers: { 'content-type': 'application/json; charset=utf-8', ...(r.headers || {}) } });
}
