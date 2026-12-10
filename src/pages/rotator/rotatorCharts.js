// 日内轮动图表的纯计算：溢价偏离条形图 + 换车收益曲线。

const SHORT_NAME_RE = /纳斯达克100|纳斯达克|纳指100|纳指|纳100|标普500|标普|ETF|QDII|LOF/g;

export function shortName(name, code = '') {
  const s = String(name || '').replace(SHORT_NAME_RE, '').trim();
  return s || String(name || code || '');
}

// dev_bps 是「现价相对今天基准价」的收益 bp，基准价 = IOPV × (1 + 基准溢价)
export function basePrice(row) {
  const iopv = Number(row?.iopv);
  const base = Number(row?.base_bps);
  if (!(iopv > 0) || row?.base_bps === null || row?.base_bps === undefined || !Number.isFinite(base)) return null;
  return iopv * (1 + base / 1e4);
}

// 今天涨跌（%）：后端给的 chg_pct，没有就用现价/昨收自己算
export function chgPct(row) {
  const v = row?.chg_pct;
  if (v !== null && v !== undefined && Number.isFinite(Number(v))) return Number(v);
  const px = Number(row?.price);
  const prev = Number(row?.prev_close);
  return px > 0 && prev > 0 ? Math.round((px / prev - 1) * 10000) / 100 : null;
}

// 没有偏离时（盘前、10:30 基准还没出来、进程没跑）只列现价、涨跌和实时溢价：
// 有溢价的按溢价从低到高，停牌的排最后，其余按涨跌从低到高
export function quoteRows(quotes) {
  const num = (v) => (v !== null && v !== undefined && Number.isFinite(Number(v)) ? Number(v) : null);
  const key = (r) => [r.halted ? 2 : r.prem === null ? 1 : 0, r.prem ?? r.chg ?? Infinity];
  return (quotes || [])
    .filter((q) => q && Number(q.price) > 0)
    .map((q) => ({ code: q.code, name: shortName(q.name, q.code), price: Number(q.price), chg: chgPct(q), time: q.quote_time || '', prem: q.halted ? null : num(q.prem_pct), halted: !!q.halted }))
    .sort((a, b) => { const [ka, va] = key(a); const [kb, vb] = key(b); return ka - kb || va - vb; });
}

// 10:30 前的溢价参考：在交易的几只里溢价最低的那只，以及每只持仓比它高多少（百分点）
export function premSummary(rows, holdings) {
  const live = rows.filter((r) => !r.halted && r.prem !== null);
  if (live.length < 2) return null;
  const low = live.reduce((a, b) => (b.prem < a.prem ? b : a));
  const held = rows.filter((r) => holdings.includes(r.code)).map((r) => ({
    code: r.code, name: r.name, halted: r.halted, self: r.code === low.code,
    gap: r.halted || r.prem === null ? null : Math.round((r.prem - low.prem) * 100) / 100
  }));
  return { low, count: live.length, halted: rows.filter((r) => r.halted).length, held };
}

export function deviationBars(rows) {
  const list = (rows || []).filter((r) => r && Number.isFinite(Number(r.dev_bps)) && r.dev_bps !== null);
  const maxAbs = list.reduce((m, r) => Math.max(m, Math.abs(Number(r.dev_bps))), 0) || 1;
  return list
    .map((r) => ({
      code: r.code,
      name: shortName(r.name, r.code),
      price: r.price,
      basePx: basePrice(r),
      dev: Number(r.dev_bps),
      chg: chgPct(r),
      ratio: Math.abs(Number(r.dev_bps)) / maxAbs
    }))
    .sort((a, b) => a.dev - b.dev);
}

// A 股连续交易分钟轴：09:30 = 0，11:30 = 120，13:00 也是 120（午休压掉），15:00 = 240
export function tradingMinute(ts) {
  const d = new Date(ts * 1000);
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'
  }).formatToParts(d);
  const get = (t) => Number(parts.find((p) => p.type === t)?.value || 0);
  const m = get('hour') * 60 + get('minute') + get('second') / 60;
  if (m <= 690) return Math.max(0, m - 570);
  if (m < 780) return 120;
  return Math.min(240, 120 + (m - 780));
}

