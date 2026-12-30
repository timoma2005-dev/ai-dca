// 份额「历史」页签每日增量更新（原 services/etf-history/build_history.py + cron 09:45/12:30/22:30）。
// 只重算最近 RECHECK 个交易日：收盘（腾讯日 K）、净值（天天基金 FundMNHisNetList）、份额与额度（etf-shares worker）。
const CODES = ['159501', '159509', '159513', '159632', '159659', '159660', '159696', '159941', '513100', '513110', '513300', '513390', '513870'];
const RECHECK = 6;
const KEY = (x) => `/__data/etf-history/${x}.json`;
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124 Safari/537.36' };
const SUBSCRIBE_TEXT = { '允许申购': true, '允许申购和赎回': true, '允许申购,不允许赎回': true, '不允许申购': false, '不允许申购和赎回': false, '不允许申购,允许赎回': false };

const shDay = (ms = Date.now()) => new Date(ms + 8 * 3600e3).toISOString().slice(0, 10);

async function closes(code, from, to) {
  const sym = (code.startsWith('5') ? 'sh' : 'sz') + code;
  const r = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${sym},day,${from},${to},40,`, { headers: UA });
  const j = await r.json();
  const rows = j?.data?.[sym]?.day || j?.data?.[sym]?.qfqday || [];
  return Object.fromEntries(rows.map((x) => [x[0], Number(x[2])]).filter((x) => x[1] > 0));
}
async function navs(code) {
  const r = await fetch(`https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?FCODE=${code}&IsShareNet=true&pageIndex=1&pagesize=15&deviceid=Wap&plat=Wap&product=EFund&version=2.0.0`, { headers: UA });
  const j = await r.json();
  return Object.fromEntries((j?.Datas || []).map((x) => [x.FSRQ, Number(x.DWJZ)]).filter((x) => x[1] > 0));
}
async function etf(env, path) {
  const r = await env.SVC_ETF.fetch(new Request(`https://api.freebacktrack.tech/api${path}`));
  if (!r.ok) return null;
  return r.json().catch(() => null);
}
function limitOf(p) {
  if (!p || typeof p !== 'object') return null;
  const lim = (k, s) => ({ kind: p[k] || null, shares: p[s] });
  const net = lim('netSubscribeLimitKind', 'netSubscribeLimitShares');
  const tot = lim('totalSubscribeLimitKind', 'totalSubscribeLimitShares');
  const eff = net.kind === 'limited' ? net : tot;
  return {
    eff: eff.kind, effShares: eff.kind === 'limited' ? eff.shares : null,
    src: net.kind === 'limited' ? 'net' : 'total',
    tot: tot.kind === 'limited' ? tot.shares : null,
    net: net.kind === 'limited' ? net.shares : null,
    acctTot: p.accountTotalSubscribeLimitKind === 'limited' ? p.accountTotalSubscribeLimitShares : null,
    acctNet: p.accountNetSubscribeLimitKind === 'limited' ? p.accountNetSubscribeLimitShares : null,
    allow: typeof p.subscriptionAllowed === 'boolean' ? p.subscriptionAllowed : SUBSCRIBE_TEXT[(p.creationRedemption || '').trim()],
  };
}

export async function updateEtfHistory(env) {
  const today = shDay();
  const from = shDay(Date.now() - 20 * 86400e3);
  const stamp = new Date(Date.now() + 8 * 3600e3).toISOString().slice(0, 19) + '+08:00';
  const data = {};
  const cl = {};
  for (const c of CODES) {
    data[c] = await env.ASSETS.get(KEY(c), { type: 'json' });
    cl[c] = await closes(c, from, today).catch(() => ({}));
  }
  const cal = [...new Set(Object.values(cl).flatMap((x) => Object.keys(x)))].sort().filter((d) => d <= today);
  const days = cal.slice(-RECHECK);
  const shares = {};
  for (const d of days) {
    const j = await etf(env, `/etf-pcf-shares?date=${d}`).catch(() => null);
    if (j?.date === d) shares[d] = Object.fromEntries((j.records || []).filter((r) => r.shares != null).map((r) => [r.code, r.shares]));
  }
  const index = [];
  const report = {};
  for (const c of CODES) {
    const doc = data[c] || { version: 1, code: c, name: c, market: c.startsWith('5') ? 'SSE' : 'SZSE', premiumBasis: 'close/nav-1 (same day)', rows: [] };
    const rows = Object.fromEntries((doc.rows || []).map((r) => [r.d, r]));
    const nv = await navs(c).catch(() => ({}));
    for (const d of days) {
      const old = rows[d] || {};
      const r = { ...old, d };
      r.close = cl[c][d] ?? old.close ?? null;
      r.nav = nv[d] ?? old.nav ?? null;
      r.sh = shares[d]?.[c] ?? old.sh ?? null;
      const lim = limitOf(await etf(env, `/etf-pcf-limit?code=${c}&date=${d}`).catch(() => null));
      if (lim && lim.eff) Object.assign(r, lim);
      rows[d] = r;
    }
    const out = [];
    let prev = null;
    for (const d of Object.keys(rows).sort()) {
      const r = rows[d];
      r.prem = r.close && r.nav ? Math.round((r.close / r.nav - 1) * 1e5) / 1e3 : null;
      r.dsh = prev && r.sh != null && prev.sh != null ? r.sh - prev.sh : null;
      r.dprem = prev && r.prem != null && prev.prem != null ? Math.round((r.prem - prev.prem) * 1e3) / 1e3 : null;
      out.push(r);
      prev = r;
    }
    Object.assign(doc, { generatedAt: stamp, start: out[0]?.d || null, end: out.at(-1)?.d || null, rows: out });
    await env.ASSETS.put(KEY(c), JSON.stringify(doc));
    const gaps = Object.fromEntries(['sh', 'close', 'nav', 'eff'].map((k) => [k, out.filter((r) => r[k] == null).length]));
    index.push({ code: c, name: doc.name, rows: out.length, end: doc.end, gaps });
    report[c] = { end: doc.end, gaps };
  }
  await env.ASSETS.put(KEY('index'), JSON.stringify({ version: 1, generatedAt: stamp, funds: index }));
  return { days, report };
}
