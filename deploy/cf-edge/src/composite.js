// 日内轮动「收盘合成分 / 实盘表现」（原服务器 close_composite.py，15:02 / 15:40 跑；分钟库 m1store 与历史记录随服务器丢失）。
// 合成分 = 四项在池内排名（-1 最便宜 ~ +1 最贵）的等权平均：
//   dev    当天 10:31 起相对位置（对数价减池内中位）的收盘值减它当天的中位
//   tail60 相对位置 14:00 -> 15:00 的变化
//   prem20 收盘价 / T-2 单位净值 的溢价，减它自己前 20 天均值
//   rel5d  近 5 个交易日（含今天）相对池内中位的涨幅之和
// 分钟线改用东方财富 trends2（ndays=5，可补最近 5 个交易日），日 K 腾讯，净值天天基金。
const UA = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/124 Safari/537.36' };
const secid = (c) => (/^[56]/.test(c) ? '1.' : '0.') + c;
const sym = (c) => (/^[56]/.test(c) ? 'sh' : 'sz') + c;
export const COMP_CFG = {
  ndx: { trackTh: 15, startHold: '159660', backtest: { test_comp: [11.1, 69], test_dev: [5.1, 56], train_comp: [6.2, 65], train_dev: [2.3, 62] } },
  sp500: { trackTh: 15, startHold: '513650', backtest: {} },
};
const COMM = 0.5;

function median(xs) {
  const s = xs.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!s.length) return NaN;
  const n = s.length;
  return n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2;
}
function nanmean(xs) {
  const v = xs.filter((x) => Number.isFinite(x));
  return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN;
}
const rnd = (v, n = 1) => (Number.isFinite(v) ? Math.round(v * 10 ** n) / 10 ** n : null);