export function minuteLabel(x) {
  const v = Number(x);
  if (!Number.isFinite(v)) return '';
  const m = v <= 120 ? 570 + v : 780 + (v - 120);
  const hh = Math.floor(m / 60);
  const mm = Math.floor(m % 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// 'YYYY-MM-DD' + 'HH:MM[:SS]'（上海时间）-> 秒
export function shanghaiTs(day, time) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(day || '')) || !/^\d{1,2}:\d{2}(:\d{2})?$/.test(String(time || ''))) return null;
  const [h, m, s = '0'] = String(time).split(':');
  const ms = Date.parse(`${day}T${h.padStart(2, '0')}:${m}:${s.padStart(2, '0')}+08:00`);
  return Number.isFinite(ms) ? ms / 1000 : null;
}

export function defaultBuyShares(sellShares, sellPx, buyPx) {
  const n = Number(sellShares) * Number(sellPx) / Number(buyPx);
  if (!Number.isFinite(n) || n <= 0) return 0;
  return Math.floor(n / 100) * 100;
}

/**
 * 换车（卖 A 买 B）相对「拿着 A 不换」多赚多少元。
 * v(t) = 买入份额·B(t) + 找零 − 卖出份额·A(t) − 双边佣金；找零 = 卖出额 − 买入额。
 * seriesA/seriesB: [[ts, px], ...] 按时间升序。
 */
export function switchPnlSeries({ seriesA, seriesB, switchTs, sellPx, sellShares, buyPx, buyShares, commBps = 0 }) {
  const sp = Number(sellPx);
  const bp = Number(buyPx);
  const ns = Number(sellShares);
  const nb = Number(buyShares);
  if (!(sp > 0 && bp > 0 && ns > 0 && nb > 0) || !Number.isFinite(switchTs)) return null;
  const a = Array.isArray(seriesA) ? seriesA : [];
  const b = Array.isArray(seriesB) ? seriesB : [];
  const cash = ns * sp - nb * bp;
  const fees = (ns * sp + nb * bp) * Number(commBps || 0) / 1e4;
  const stamps = [...new Set([...a, ...b].map((p) => p[0]).filter((t) => t >= switchTs))].sort((x, y) => x - y);
  let ia = 0;
  let ib = 0;
  let pa = null;
  let pb = null;
  const points = [];
  for (const t of stamps) {
    while (ia < a.length && a[ia][0] <= t) pa = a[ia++][1];
    while (ib < b.length && b[ib][0] <= t) pb = b[ib++][1];
    if (pa === null || pb === null) continue;
    const v = nb * pb + cash - ns * pa - fees;
    points.push({ ts: t, x: tradingMinute(t), v: Math.round(v * 100) / 100, pa, pb });
  }
  if (!points.length) {
    // 盘后按收盘价换：之后当天没有行情，就按换车时的最后价格记一个点
    const pa0 = priceAt(a, switchTs);
    const pb0 = priceAt(b, switchTs);
    if (pa0 !== null && pb0 !== null) {
      const v = nb * pb0 + cash - ns * pa0 - fees;
      points.push({ ts: switchTs, x: tradingMinute(switchTs), v: Math.round(v * 100) / 100, pa: pa0, pb: pb0 });
    }
  }
  if (!points.length) return { points, min: null, max: null, last: null, cash, fees };
  let min = points[0];
  let max = points[0];
  for (const p of points) {
    if (p.v < min.v) min = p;
    if (p.v > max.v) max = p;
  }
  return { points, min, max, last: points[points.length - 1], cash, fees };
}

// 序列里 ts 时刻（含）之前最后一个价格；ts 早于序列开头 5 分钟以内时取第一个价格
export function priceAt(series, ts) {
  const list = series || [];
  let px = null;
  for (const p of list) {
    if (p[0] > ts) break;
    px = p[1];
  }
  if (px === null && list.length && list[0][0] - ts <= 300) px = list[0][1];
  return px;
}

/**
 * 一天多次换车：从 startCode × startShares 出发，按时间依次「卖出 sellCode（默认当前主持仓）sellShares 份（默认全部）→ 买入 buyCode」。
 * 支持分块 / 部分换（同时拿着几只），盘后（15:00 后）按收盘价成交的换车记在收盘那一点。
 * switches: [{ ts, buyCode, sellCode?, sellShares?, sellPx?, buyPx?, buyShares? }]，价格留空按该时刻行情价，买入份额留空按可用资金折整百。
 * 返回两条线（相对第一次换车时的市值）：mine = 我（换了 N 次），base = 一直拿 startCode；
 * 以及每一次换车的明细（含「这一次比不换多赚多少」的单次曲线）。
 */
