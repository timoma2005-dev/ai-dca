import { isChinaMarketHoliday } from '../cndata/notify/detectionSupport.js';
import { DurableObject } from 'cloudflare:workers';

// 日内轮动（2026-12-29 服务器宕机后在 CF 上重建）：每个池一个 DO（idFromName(pool)）。
// 交易时段每 5 秒拉一次腾讯 qt 批量行情（现价 / 昨收 / IOPV），落 5 秒格点与分钟线；
// 偏离 = 现价相对「今天基准价」的 bp，基准价 = IOPV × (1 + 基准溢价)，基准溢价 = 09:30–10:30 溢价中位数。
// 持仓 / 阈值 / 换车记录按账户 + 池存（x-auth-user-id 由入口 Worker 校验 api:rotator 后注入）。
// 只提示不下单；14:57 起收盘竞价虚拟价、15:05–15:30 盘后挂单、15:02/15:40 收盘合成分（composite.js）12-30 迁入；推送与影子组合未迁移。

export const POOLS = {
  ndx: {
    '513100': '纳指ETF国泰', '159696': '纳100ETF易方达', '159501': '纳指ETF嘉实', '159513': '纳100ETF大成',
    '159632': '纳指ETF华安', '159659': '纳100ETF招商', '159660': '纳指ETF汇添富', '159941': '纳指ETF广发',
    '513110': '纳指ETF华泰柏瑞', '513300': '纳指ETF华夏', '513390': '纳100ETF博时', '513870': '纳指ETF富国',
  },
  sp500: { '513500': '标普500ETF博时', '513650': '标普500ETF南方', '159612': '标普500ETF国泰', '159655': '标普500ETF华夏' },
};
import { fetchCompositeInputs, computeComposite, compositePerf, COMP_CFG } from './composite.js';
const TICK_MS = 5000;
const BASE_FROM = 9 * 60 + 30;
const BASE_TO = 10 * 60 + 30;
const CLOSE_ENTER_BPS = 15;
const DEFAULT_ENTER = 30;
const WEEKLY_TH = 1;

const sym = (c) => (/^[569]/.test(c) ? 'sh' : 'sz') + c;
const num = (v) => { const x = Number(v); return Number.isFinite(x) ? x : null; };
const r2 = (v) => (v === null || v === undefined ? null : Math.round(v * 100) / 100);
function sh(ts = Date.now()) {
  const d = new Date(ts + 8 * 3600e3);
  return { day: d.toISOString().slice(0, 10), min: d.getUTCHours() * 60 + d.getUTCMinutes(), sec: d.getUTCSeconds(), wd: d.getUTCDay(), hm: d.toISOString().slice(11, 16) };
}
const shTs = (day, hm, s = 0) => Date.parse(`${day}T${hm}:${String(s).padStart(2, '0')}+08:00`) / 1000;
const median = (a) => { const s = [...a].sort((x, y) => x - y); const n = s.length; return n ? (n % 2 ? s[(n - 1) / 2] : (s[n / 2 - 1] + s[n / 2]) / 2) : null; };
const inSession = (m) => (m >= 9 * 60 + 30 && m < 11 * 60 + 30) || (m >= 13 * 60 && m < 15 * 60);
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });

async function qtBatch(codes) {
  const res = await fetch('http://qt.gtimg.cn/q=' + codes.map(sym).join(','), { headers: { 'User-Agent': 'Mozilla/5.0', Referer: 'https://gu.qq.com/' } });
  const txt = new TextDecoder('gbk').decode(await res.arrayBuffer());
  const out = {};
  for (const line of txt.split(';')) {
    const i = line.indexOf('="');
    if (i < 0) continue;
    const x = line.slice(i + 2).replace(/"\s*$/, '').split('~');
    if (x.length < 31) continue;
    const t = x[30] || '';
    out[x[2]] = {
      code: x[2], price: num(x[3]), prev_close: num(x[4]), open: num(x[5]), volume: num(x[6]),
      bids: [9, 11, 13, 15, 17].map((i) => [num(x[i]), num(x[i + 1])]), asks: [19, 21, 23, 25, 27].map((i) => [num(x[i]), num(x[i + 1])]),
      iopv: (num(x[78]) || 0) > 0 ? num(x[78]) : ((num(x[81]) || 0) > 0 ? num(x[81]) : null),
      day: t.length >= 8 ? `${t.slice(0, 4)}-${t.slice(4, 6)}-${t.slice(6, 8)}` : '',
      time: t.length >= 14 ? `${t.slice(8, 10)}:${t.slice(10, 12)}:${t.slice(12, 14)}` : '',
    };
  }
  return out;
}

async function klineCloses(code, from) {
  const s = sym(code);
  const res = await fetch(`https://web.ifzq.gtimg.cn/appstock/app/fqkline/get?param=${s},day,${from},,120,`, { headers: { 'User-Agent': 'Mozilla/5.0' } });
  const d = await res.json();
  const node = d?.data?.[s] || {};
  const rows = node.day || node.qfqday || [];
  return rows.map((r) => [r[0], Number(r[2])]).filter((r) => r[1] > 0);
}

const odSignal = (pct) => (pct >= 0 ? 'up' : pct < -3 ? 'crash' : 'trigger');

export class RotatorDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT);
      CREATE TABLE IF NOT EXISTS ticks (day TEXT, ts INTEGER, code TEXT, price REAL, iopv REAL, PRIMARY KEY (day, ts, code));
      CREATE TABLE IF NOT EXISTS minute (day TEXT, code TEXT, hm TEXT, ts INTEGER, price REAL, iopv REAL, PRIMARY KEY (day, code, hm));
      CREATE TABLE IF NOT EXISTS holdings (user TEXT PRIMARY KEY, codes TEXT, set_at TEXT, username TEXT);
      CREATE TABLE IF NOT EXISTS settings (user TEXT PRIMARY KEY, enter_bps INTEGER, set_at TEXT);
      CREATE TABLE IF NOT EXISTS switch_days (user TEXT, day TEXT, rec TEXT, PRIMARY KEY (user, day));
      CREATE TABLE IF NOT EXISTS closes (day TEXT, basis TEXT, at INTEGER, snap TEXT, PRIMARY KEY (day, basis));
      CREATE TABLE IF NOT EXISTS composite (day TEXT PRIMARY KEY, rec TEXT);
    `);
    this.cache = {};
  }

  meta(k, v) {
    if (v === undefined) return this.sql.exec('SELECT v FROM meta WHERE k=?', k).toArray()[0]?.v ?? null;
    this.sql.exec('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', k, typeof v === 'string' ? v : JSON.stringify(v));
    return v;
  }
  get pool() { return this.meta('pool') || 'ndx'; }
  get names() { return POOLS[this.pool] || POOLS.ndx; }
  get codes() { return Object.keys(this.names); }

  nextAlarm(now = Date.now()) {
    const t = sh(now);
    const weekday = t.wd >= 1 && t.wd <= 5 && !isChinaMarketHoliday(t.day);
    if (weekday && t.min >= 9 * 60 + 14 && t.min < 15 * 60 + 41) return now + TICK_MS;
    // 盘外：下一个 09:14（周末顺延）
    let d = new Date(Date.parse(`${t.day}T09:14:00+08:00`));
    if (now >= d.getTime()) d = new Date(d.getTime() + 86400e3);
    const shDay = (x) => new Date(x.getTime() + 8 * 3600e3);
    while ([0, 6].includes(shDay(d).getUTCDay()) || isChinaMarketHoliday(shDay(d).toISOString().slice(0, 10))) d = new Date(d.getTime() + 86400e3);
    return d.getTime();
  }
  async ensureAlarm() { if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(this.nextAlarm()); }

  async alarm() {
    try { await this.tick(); } catch (err) { console.error('[rotator] tick', this.pool, err?.message || err); this.meta('last_error', String(err?.message || err)); }
    await this.ctx.storage.setAlarm(this.nextAlarm());
  }

  async tick(now = Date.now()) {
    const t = sh(now);
    const q = await qtBatch(this.codes);
    const live = Object.values(q).filter((x) => x.day === t.day);
    this.meta('quotes', { at: Math.floor(now / 1000), q });
    if (!live.length) return; // 休市（报价日期不是今天）
    this.meta('trade_day', t.day);
    this.meta('updated_at', String(now / 1000));
    if (t.min >= 15 * 60 + 2) { await this.afterClose(t, q, now); return; }
    if (!inSession(t.min) && !(t.min >= 15 * 60 && t.min < 15 * 60 + 2)) return;
    const ts = Math.floor(now / 1000);
    if (this.pool === 'ndx' && t.min >= 10 * 60 + 25 && t.min < 10 * 60 + 30 && !this.meta(`od:${t.day}`)) await this.freezeOpenDip(t.day, q);
    for (const x of live) {
      if (!(x.price > 0) || !(x.volume > 0)) continue;
      if (inSession(t.min) && x.volume > 0) this.sql.exec('INSERT OR REPLACE INTO ticks (day, ts, code, price, iopv) VALUES (?,?,?,?,?)', t.day, ts, x.code, x.price, x.iopv);
      const hm = t.min >= 15 * 60 ? '15:00' : t.hm;
      this.sql.exec('INSERT OR REPLACE INTO minute (day, code, hm, ts, price, iopv) VALUES (?,?,?,?,?,?)', t.day, x.code, hm, hm === '15:00' ? shTs(t.day, '15:00') : ts, x.price, x.iopv);
    }
    // 收盘快照：14:56 预估、15:01 按收盘价定
    if (t.min >= 14 * 60 + 56 && t.min < 15 * 60 && !this.closeSnap(t.day, '1456')) this.saveClose(t.day, '1456', now);
    if (t.min >= 15 * 60 + 1 && !this.closeSnap(t.day, 'close')) this.saveClose(t.day, 'close', now);
    // 14:57–15:00 收盘集合竞价：按虚拟撮合价（行情现价）每拍覆盖一次
    if (t.min >= 14 * 60 + 57 && t.min < 15 * 60) this.saveClose(t.day, 'auction', now);
    if (t.min >= 15 * 60 && t.min < 15 * 60 + 2) this.meta(`vol1500:${t.day}`, Object.fromEntries(live.map((x) => [x.code, x.volume])));
    // 只留 7 天格点
    if (t.sec < 5 && t.min === 15 * 60 + 2) this.sql.exec('DELETE FROM ticks WHERE day < ?', sh(now - 7 * 86400e3).day);
  }

  bases(day) {
    const key = `base:${day}`;
    const cached = this.meta(key);
    if (cached) return JSON.parse(cached);
    if (this.cache[key] && Date.now() - this.cache[key].at < 30e3) return this.cache[key].v;
    const from = shTs(day, '09:30'); const to = shTs(day, '10:30');
    const rows = this.sql.exec('SELECT code, price, iopv FROM ticks WHERE day=? AND ts>=? AND ts<? AND iopv>0 AND price>0', day, from, to).toArray();
    const by = {};
    for (const r of rows) (by[r.code] ||= []).push((r.price / r.iopv - 1) * 1e4);
    const out = {};
    for (const [c, a] of Object.entries(by)) if (a.length >= 15) out[c] = median(a);
    // 10:30 才复牌的：用 10:30–10:45 的溢价中位数当基准
    const late = this.sql.exec('SELECT code, price, iopv FROM ticks WHERE day=? AND ts>=? AND ts<? AND iopv>0 AND price>0', day, to, to + 900).toArray();
    const lby = {};
    for (const r of late) if (out[r.code] === undefined) (lby[r.code] ||= []).push((r.price / r.iopv - 1) * 1e4);
    for (const [c, a] of Object.entries(lby)) if (a.length >= 15) out[c] = median(a);
    if (sh().day !== day || sh().min >= BASE_TO + 16) this.meta(key, out);
    else this.cache[key] = { at: Date.now(), v: out };
    return out;
  }

  snapshot(now = Date.now()) {
    const t = sh(now);
    const raw = JSON.parse(this.meta('quotes') || 'null');
    const q = raw?.q || {};
    const names = this.names;
    const quotes = [];
    const rows = [];
    const halted = [];
    const today = this.meta('trade_day');
    const bases = today ? this.bases(today) : {};
    const baseReady = today === t.day ? t.min >= BASE_TO : !!today;
    for (const code of this.codes) {
      const x = q[code];
      if (!x || !(x.price > 0)) continue;
      const isHalted = x.day === t.day && inSession(t.min) && !(x.volume > 0);
      const prem = x.iopv > 0 ? (x.price / x.iopv - 1) * 1e4 : null;
      const chg = x.prev_close > 0 ? Math.round((x.price / x.prev_close - 1) * 1e4) / 100 : null;
      quotes.push({ code, name: names[code], price: x.price, prev_close: x.prev_close, chg_pct: chg, quote_time: x.time, prem_pct: prem === null ? null : r2(prem / 100), halted: isHalted });
      if (isHalted) { halted.push({ code, name: names[code] }); continue; }
      const base = bases[code];
      const dev = baseReady && prem !== null && base !== undefined ? ((1 + prem / 1e4) / (1 + base / 1e4) - 1) * 1e4 : null;
      rows.push({ code, name: names[code], price: x.price, iopv: x.iopv, prev_close: x.prev_close, chg_pct: chg, prem_bps: r2(prem), base_bps: base === undefined ? null : r2(base), dev_bps: r2(dev) });
    }
    const devRows = rows.filter((r) => r.dev_bps !== null);
    const cheapest = devRows.length ? devRows.reduce((a, b) => (b.dev_bps < a.dev_bps ? b : a)).code : null;
    return { at: raw?.at || null, quotes, rows: devRows.length ? rows : [], halted, cheapest };
  }

  // ---------- 盘后：15:05–15:30 目标那只的盘后挂单、15:02 / 15:40 收盘合成分 ----------
  async afterClose(t, q, now) {
    const day = this.meta('trade_day');
    if (day !== t.day) return;
    const snap = this.closeSnap(day, 'close');
    if (snap?.cheapest && t.min >= 15 * 60 + 5 && t.min <= 15 * 60 + 31 && t.sec % 10 < 5) {
      const x = q[snap.cheapest];
      const close = snap.rows.find((r) => r.code === snap.cheapest)?.price ?? x?.price;
      const v0 = JSON.parse(this.meta(`vol1500:${day}`) || '{}')[snap.cheapest];
      const lots = (side, ok) => (side || []).filter(([p, v]) => p > 0 && v > 0 && ok(p)).reduce((a, [, v]) => a + v, 0);
      const b = x ? {
        at: Math.floor(now / 1000), code: snap.cheapest, price: close,
        ask_lots: lots(x.asks, (p) => p <= close * 1.0001), bid_lots: lots(x.bids, (p) => p >= close * 0.9999),
        ah_lots: Number.isFinite(v0) && Number.isFinite(x.volume) ? Math.max(0, x.volume - v0) : null,
      } : { at: Math.floor(now / 1000), code: snap.cheapest, error: 'no quote' };
      this.meta(`book:${day}`, b);
    }
    if (t.min >= 15 * 60 + 2 && !this.meta(`comp:${day}:a`)) { this.meta(`comp:${day}:a`, '1'); await this.runComposite(day); }
    if (t.min >= 15 * 60 + 40 && !this.meta(`comp:${day}:b`)) { this.meta(`comp:${day}:b`, '1'); await this.runComposite(day); }
  }

  bookFor(day, code, now = Date.now()) {
    const t = sh(now);
    const b = JSON.parse(this.meta(`book:${day}`) || 'null');
    const phase = t.day !== day || t.min >= 15 * 60 + 30 ? 'closed' : t.min < 15 * 60 + 5 ? 'pre' : 'open';
    if (!b || b.code !== code) return { phase };
    return { ...b, phase };
  }

  // day 为空：补最近 5 个交易日（东方财富分钟线只给 5 天）
  async runComposite(day) {
    const inp = await fetchCompositeInputs(this.codes);
    const days = day ? [day] : [...new Set(this.codes.flatMap((c) => Object.keys(inp[c]?.m || {})))].sort();
    const done = [];
    for (const d of days) {
      const rec = computeComposite(this.codes, this.names, d, inp);
      if (!rec) continue;
      this.sql.exec('INSERT OR REPLACE INTO composite (day, rec) VALUES (?, ?)', d, JSON.stringify(rec));
      done.push(d);
    }
    return { ok: true, pool: this.pool, done, inputs: Object.fromEntries(this.codes.map((c) => [c, [Object.keys(inp[c]?.m || {}).length, Object.keys(inp[c]?.d || {}).length, Object.keys(inp[c]?.n || {}).length]])) };
  }

  compositePick(day, by, holdings, cheapest) {
    const r = this.sql.exec('SELECT rec FROM composite WHERE day=?', day).toArray()[0];
    if (!r) return null;
    const rec = JSON.parse(r.rec);
    const h = holdings.find((c) => by[c]?.dev_bps !== null && by[c]);
    if (!h) return null;
    const cand = Object.values(by).filter((x) => x.code !== h && x.dev_bps !== null && by[h].dev_bps - x.dev_bps >= CLOSE_ENTER_BPS && rec.codes[x.code]?.comp !== null && rec.codes[x.code]);
    if (!cand.length) return null;
    const best = cand.reduce((a, b) => (rec.codes[b.code].comp < rec.codes[a.code].comp ? b : a));
    return { code: best.code, candidates: cand.length, rank: rec.codes[best.code].rank, comp: rec.codes[best.code].comp, cheapest };
  }

  closeSnap(day, basis) {
    const r = this.sql.exec('SELECT at, snap FROM closes WHERE day=? AND basis=?', day, basis).toArray()[0];
    return r ? { at: r.at, ...JSON.parse(r.snap) } : null;
  }
  saveClose(day, basis, now) {
    const s = this.snapshot(now);
    if (!s.cheapest) return;
    this.sql.exec('INSERT OR REPLACE INTO closes (day, basis, at, snap) VALUES (?,?,?,?)', day, basis, Math.floor(now / 1000), JSON.stringify({ rows: s.rows, cheapest: s.cheapest }));
  }

  userHoldings(user) {
    if (!user) return [];
    const r = this.sql.exec('SELECT codes FROM holdings WHERE user=?', user).toArray()[0];
    try { return (JSON.parse(r?.codes || '[]') || []).filter((c) => this.names[c]); } catch { return []; }
  }
  userEnter(user) {
    const r = user ? this.sql.exec('SELECT enter_bps FROM settings WHERE user=?', user).toArray()[0] : null;
    return r?.enter_bps ?? DEFAULT_ENTER;
  }

  closeFor(user, now = Date.now()) {
    const day = this.meta('trade_day');
    if (!day) return null;
    const order = ['close', 'auction', '1456'];
    const basis = order.find((b) => this.closeSnap(day, b));
    if (!basis) return null;
    const snap = this.closeSnap(day, basis);
    if (sh(now).day !== day && basis !== 'close') return null;
    const by = Object.fromEntries(snap.rows.map((r) => [r.code, r]));
    const ch = by[snap.cheapest];
    const holdings = this.userHoldings(user);
    const items = holdings.filter((c) => by[c]?.dev_bps !== null && by[c]).map((c) => {
      const gap = r2(by[c].dev_bps - ch.dev_bps);
      return { code: c, name: this.names[c], gap_bps: gap, switch: c !== snap.cheapest && gap >= CLOSE_ENTER_BPS, price: by[c].price };
    });
    const first = items[0];
    return {
      day, at: snap.at, basis, enter: CLOSE_ENTER_BPS, cheapest: snap.cheapest, cheapest_name: this.names[snap.cheapest], cheapest_px: ch?.price ?? null,
      holdings, holding: holdings[0] || null, holding_name: holdings[0] ? this.names[holdings[0]] : null,
      gap_bps: first ? first.gap_bps : null, switch: !!first?.switch, items,
      book: basis === 'close' ? this.bookFor(day, snap.cheapest, now) : null,
      composite: this.compositePick(day, by, holdings, snap.cheapest),
    };
  }

  async status(user, now = Date.now()) {
    const s = this.snapshot(now);
    const holdings = this.userHoldings(user);
    const holding = holdings[0] || null;
    const by = Object.fromEntries(s.rows.map((r) => [r.code, r]));
    const gap = holding && s.cheapest && by[holding]?.dev_bps !== null && by[holding] ? r2(by[holding].dev_bps - by[s.cheapest].dev_bps) : null;
    const updated = Number(this.meta('updated_at')) || null;
    const t = sh(now);
    const running = !!updated && now / 1000 - updated < 30;
    const row = user ? this.sql.exec('SELECT set_at FROM holdings WHERE user=?', user).toArray()[0] : null;
    return {
      ok: true, now: now / 1000, running, is_owner: false,
      age_s: updated ? Math.round((now / 1000 - updated) * 10) / 10 : null,
      pool: this.codes.map((code) => ({ code, name: this.names[code] })),
      quotes: s.quotes,
      status: {
        updated_at: updated, rows: s.rows, cheapest: s.cheapest, gap_bps: gap, holding, holdings: Object.fromEntries(holdings.map((c) => [c, null])),
        params: { enter: this.userEnter(user), comm_bps: 0.5 }, auction: this.meta('trade_day') === t.day && t.min >= 14 * 60 + 57 && t.min < 15 * 60, halted: s.halted,
        note: `CF 重建版：腾讯行情 5 秒一拍，基准 = 09:30–10:30 溢价中位数${t.min < BASE_TO && t.wd % 6 ? '（10:30 后出偏离）' : ''}`,
      },
      manual: holdings.length ? { holdings: Object.fromEntries(holdings.map((c) => [c, null])), set_at: row?.set_at || null } : null,
      settings: { enter_bps: this.userEnter(user), default_enter_bps: DEFAULT_ENTER, min: 1, max: 500 },
      close: this.closeFor(user, now),
      log: [],
    };
  }

  async daily(from, codes) {
    const out = {};
    for (const c of codes) {
      const key = `${c}:${from}`;
      const hit = this.cache[key];
      if (hit && Date.now() - hit.at < 600e3) { out[c] = hit.v; continue; }
      try {
        const v = (await klineCloses(c, from)).filter((r) => r[0] > from);
        this.cache[key] = { at: Date.now(), v };
        out[c] = v;
      } catch { out[c] = []; }
    }
    return out;
  }

  async weekly(user, now = Date.now()) {
    const t = sh(now);
    // 本周一
    const mon = sh(now - ((t.wd + 6) % 7) * 86400e3).day;
    const from = sh(Date.parse(`${mon}T00:00:00+08:00`) - 21 * 86400e3).day;
    const s = this.snapshot(now);
    const livePx = Object.fromEntries(s.quotes.filter((x) => x.price > 0).map((x) => [x.code, x.price]));
    const rows = [];
    let refDay = null; let endDay = null; let live = false;
    for (const code of this.codes) {
      const key = `wk:${code}:${from}`;
      let k = this.cache[key]?.at > Date.now() - 600e3 ? this.cache[key].v : null;
      if (!k) { try { k = await klineCloses(code, from); this.cache[key] = { at: Date.now(), v: k }; } catch { k = []; } }
      const before = k.filter((r) => r[0] < mon);
      const ref = before[before.length - 1];
      if (!ref) continue;
      refDay = ref[0];
      const thisWeek = k.filter((r) => r[0] >= mon);
      const today = this.meta('trade_day') === t.day && livePx[code] && t.min < 15 * 60 + 5 && t.min >= 9 * 60 + 30;
      let px; let end;
      if (today) { px = livePx[code]; end = t.day; live = true; } else if (thisWeek.length) { [end, px] = thisWeek[thisWeek.length - 1]; } else { continue; }
      endDay = end;
      rows.push({ code, name: this.names[code], ret_pct: r2((px / ref[1] - 1) * 100) });
    }
    if (!rows.length) return null;
    rows.sort((a, b) => a.ret_pct - b.ret_pct);
    const holding = this.userHoldings(user)[0] || null;
    const out = { rows, holding, threshold_pct: WEEKLY_TH, ref_day: refDay, end_day: endDay, live, is_friday: t.wd === 5 };
    const h = rows.find((r) => r.code === holding);
    if (h) { out.gap_pct = r2(h.ret_pct - rows[0].ret_pct); out.signal = holding !== rows[0].code && out.gap_pct >= WEEKLY_TH; }
    return out;
  }

  // ---------- 10:30 开盘回落（只提示）----------
  // NQ：新浪 hf_NQ 现价 + GlobalService.getMink 5 分钟线（北京时间）。前一 A 股交易日 15:00 → 今天 10:25，跌 0~3% 触发。
  async nqMink() {
    const c = this.cache.mink;
    if (c && Date.now() - c.at < 60e3) return c.v;
    const r = await fetch('https://gu.sina.cn/ft/api/jsonp.php/var%20t=/GlobalService.getMink?symbol=NQ&type=5', { headers: { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' } });
    const txt = await r.text();
    const m = txt.match(/\((\[[\s\S]*\])\)/);
    const v = m ? JSON.parse(m[1]).map((b) => ({ t: b.d, c: Number(b.c) })).filter((b) => b.c > 0) : [];
    this.cache.mink = { at: Date.now(), v };
    return v;
  }
  async nqNow() {
    const c = this.cache.nqnow;
    if (c && Date.now() - c.at < 15e3) return c.v;
    const r = await fetch('https://hq.sinajs.cn/list=hf_NQ', { headers: { Referer: 'https://finance.sina.com.cn', 'User-Agent': 'Mozilla/5.0' } });
    const x = (new TextDecoder('gbk').decode(await r.arrayBuffer()).split('"')[1] || '').split(',');
    const v = Number(x[0]) > 0 ? { v: Number(x[0]), t: `${x[12]} ${x[6]}` } : null;
    this.cache.nqnow = { at: Date.now(), v };
    return v;
  }
  nqAt(bars, day, hm) {
    const key = `${day} ${hm}:00`;
    let hit = null;
    for (const b of bars) { if (b.t <= key) hit = b; else break; }
    // 只认当天、且不早于目标 30 分钟的点
    if (!hit || hit.t.slice(0, 10) !== day || Date.parse(key.replace(' ', 'T') + '+08:00') - Date.parse(hit.t.replace(' ', 'T') + '+08:00') > 1800e3) return null;
    return hit.c;
  }
  async tradeDays() {
    const c = this.cache.tdays;
    if (c && Date.now() - c.at < 3600e3) return c.v;
    const from = sh(Date.now() - 30 * 86400e3).day;
    const v = (await klineCloses('513100', from)).map((r) => r[0]);
    this.cache.tdays = { at: Date.now(), v };
    return v;
  }
  async nqBase(day) {
    const key = `nqbase:${day}`;
    const saved = this.meta(key);
    if (saved) return Number(saved);
    const v = this.nqAt(await this.nqMink(), day, '15:00');
    if (v) this.meta(key, String(v));
    return v;
  }
  async freezeOpenDip(day, q) {
    try {
      const days = (await this.tradeDays()).filter((d) => d < day);
      const prev = days[days.length - 1];
      const base = prev ? await this.nqBase(prev) : null;
      const bars = await this.nqMink();
      const sig = this.nqAt(bars, day, '10:25') || (await this.nqNow())?.v || null;
      const pct = base && sig ? r2((sig / base - 1) * 100) : null;
      const halted = Object.values(q).filter((x) => x.day === day && !(x.volume > 0)).map((x) => x.code).filter((c) => this.names[c]);
      this.meta(`od:${day}`, { prev_day: prev || null, base, sig, pct, signal: pct === null ? null : odSignal(pct), funds: halted, at: Date.now() / 1000 });
    } catch (err) { console.error('[open-dip] freeze', err?.message || err); }
  }
  async openDip(user, now = Date.now()) {
    const t = sh(now);
    const tradingToday = this.meta('trade_day') === t.day || (t.wd >= 1 && t.wd <= 5 && t.min < 9 * 60 + 30);
    const days = await this.tradeDays().catch(() => []);
    const before = days.filter((d) => d < t.day);
    const prev = before[before.length - 1] || null;
    const held = new Set(this.userHoldings(user));
    const nqNow = await this.nqNow().catch(() => null);
    const src = '新浪 NQ 主连（hf_NQ / 5 分钟线）';
    const nowObj = nqNow ? { v: nqNow.v, t: nqNow.t } : null;
    const nextFrom = (fromDay, base) => ({ from_day: fromDay, base, pct: base && nqNow ? r2((nqNow.v / base - 1) * 100) : null, now: nowObj, preview: base && nqNow ? odSignal((nqNow.v / base - 1) * 100) : null });
    if (!(t.wd >= 1 && t.wd <= 5) || !tradingToday) {
      const last = days[days.length - 1] || prev;
      const base = last ? await this.nqBase(last).catch(() => null) : null;
      return { trading: false, phase: 'closed', prev_day: last, nq_src: src, next: nextFrom(last, base) };
    }
    const base = prev ? await this.nqBase(prev).catch(() => null) : null;
    const nowPct = base && nqNow ? r2((nqNow.v / base - 1) * 100) : null;
    const m = t.min;
    const phase = m < 10 * 60 + 25 ? 'pre' : m < 10 * 60 + 30 ? 'sell' : m < 11 * 60 + 25 ? 'buy' : m < 11 * 60 + 30 ? 'fallback' : 'done';
    const od = { trading: true, phase, prev_day: prev, nq_base: base, nq_now: nowObj, nq_now_pct: nowPct, nq_src: src };
    if (phase === 'pre') {
      od.preview = nowPct === null ? null : odSignal(nowPct);
      const raw = JSON.parse(this.meta('quotes') || 'null');
      const q = raw?.q || {};
      const halted = m >= 9 * 60 + 30 ? Object.values(q).filter((x) => x.day === t.day && !(x.volume > 0)).map((x) => x.code) : [];
      od.funds = halted.filter((c) => this.names[c]).map((c) => ({ code: c, name: this.names[c], held: held.has(c) }));
      return od;
    }
    let fr = JSON.parse(this.meta(`od:${t.day}`) || 'null');
    if (!fr) {
      const raw = JSON.parse(this.meta('quotes') || 'null');
      await this.freezeOpenDip(t.day, raw?.q || {});
      fr = JSON.parse(this.meta(`od:${t.day}`) || 'null') || {};
    }
    od.nq_base = fr.base ?? base;
    od.nq_sig_pct = fr.pct ?? null;
    od.signal = fr.signal ?? null;
    const from = shTs(t.day, '10:30'); const to = shTs(t.day, '11:25');
    od.funds = (fr.funds || []).map((c) => {
      const rows = this.sql.exec('SELECT ts, price FROM ticks WHERE day=? AND code=? AND ts>=? AND ts<? ORDER BY ts', t.day, c, from, to).toArray();
      const p0 = rows[0]?.price ?? null;
      const target = p0 ? Math.floor(p0 * 0.992 * 1000 + 1e-6) / 1000 : null;
      let low = null; let hitAt = null;
      for (const r of rows) {
        if (low === null || r.price < low) low = r.price;
        if (!hitAt && target && r.price <= target) hitAt = sh(r.ts * 1000).hm;
      }
      return { code: c, name: this.names[c], held: held.has(c), p0, target, low, hit: !!hitAt, hit_at: hitAt };
    });
    if (phase === 'done' && m >= 15 * 60) {
      const b = await this.nqBase(t.day).catch(() => null);
      od.next = nextFrom(t.day, b);
    }
    return od;
  }

  async fetch(request) {
    const url = new URL(request.url);
    const pool = url.searchParams.get('pool') === 'sp500' ? 'sp500' : 'ndx';
    if (this.meta('pool') !== pool) this.meta('pool', pool);
    await this.ensureAlarm();
    const user = request.headers.get('x-auth-user-id') || '';
    const name = url.pathname.replace(/^\/api\/rotator\//, '');
    const body = request.method === 'POST' ? await request.json().catch(() => null) : null;
    if (name === 'status') return json(await this.status(user));
    if (name === 'holding' && request.method === 'POST') {
      const codes = Array.isArray(body?.codes) ? body.codes.map(String) : body?.code ? [String(body.code)] : [];
      if (!codes.length || codes.some((c) => !this.names[c])) return json({ message: '有基金不在轮动池内' }, 400);
      const setAt = new Date().toISOString();
      this.sql.exec('INSERT OR REPLACE INTO holdings (user, codes, set_at, username) VALUES (?,?,?,?)', user, JSON.stringify([...new Set(codes)]), setAt, request.headers.get('x-auth-username') || '');
      return json({ ok: true, manual: { holdings: Object.fromEntries(codes.map((c) => [c, null])), set_at: setAt } });
    }
    if (name === 'settings' && request.method === 'POST') {
      const v = Math.round(Number(body?.enter_bps));
      if (!Number.isFinite(v) || v < 1 || v > 500) return json({ message: '阈值须在 1~500 bps 之间' }, 400);
      this.sql.exec('INSERT OR REPLACE INTO settings (user, enter_bps, set_at) VALUES (?,?,?)', user, v, new Date().toISOString());
      return json({ ok: true, enter_bps: v, applies_to_process: false });
    }
    if (name === 'settings') return json({ enter_bps: this.userEnter(user), default_enter_bps: DEFAULT_ENTER, min: 1, max: 500 });
    if (name === 'series') {
      const day = url.searchParams.get('day') || sh().day;
      const codes = (url.searchParams.get('codes') || '').split(',').filter((c) => this.names[c]);
      const series = {};
      for (const c of codes) series[c] = this.sql.exec('SELECT ts, price FROM minute WHERE day=? AND code=? ORDER BY hm', day, c).toArray().map((r) => [r.ts, r.price]);
      return json({ ok: true, day, series });
    }
    if (name === 'daily') {
      const from = url.searchParams.get('from') || sh().day;
      const codes = (url.searchParams.get('codes') || '').split(',').filter((c) => this.names[c]);
      return json({ ok: true, series: await this.daily(from, codes) });
    }
    if (name === 'switch-days') {
      if (request.method === 'POST') {
        const day = String(body?.day || '');
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return json({ message: '日期不对' }, 400);
        if (body?.rec === null) this.sql.exec('DELETE FROM switch_days WHERE user=? AND day=?', user, day);
        else this.sql.exec('INSERT OR REPLACE INTO switch_days (user, day, rec) VALUES (?,?,?)', user, day, JSON.stringify(body?.rec || {}));
        return json({ ok: true });
      }
      const days = {};
      for (const r of this.sql.exec('SELECT day, rec FROM switch_days WHERE user=?', user).toArray()) days[r.day] = JSON.parse(r.rec);
      return json({ ok: true, days });
    }
    if (name === 'weekly') return json({ ok: true, weekly: await this.weekly(user) });
    if (name === 'open-dip') return json({ ok: true, open_dip: this.pool === 'ndx' ? await this.openDip(user) : null });
    if (name === 'composite') {
      const recs = this.sql.exec('SELECT rec FROM composite ORDER BY day').toArray().map((r) => JSON.parse(r.rec));
      return json({ ok: true, perf: recs.length ? compositePerf(this.codes, recs, COMP_CFG[this.pool] || COMP_CFG.ndx) : null });
    }
    if (name === '__composite' && request.headers.get('x-admin-token') === this.env.ADMIN_TOKEN) return json(await this.runComposite(null));
    if (name === '__debug' && request.headers.get('x-admin-token') === this.env.ADMIN_TOKEN) {
      const day = this.meta('trade_day');
      const closes = this.sql.exec('SELECT basis, at, snap FROM closes WHERE day=?', day).toArray().map((r) => ({ basis: r.basis, at: r.at, cheapest: JSON.parse(r.snap).cheapest }));
      const recs = this.sql.exec('SELECT rec FROM composite ORDER BY day').toArray().map((r) => JSON.parse(r.rec));
      return json({ day, closes, book: JSON.parse(this.meta(`book:${day}`) || 'null'), vol1500: JSON.parse(this.meta(`vol1500:${day}`) || 'null'), composite_days: recs.map((r) => r.day), perf: recs.length ? compositePerf(this.codes, recs, COMP_CFG[this.pool] || COMP_CFG.ndx) : null, last_error: this.meta('last_error') });
    }
    if (name === '__composite_import' && request.method === 'POST' && request.headers.get('x-admin-token') === this.env.ADMIN_TOKEN) {
      for (const r of body?.recs || []) this.sql.exec('INSERT OR REPLACE INTO composite (day, rec) VALUES (?, ?)', r.day, JSON.stringify(r));
      return json({ ok: true, days: this.sql.exec('SELECT day FROM composite ORDER BY day').toArray().map((r) => r.day) });
    }
    if (name === '__clear_holding' && request.headers.get('x-admin-token') === this.env.ADMIN_TOKEN) { this.sql.exec('DELETE FROM holdings WHERE user=?', user); return json({ ok: true }); }
    if (name === '__tick' && request.headers.get('x-admin-token') === this.env.ADMIN_TOKEN) { await this.tick(); return json(await this.status(user)); }
    return json({ message: 'not found' }, 404);
  }
}