// 最近 5 个交易日分钟线：{ 'YYYY-MM-DD': { '0931': close, ... } }，只要有量的分钟
async function minuteBars(code) {
  const u = `https://push2his.eastmoney.com/api/qt/stock/trends2/get?secid=${secid(code)}&fields1=f1,f2,f8&fields2=f51,f53,f56&ndays=5&iscr=0&ut=fa5fd1943c7b386f172d6893dbfba10b`;
  for (let i = 0; i < 3; i++) {
    try {
      const j = await (await fetch(u, { headers: UA })).json();
      const out = {};
      for (const s of j?.data?.trends || []) {
        const [ts, close, vol] = s.split(',');
        if (!(Number(vol) > 0) || !(Number(close) > 0)) continue;
        const [d, hm] = ts.split(' ');
        (out[d] ||= {})[hm.replace(':', '')] = Number(close);
      }
      return out;
    } catch { /* retry */ }
    await new Promise((r) => setTimeout(r, 400 * (i + 1)));
  }
  // 东方财富不通时退到腾讯 m1（只有最近 320 根，够当天）
  try {
    const s = sym(code);
    const j = await (await fetch(`https://ifzq.gtimg.cn/appstock/app/kline/mkline?param=${s},m1,,320`, { headers: UA })).json();
    const out = {};
    for (const b of j?.data?.[s]?.m1 || []) {
      const ts = String(b[0]);
      if (!(Number(b[5]) > 0) || !(Number(b[2]) > 0)) continue;
      (out[`${ts.slice(0, 4)}-${ts.slice(4, 6)}-${ts.slice(6, 8)}`] ||= {})[ts.slice(8, 12)] = Number(b[2]);
    }
    return out;
  } catch { return {}; }
}
async function dailyCloses(code) {
  const s = sym(code);
  const j = await (await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${s},day,,,80,`, { headers: UA })).json();
  const rows = j?.data?.[s]?.day || j?.data?.[s]?.qfqday || [];
  return Object.fromEntries(rows.filter((x) => Number(x[2]) > 0).map((x) => [x[0], Number(x[2])]));
}
async function navs(code) {
  const j = await (await fetch(`https://fundmobapi.eastmoney.com/FundMNewApi/FundMNHisNetList?FCODE=${code}&IsShareNet=true&pageIndex=1&pagesize=60&deviceid=Wap&plat=Wap&product=EFund&version=2.0.0`, { headers: UA })).json();
  return Object.fromEntries((j?.Datas || []).filter((x) => Number(x.DWJZ) > 0).map((x) => [x.FSRQ, Number(x.DWJZ)]));
}

function ranks(pool, vals) {
  const ok = pool.filter((c) => Number.isFinite(vals[c]));
  const out = {};
  if (ok.length < 3) return out;
  ok.sort((a, b) => vals[a] - vals[b]).forEach((c, i) => { out[c] = (2 * i) / (ok.length - 1) - 1; });
  return out;
}

// 拉一次原始数据，供同一批的几天共用
export async function fetchCompositeInputs(pool) {
  const per = [];
  for (const c of pool) {
    const [m, d, n] = await Promise.all([minuteBars(c), dailyCloses(c).catch(() => ({})), navs(c).catch(() => ({}))]);
    per.push([c, { m, d, n }]);
  }
  return Object.fromEntries(per);
}

export function computeComposite(pool, names, day, inp) {
  const today = Object.fromEntries(pool.map((c) => [c, inp[c]?.m?.[day] || {}]));
  const have = pool.filter((c) => today[c]['1500']);
  if (have.length < Math.max(3, Math.ceil(pool.length * 0.8))) return null;
  const closes = {};
  for (const c of pool) for (const [d, v] of Object.entries(inp[c]?.d || {})) if (d < day) (closes[d] ||= {})[c] = v;
  closes[day] = Object.fromEntries(have.map((c) => [c, today[c]['1500']]));
  const days = Object.keys(closes).filter((d) => d <= day).sort();
  // 当天相对位置曲线（前向填充）
  const mins = [...new Set(pool.flatMap((c) => Object.keys(today[c])))].sort();
  const last = {}; const R = [];
  for (const m of mins) {
    for (const c of pool) if (today[c][m]) last[c] = Math.log(today[c][m]) * 1e4;
    const med = median(Object.values(last));
    R.push([m, Object.fromEntries(Object.entries(last).map(([c, v]) => [c, v - med]))]);
  }
  const dev = {}; const tail60 = {};
  const endr = R.at(-1)[1];
  const at1400 = R.filter(([m]) => m <= '1400');
  for (const c of pool) {
    const seg = R.filter(([m, r]) => m >= '1031' && r[c] !== undefined).map(([, r]) => r[c]);
    if (endr[c] !== undefined && seg.length >= 3) dev[c] = endr[c] - median(seg);
    if (endr[c] !== undefined && at1400.length && at1400.at(-1)[1][c] !== undefined) tail60[c] = endr[c] - at1400.at(-1)[1][c];
  }
  const rel = {};
  for (let i = 1; i < days.length; i++) {
    const a = closes[days[i - 1]]; const b = closes[days[i]];
    const r = Object.fromEntries(pool.filter((c) => a[c] && b[c]).map((c) => [c, (Math.log(b[c]) - Math.log(a[c])) * 1e4]));
    const m = median(Object.values(r));
    rel[days[i]] = Object.fromEntries(Object.entries(r).map(([c, v]) => [c, v - m]));
  }
  const k = days.length - 1;
  const rel5d = {};
  if (k >= 5) for (const c of pool) { let s = 0; for (let j = k - 4; j <= k; j++) s += rel[days[j]]?.[c] || 0; rel5d[c] = s; }
  const prem = (j, c) => {
    if (j < 2) return NaN;
    const n = inp[c]?.n?.[days[j - 2]]; const p = closes[days[j]]?.[c];
    return n && p ? (p / n - 1) * 1e4 : NaN;
  };
  const prem20 = {};
  if (k >= 21) for (const c of pool) {
    const p = prem(k, c); const base = nanmean(Array.from({ length: 20 }, (_, i) => prem(k - 20 + i, c)));
    if (Number.isFinite(p) && Number.isFinite(base)) prem20[c] = p - base;
  }
  const rk = [ranks(pool, dev), ranks(pool, tail60), ranks(pool, prem20), ranks(pool, rel5d)];
  const comp = {};
  for (const c of pool) { const v = rk.filter((r) => r[c] !== undefined).map((r) => r[c]); if (v.length >= 2) comp[c] = v.reduce((a, b) => a + b, 0) / v.length; }
  const order = Object.keys(comp).sort((a, b) => comp[a] - comp[b]);
  const codes = Object.fromEntries(pool.map((c) => [c, {
    name: names[c], close: closes[day][c] ?? null, dev: rnd(dev[c]), tail60: rnd(tail60[c]), prem20: rnd(prem20[c]), rel5d: rnd(rel5d[c]),
    comp: rnd(comp[c], 3), rank: comp[c] !== undefined ? order.indexOf(c) + 1 : null,
  }]));
  return { day, at: Date.now() / 1000, src: 'em-trends2', nav_day: k >= 2 ? days[k - 2] : null, codes };
}

export function compositePerf(pool, recs, cfg) {
  const start = recs[0]?.day || null;
  const days = [];
  for (let i = 0; i + 1 < recs.length; i++) {
    const ca = recs[i].codes; const cb = recs[i + 1].codes;
    const ret = {};
    for (const c of pool) if (ca[c]?.close && cb[c]?.close) ret[c] = (Math.log(cb[c].close) - Math.log(ca[c].close)) * 1e4;
    const med = median(Object.values(ret));
    const comps = Object.keys(ret).filter((c) => ca[c].comp !== null);
    const devs = Object.keys(ret).filter((c) => ca[c].dev !== null);
    if (!comps.length || !devs.length) continue;
    const cp = comps.reduce((a, b) => (ca[b].comp < ca[a].comp ? b : a));
    const dp = devs.reduce((a, b) => (ca[b].dev < ca[a].dev ? b : a));
    days.push({ day: recs[i].day, next: recs[i + 1].day, comp_pick: cp, comp_rel: rnd(ret[cp] - med), dev_pick: dp, dev_rel: rnd(ret[dp] - med) });
  }
  const tracks = {};
  const hold0 = pool.includes(cfg.startHold) ? cfg.startHold : pool[0];
  for (const mode of ['dev', 'comp']) {
    let held = hold0; let sh = null; let n = 0; const log = []; let ew0 = null;
    for (const r of recs) {
      const cs = r.codes;
      const px = Object.fromEntries(pool.filter((c) => cs[c]?.close).map((c) => [c, cs[c].close]));
      if (sh === null) {
        if (!px[held]) break;
        sh = 1 / px[held]; ew0 = px;
      } else {
        const d = Object.fromEntries(pool.filter((c) => cs[c]?.dev !== null && cs[c]?.dev !== undefined).map((c) => [c, cs[c].dev]));
        if (d[held] !== undefined) {
          let cand = Object.keys(d).filter((c) => c !== held && d[held] - d[c] >= cfg.trackTh && px[c]);
          if (mode === 'comp') cand = cand.filter((c) => cs[c].comp !== null);
          if (cand.length) {
            const key = mode === 'dev' ? (c) => d[c] : (c) => cs[c].comp;
            const tgt = cand.reduce((a, b) => (key(b) < key(a) ? b : a));
            sh = (sh * px[held] * (1 - COMM / 1e4) ** 2) / px[tgt];
            log.push({ day: r.day, from: held, to: tgt, gap: rnd(d[held] - d[tgt]) });
            held = tgt; n++;
          }
        }
      }
      const ew = nanmean(Object.keys(px).filter((c) => ew0[c]).map((c) => px[c] / ew0[c]));
      tracks[mode] = {
        held, switches: n, value: rnd(sh * px[held], 5), vs_ew: rnd((sh * px[held]) / ew, 5),
        vs_start: px[hold0] ? rnd((sh * px[held]) / (px[hold0] / ew0[hold0]), 5) : null, last_day: r.day, log: log.slice(-30),
      };
    }
  }
  const agg = (k) => { const v = days.map((d) => d[k]).filter(Number.isFinite); return { n: v.length, avg: v.length ? rnd(v.reduce((a, b) => a + b, 0) / v.length) : null, win: v.length ? Math.round((100 * v.filter((x) => x > 0).length) / v.length) : null }; };
  return {
    start, track_th: cfg.trackTh, start_hold: hold0, updated_at: Date.now() / 1000,
    comp: agg('comp_rel'), dev: agg('dev_rel'), days: days.slice(-120), tracks, today: recs.at(-1) || null, backtest: cfg.backtest,
    note: '12-29 服务器宕机，旧实盘记录丢失；CF 版从可补回的最近几个交易日重新记',
  };
}