/**
 * 截至现在：那天换完之后一直拿着到现在（按现价算），和那天一直拿 startCode 到现在比。
 * nowPx: { code: price }；缺任何一只的现价就返回 null。分红不计。
 */
export function pnlToNow(result, nowPx) {
  if (!result || result.error || !result.legs?.length) return null;
  const px = (c) => (Number(nowPx?.[c]) > 0 ? Number(nowPx[c]) : null);
  let val = result.endCash || 0;
  for (const [c, n] of Object.entries(result.endHold || {})) {
    if (px(c) === null) return null;
    val += n * px(c);
  }
  if (px(result.startCode) === null) return null;
  const mine = Math.round((val - result.v0) * 100) / 100;
  const base = Math.round((result.startShares * px(result.startCode) - result.v0) * 100) / 100;
  const legs = result.legs.map((l) => (px(l.from) === null || px(l.to) === null ? null
    : Math.round((l.buyShares * px(l.to) + l.sellShares * l.sellPx - l.buyShares * l.buyPx - l.sellShares * px(l.from) - l.fees) * 100) / 100));
  return { mine, base, diff: Math.round((mine - base) * 100) / 100, legs };
}

/**
 * 截至现在的曲线：那天每次换车时刻 → 那天收盘 → 之后每个交易日收盘 → 现在。
 * dailyByCode: { code: [['YYYY-MM-DD', close], ...] }（那天之后）；nowPx/nowAt 现价和时间（'MM-DD HH:MM:SS'）。
 * 点：{ i, label, tick, mine, base, up, down, n? }，n = 第几次换车。
 */
export function toNowSeries(result, day, dailyByCode, nowPx, nowAt = '') {
  if (!result || result.error || !result.points?.length || !result.legs?.length) return [];
  const md = (d) => String(d).slice(5, 10);
  const pts = [];
  const add = (p) => {
    const mine = Math.round(p.mine * 100) / 100;
    const base = Math.round(p.base * 100) / 100;
    pts.push({ ...p, i: pts.length, mine, base, up: [base, Math.max(base, mine)], down: [Math.min(base, mine), base] });
  };
  const last = result.points[result.points.length - 1];
  for (const l of result.legs) {
    const at = result.points.find((p) => p.ts >= l.ts) || last;
    const after = l.x >= 240;
    add({ label: `${md(day)} ${after ? '盘后' : minuteLabel(l.x)} ${CIRCLED_N(l.n)}`, tick: md(day), mine: after ? last.mine : at.mine, base: after ? last.base : at.base, n: l.n });
  }
  if (!(result.legs[result.legs.length - 1].x >= 240)) add({ label: `${md(day)} 收盘`, tick: md(day), mine: last.mine, base: last.base });
  const value = (px) => {
    let val = result.endCash || 0;
    for (const [c, n] of Object.entries(result.endHold || {})) {
      if (!(px[c] > 0)) return null;
      val += n * px[c];
    }
    if (!(px[result.startCode] > 0)) return null;
    return { mine: val - result.v0, base: result.startShares * px[result.startCode] - result.v0 };
  };
  const byDate = {};
  for (const [c, rows] of Object.entries(dailyByCode || {})) {
    for (const [d, px] of rows || []) (byDate[d] ||= {})[c] = Number(px);
  }
  const dates = Object.keys(byDate).filter((d) => d > day).sort();
  for (const d of dates) {
    const v = value(byDate[d]);
    if (v) add({ label: `${md(d)} 收盘`, tick: md(d), ...v });
  }
  const nowDay = String(nowAt).slice(0, 5);
  const v = nowPx ? value(Object.fromEntries(Object.entries(nowPx).map(([c, x]) => [c, Number(x)]))) : null;
  if (v && !(nowDay && pts.length && pts[pts.length - 1].tick === nowDay && /收盘/.test(pts[pts.length - 1].label) && dates.includes(`${day.slice(0, 4)}-${nowDay}`))) {
    add({ label: `${nowAt ? nowAt.slice(0, 11) : ''} 现在`.trim(), tick: nowDay || '现在', ...v, now: true });
  }
  return pts;
}

const CIRCLED_N = (n) => '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳'[n - 1] || `(${n})`;

// 5 秒价在买一/卖一之间来回跳，画曲线前按分钟取均价（点落在该分钟最后一笔的时刻）
export function smoothSeries(series) {
  const out = [];
  let key = null;
  let sum = 0;
  let n = 0;
  let ts = 0;
  const flush = () => { if (n) out.push([ts, Math.round((sum / n) * 1e5) / 1e5]); };
  for (const [t, p] of series || []) {
    const k = Math.floor(t / 60);
    if (k !== key) { flush(); key = k; sum = 0; n = 0; }
    sum += p; n += 1; ts = t;
  }
  flush();
  return out;
}

export function rotationPortfolio({ seriesByCode, startCode, startShares, switches, commBps = 0 }) {
  const n0 = Number(startShares);
  const S = seriesByCode || {};
  const M = Object.fromEntries(Object.entries(S).map(([c, v]) => [c, smoothSeries(v)]));
  const comm = Number(commBps || 0) / 1e4;
  const list = (switches || []).filter((s) => Number.isFinite(s?.ts)).slice().sort((a, b) => a.ts - b.ts);
  if (!startCode || !(n0 > 0) || !list.length) return null;

  const hold = { [startCode]: n0 };
  let main = startCode;
  let cash = 0;
  const legs = [];
  const states = [];
  for (const [i, s] of list.entries()) {
    const from = s.sellCode && hold[s.sellCode] > 0 ? s.sellCode : main;
    const have = hold[from] || 0;
    if (!s.buyCode || s.buyCode === from) return { error: `第 ${i + 1} 次换车：买入代码不能和卖出的相同` };
    if (!(have > 0)) return { error: `第 ${i + 1} 次换车：手里没有可卖的份额` };
    const ns = Number(s.sellShares) > 0 ? Math.min(Number(s.sellShares), have) : have;
    const sp = Number(s.sellPx) > 0 ? Number(s.sellPx) : priceAt(S[from], s.ts);
    const bp = Number(s.buyPx) > 0 ? Number(s.buyPx) : priceAt(S[s.buyCode], s.ts);
    if (!(sp > 0 && bp > 0)) return { error: `第 ${i + 1} 次换车：缺少成交价（该时刻也没有行情）` };
    const proceeds = ns * sp;
    const nb = Number(s.buyShares) > 0 ? Number(s.buyShares) : Math.floor((proceeds + Math.max(cash, 0)) / bp / 100) * 100;
    if (!(nb > 0)) return { error: `第 ${i + 1} 次换车：买入份额为 0` };
    const fees = (proceeds + nb * bp) * comm;
    const single = switchPnlSeries({
      seriesA: M[from], seriesB: M[s.buyCode], switchTs: s.ts, sellPx: sp, sellShares: ns, buyPx: bp, buyShares: nb, commBps
    });
    legs.push({ n: i + 1, ts: s.ts, x: tradingMinute(s.ts), from, to: s.buyCode, sellPx: sp, sellShares: ns, partial: ns < have, buyPx: bp, buyShares: nb, fees, single });
    hold[from] = have - ns;
    if (!(hold[from] > 0)) delete hold[from];
    hold[s.buyCode] = (hold[s.buyCode] || 0) + nb;
    cash += proceeds - nb * bp - fees;
    if (!hold[main]) main = s.buyCode;
    else if (s.buyCode !== main && !s.sellCode) main = s.buyCode;
    states.push({ ts: s.ts, hold: { ...hold }, cash });
  }

  const t0 = list[0].ts;
  const v0 = n0 * legs[0].sellPx;
  const codes = [...new Set([startCode, ...legs.flatMap((l) => [l.from, l.to])])];
  const stamps = [...new Set(codes.flatMap((c) => (M[c] || []).map((p) => p[0])).filter((t) => t >= t0))].sort((a, b) => a - b);
  // 盘后换车（晚于最后一笔行情）也要落到图上：按收盘价补一个点
  const lastStamp = stamps.length ? stamps[stamps.length - 1] : null;
  for (const st of states) if (lastStamp !== null && st.ts > lastStamp && !stamps.includes(st.ts)) stamps.push(st.ts);
  if (lastStamp === null) for (const st of states) stamps.push(st.ts);
  const idx = Object.fromEntries(codes.map((c) => [c, 0]));
  const last = {};
  let li = -1;
  let cur = { hold: { [startCode]: n0 }, cash: 0 };
  const points = [];
  for (const t of stamps) {
    for (const c of codes) {
      const arr = M[c] || [];
      while (idx[c] < arr.length && arr[idx[c]][0] <= t) last[c] = arr[idx[c]++][1];
    }
    while (li + 1 < states.length && states[li + 1].ts <= t) cur = states[++li];
    const pb = last[startCode];
    if (pb == null) continue;
    let val = cur.cash;
    let miss = false;
    for (const [c, n] of Object.entries(cur.hold)) {
      if (last[c] == null) { miss = true; break; }
      val += n * last[c];
    }
    if (miss) continue;
    const mine = Math.round((val - v0) * 100) / 100;
    const base = Math.round((n0 * pb - v0) * 100) / 100;
    points.push({ ts: t, x: tradingMinute(t), mine, base, up: [base, Math.max(base, mine)], down: [Math.min(base, mine), base] });
  }
  for (const l of legs) l.y = points.find((p) => p.ts >= l.ts)?.mine ?? points[points.length - 1]?.mine ?? 0;
  const endHold = states.length ? states[states.length - 1].hold : { [startCode]: n0 };
  const endCash = states.length ? states[states.length - 1].cash : 0;
  return { points, legs, last: points[points.length - 1] || null, startCode, startShares: n0, endHold, endCash, v0 };
}

// 没有偏离数据时按上海时间给提示（轮动进程交易日 10:25 启动，之后每 5 秒刷新）
export function emptyHint(now = Date.now()) {
  const d = new Date(now + 8 * 3600e3);
  const wd = d.getUTCDay();
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  if (wd === 0 || wd === 6) return ['今天休市', '下个交易日开盘后显示'];
  if (m < 9 * 60 + 30) return ['还没开盘', '开盘后显示（偏离 10:30 起算，之后每 5 秒刷新）'];
  if (m < 10 * 60 + 31) return ['10:30 前', '偏离 10:30 起算，之后每 5 秒刷新'];
  if (m >= 11 * 60 + 30 && m < 13 * 60) return ['午休中', '13:00 开盘后显示'];
  if (m >= 15 * 60) return ['今天已收盘', '下个交易日开盘后显示'];
  return ['暂时没有行情', '可能休市或行情还没到，几秒后会自动刷新'];
}

const shDate = (now) => new Date(now + 8 * 3600e3);
export const shanghaiDay = (now = Date.now()) => shDate(now).toISOString().slice(0, 10);
export function inLunch(now = Date.now()) {
  const d = shDate(now);
  const m = d.getUTCHours() * 60 + d.getUTCMinutes();
  return d.getUTCDay() % 6 !== 0 && m >= 11 * 60 + 30 && m < 13 * 60;
}

// 收盘调仓提示（阈值 15bps，只提示不下单）。
// close：后端全池偏离快照按当前账户持仓算出的结果（当天有效，收盘后也在）。
// basis=close 是 15:01 按收盘价修正后的，以此为准；basis=1456 只是预估（盘后按收盘价成交）。
// 还没到 14:56 时用实时的「持仓−最便宜」给一个预估。
export const CLOSE_ENTER_BPS = 15;
export function closeAdvice({ close, holdingName, cheapestName, gap, holding, cheapest } = {}) {
  const pctText = (bps) => `${(bps / 100).toFixed(2)}%`;
  if (close) {
    const enter = Number.isFinite(close.enter) ? close.enter : CLOSE_ENTER_BPS;
    const final = close.basis === 'close';
    const base = { final, enter };
    const when = final ? '按收盘价' : '按 14:56 价';
    if (!close.holding) return { ...base, action: 'none', text: `未设置持仓；${when}最便宜的是 ${close.cheapest_name}` };
    if (!Number.isFinite(close.gap_bps)) return { ...base, action: 'none', text: `${when}没有持仓这只的偏离数据，无法判断` };
    if (close.holding === close.cheapest) return { ...base, action: 'hold', text: `不换：${when}持仓 ${close.holding_name} 已是最便宜的` };
    const diff = `${when}持仓 ${close.holding_name} 比最便宜的 ${close.cheapest_name} 贵 ${pctText(close.gap_bps)}，阈值 ${pctText(enter)}`;
    if (!close.switch) return { ...base, action: 'hold', text: `不换（${diff}）` };
    return { ...base, action: 'switch', text: `${final ? '盘后按收盘价从' : '会从'} ${close.holding_name} 换到 ${close.cheapest_name}（${diff}）` };
  }
  if (!holding || !cheapest || !Number.isFinite(gap)) return null;
  const base = { final: false, enter: CLOSE_ENTER_BPS };
  if (holding === cheapest) return { ...base, action: 'hold', text: '按现在算不换：持仓已是最便宜的' };
  const diff = `现在持仓 ${holdingName || holding} 比最便宜的 ${cheapestName || cheapest} 贵 ${pctText(gap)}，阈值 ${pctText(CLOSE_ENTER_BPS)}`;
  return gap >= CLOSE_ENTER_BPS
    ? { ...base, action: 'switch', text: `按现在算会从 ${holdingName || holding} 换到 ${cheapestName || cheapest}（${diff}）` }
    : { ...base, action: 'hold', text: `按现在算不换（${diff}）` };
}

// 收盘调仓卡片：一句结论（换到谁 / 不换）+ 一句依据；持多只时每只各算一次偏离差。
export function closePlan(close) {
  if (!close) return null;
  const pctText = (bps) => `${(bps / 100).toFixed(2)}%`;
  const enter = Number.isFinite(close.enter) ? close.enter : CLOSE_ENTER_BPS;
  const final = close.basis === 'close';
  const auction = close.basis === 'auction';
  const target = shortName(close.cheapest_name || '', close.cheapest);
  const items = (Array.isArray(close.items) ? close.items
    : (close.holding && Number.isFinite(close.gap_bps)
      ? [{ code: close.holding, name: close.holding_name, gap_bps: close.gap_bps, switch: close.switch }] : []))
    .map((i) => ({ ...i, name: shortName(i.name || '', i.code) }));
  const base = { final, auction, enter, target, th: pctText(enter) };
  const held = close.holdings?.length || close.holding;
  if (!held) return { ...base, action: 'none', head: '未设置持仓', detail: `最便宜的是 ${target}` };
  if (!items.length) return { ...base, action: 'none', head: '无法判断', detail: '没有持仓这几只的偏离数据' };
  const sw = items.filter((i) => i.switch);
  if (sw.length) {
    const book = final ? bookState(close.book) : null;
    const orders = auction ? auctionOrders(close.cheapest_px, sw) : null;
    return {
      ...base, action: 'switch', from: sw.map((i) => i.name), book, orders,
      head: book?.state === 'empty' ? `暂不换：${target} 没有卖单` : `${final ? '盘后' : auction ? '竞价' : '预估'}换到 ${target}`,
      detail: `${sw.map((i) => `${i.name} 比它贵 ${pctText(i.gap_bps)}`).join('，')}（阈值 ${pctText(enter)}）`
    };
  }
  return {
    ...base, action: 'hold', head: '不换',
    detail: `${items.map((i) => (i.code === close.cheapest ? `${i.name} 已是最便宜的` : `${i.name} 只比 ${target} 贵 ${pctText(i.gap_bps)}`)).join('，')}（阈值 ${pctText(enter)}）`
  };
}

// 收盘集合竞价同时挂的两单：买价比虚拟撮合价高 1%、卖价低 1%（按 0.001 取整），保证成交，实际都按收盘价成交。
export function auctionOrders(buyPx, items) {
  const tick = (v, up) => (Number.isFinite(v) && v > 0 ? (up ? Math.ceil(v * 1000 - 1e-6) : Math.floor(v * 1000 + 1e-6)) / 1000 : null);
  const buy = tick(buyPx * 1.01, true);
  if (buy === null) return null;
  return { buy: buy.toFixed(3), sells: items.map((i) => ({ name: i.name, px: tick(i.price * 0.99, false)?.toFixed(3) ?? null })) };
}

// 盘后目标那只的挂单：pre=15:05 前，open 时 ask>0 可以先买、ask=0 不换，closed=15:30 后。
export function bookState(book) {
  if (!book || !book.phase) return null;
  const wan = (lots) => (Number.isFinite(book.price) ? ((lots * 100 * book.price) / 1e4).toFixed(1) : null);
  const base = { phase: book.phase, at: book.at, ask: book.ask_lots, bid: book.bid_lots, ahLots: book.ah_lots, askWan: wan(book.ask_lots || 0), bidWan: wan(book.bid_lots || 0) };
  if (book.phase !== 'open') return { ...base, state: book.phase };
  if (book.error || !Number.isFinite(book.ask_lots)) return { ...base, state: 'unknown' };
  return { ...base, state: book.ask_lots > 0 ? 'ok' : 'empty' };
}
