import { DurableObject } from 'cloudflare:workers';
import EMBED_HTML from './pullback/embed.html';
import ECHARTS_JS from './pullback/echarts.min.js.txt';

// 回调助手（adminPullback，复刻 Jager 美股回调助手）。2026-12-30 从宕机服务器 /opt/ai-dca-pullback 搬到 CF。
// 一个 DO（idFromName('main')），SQLite 表结构与原 collector.py 相同：
//   obs(key, d, v)   日度序列，v 为 JSON
//   meta(key, v, t)  实时报价 / 当前读数 / 采集状态
//   stk(sym, d, c)   标普 500 成分股收盘（算宽度用，只留最近 ~420 天）
// alarm 每 30 秒醒一次，按各任务间隔（美股开盘 / 收盘两档）调度。接口与原 api.py 一致：/bundle /live /status /embed。
// 变化：FRED 改用 fredgraph.csv（免 key）；AAII 直接抓 aaii.com（原先因国内 IP 403 走 relay）。

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const CORE = { VOO: 'usVOO.AM', QQQ: 'usQQQ.OQ' };
const FUNDS = { SPY: 'usSPY.AM', SPYM: 'usSPYM.AM', QQQM: 'usQQQM.OQ', QQQI: 'usQQQI.OQ', QNDX: 'usQNDX.OQ' };
const VOLS = ['VIX', 'VXN', 'VIX3M'];
const FRED = ['BAMLH0A0HYM2', 'DTWEXBGS', 'DCOILWTICO', 'DGS10'];
const SINCE = { 'px:': '2010-01-01', 'vol:': '2010-01-01', 'fred:': '2010-01-01', 'tsy:': '2010-01-01' };
const KLINE_HOSTS = ['https://web.ifzq.gtimg.cn/appstock/app/fqkline/get', 'https://ifzq.gtimg.cn/appstock/app/fqkline/get',
  'https://proxy.finance.qq.com/ifzqgtimg/appstock/app/newfqkline/get'];
const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };
const AAII_H = { 'Accept-Language': 'en-US', Accept: 'text/html,application/xhtml+xml,*/*' };

const num = (x) => { if (x === null || x === undefined || x === '') return null; const v = Number(x); return Number.isFinite(v) ? v : null; };
const pad = (n) => String(n).padStart(2, '0');
const json = (obj, status = 200) => new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
const iso = (d) => d.toISOString().slice(0, 10);
const addDays = (ds, n) => iso(new Date(Date.parse(ds + 'T00:00:00Z') + n * 86400e3));
function zoned(ts, tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', weekday: 'short', hour12: false })
    .formatToParts(new Date(ts)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, min: (Number(p.hour) % 24) * 60 + Number(p.minute), wd: p.weekday };
}
const etDay = (ts = Date.now()) => zoned(ts, 'America/New_York').day;
const shDay = (ts) => zoned(ts, 'Asia/Shanghai').day;
const utcDay = () => iso(new Date());
function usMarketOpen(ts = Date.now()) {
  const z = zoned(ts, 'America/New_York');
  if (z.wd === 'Sat' || z.wd === 'Sun') return false;
  return z.min >= 9 * 60 + 25 && z.min <= 16 * 60 + 20;
}
const mdy = (s) => { const [m, d, y] = s.split('/'); return `${y}-${pad(Number(m))}-${pad(Number(d))}`; };

async function http(url, headers = {}, { encoding = 'utf-8', timeout = 40000 } = {}) {
  const res = await fetch(url, { headers: { 'User-Agent': UA, Accept: '*/*', ...headers }, signal: AbortSignal.timeout(timeout) });
  if (!res.ok) throw new Error(`HTTP ${res.status} ${url.slice(0, 80)}`);
  return encoding === 'utf-8' ? res.text() : new TextDecoder(encoding).decode(await res.arrayBuffer());
}

function csvRows(txt) {
  const lines = txt.trim().split(/\r?\n/);
  const head = lines.shift().split(',').map((s) => s.trim().replace(/^"|"$/g, ''));
  return lines.map((l) => { const c = l.split(',').map((s) => s.trim().replace(/^"|"$/g, '')); return Object.fromEntries(head.map((h, i) => [h, c[i]])); });
}

async function tencentKline(code, n = 30) {
  let err;
  for (const host of KLINE_HOSTS) {
    try {
      const d = JSON.parse(await http(`${host}?param=${code},day,,,${n},`)).data[code];
      const rows = d.day || d.qfqday || [];
      return rows.map((r) => [r[0], Math.round(Number(r[2]) * 1e4) / 1e4]);
    } catch (e) { err = e; }
  }
  throw err;
}

async function tencentQuotes(syms) {
  const txt = await http('https://qt.gtimg.cn/q=' + syms.map((s) => 'us' + s).join(','), {}, { encoding: 'gbk' });
  const out = {};
  for (const m of txt.matchAll(/v_us([\w.]+)="([^"]*)"/g)) out[m[1]] = m[2].split('~');
  return out;
}

async function cboeCsv(sym) {
  const rows = [];
  for (const r of csvRows(await http(`https://cdn.cboe.com/api/global/us_indices/daily_prices/${sym}_History.csv`))) {
    const ds = r.DATE || r.Date;
    const v = num(r.CLOSE ?? r[sym]);
    if (ds && v !== null) rows.push([mdy(ds), v]);
  }
  return rows;
}

async function cnn(since) {
  const d = JSON.parse(await http(`https://production.dataviz.cnn.io/index/fearandgreed/graphdata/${since}`, { Referer: 'https://www.cnn.com/', Origin: 'https://www.cnn.com' }, { timeout: 90000 }));
  const rows = {};
  for (const p of d.fear_and_greed_historical.data) rows[etDay(p.x)] = Math.round(p.y * 1e4) / 1e4;
  const fg = d.fear_and_greed;
  const ds = etDay(Date.parse(fg.timestamp));
  rows[ds] = Math.round(fg.score * 1e4) / 1e4;
  const cur = { score: fg.score, rating: fg.rating, previous: fg.previous_close, week: fg.previous_1_week, month: fg.previous_1_month, year: fg.previous_1_year, timestamp: fg.timestamp, date: ds };
  return [Object.entries(rows).sort(), cur];
}

// FRED：CF 出口访问 fred.stlouisfed.org 的 fredgraph.csv 返回 520，只能走 api.stlouisfed.org（需 Worker secret FRED_API_KEY）。
async function fredApi(series, start, key) {
  const d = JSON.parse(await http(`https://api.stlouisfed.org/fred/series/observations?file_type=json&series_id=${series}&observation_start=${start}&api_key=${key}`, {}, { timeout: 60000 }));
  return d.observations.filter((o) => num(o.value) !== null).map((o) => [o.date, num(o.value)]);
}
async function fredCsv(series, start) {
  const rows = [];
  for (const line of (await http(`https://fred.stlouisfed.org/graph/fredgraph.csv?id=${series}&cosd=${start}`, {}, { timeout: 90000 })).split(/\r?\n/)) {
    const [d, v] = line.split(',');
    if (/^\d{4}-\d\d-\d\d$/.test(d) && num(v) !== null) rows.push([d, num(v)]);
  }
  return rows;
}

async function cdesRates() {
  const s = await http('https://cdes.com/dashboards/fed-rates', {}, { timeout: 60000 });
  for (const m of s.matchAll(/self\.__next_f\.push\(\[1,"([\s\S]*?)"\]\)<\/script>/g)) {
    const chunk = m[1];
    if (!chunk.includes('\\"asOf\\"') || !chunk.includes('\\"meetings\\"')) continue;
    const txt = JSON.parse('"' + chunk + '"');
    const i = txt.indexOf('{"data":{"asOf"');
    if (i < 0) continue;
    let depth = 0, j = i, inStr = false;
    for (; j < txt.length; j++) {
      const ch = txt[j];
      if (inStr) { if (ch === '\\') j++; else if (ch === '"') inStr = false; continue; }
      if (ch === '"') inStr = true; else if (ch === '{') depth++; else if (ch === '}' && --depth === 0) break;
    }
    const d = JSON.parse(txt.slice(i, j + 1)).data;
    const meetings = (d.meetings || []).map((x) => { const f = x.futures || {}; return { meeting: x.meeting, expected: f.expected, changeBp: f.changeBp, cumulativeBp: f.cumulativeBp, decision: f.decision, direction: f.direction }; });
    return { asOf: d.asOf, rate: d.rate, range: d.range, effrDate: d.effrDate, meetings };
  }
  throw new Error('CDES 页面结构变化，未找到 meetings');
}

export class PullbackDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`CREATE TABLE IF NOT EXISTS obs(key TEXT, d TEXT, v TEXT, PRIMARY KEY(key,d));
      CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, v TEXT, t REAL);
      CREATE TABLE IF NOT EXISTS stk(sym TEXT, d TEXT, c REAL, PRIMARY KEY(sym,d));
      CREATE TABLE IF NOT EXISTS sched(name TEXT PRIMARY KEY, next REAL);`);
    this.bundle = null;
    this.bundleAt = 0;
  }

  putSeries(key, rows) {
    for (const [d, v] of rows) this.sql.exec('INSERT OR REPLACE INTO obs(key,d,v) VALUES(?,?,?)', key, d, JSON.stringify(v));
    return rows.length;
  }
  putMeta(key, v) { this.sql.exec('INSERT OR REPLACE INTO meta(key,v,t) VALUES(?,?,?)', key, JSON.stringify(v), Date.now() / 1000); }
  metaAll() { return Object.fromEntries(this.sql.exec('SELECT key,v,t FROM meta').toArray().map((r) => [r.key, { v: JSON.parse(r.v), t: r.t }])); }

  // ---------------- tasks ----------------
  async task_live() {
    const all = { ...CORE, ...FUNDS };
    const q = await tencentQuotes(Object.values(all).map((c) => c.slice(2).split('.')[0]));
    const live = {};
    for (const [sym, f] of Object.entries(q)) {
      if (f.length > 31 && num(f[3])) {
        live[sym] = { price: num(f[3]), prev: num(f[4]), time: f[30], chgPct: num(f[32]) };
        const ds = (f[30] || '').slice(0, 10);
        if (/^\d{4}-\d\d-\d\d$/.test(ds)) this.putSeries('px:' + sym, [[ds, num(f[3])]]);
      }
    }
    this.putMeta('live:px', live);
    return `${Object.keys(live).length} quotes`;
  }
  async task_daily_px() {
    let n = 0;
    for (const [sym, code] of Object.entries({ ...CORE, ...FUNDS })) n += this.putSeries('px:' + sym, await tencentKline(code, 30));
    return `${n} rows`;
  }
  async task_vol() {
    let n = 0;
    for (const s of VOLS) n += this.putSeries('vol:' + s, (await cboeCsv(s)).slice(-30));
    return `${n} rows`;
  }
  async task_cnn() {
    const [rows, cur] = await cnn(addDays(utcDay(), -20));
    this.putSeries('cnn', rows);
    this.putMeta('live:cnn', cur);
    return `score ${cur.score.toFixed(1)}`;
  }
  async task_pe() {
    const d = JSON.parse(await http('https://danjuanfunds.com/djapi/index_eva/dj', { Referer: 'https://danjuanfunds.com/' }));
    const out = [];
    for (const it of d.data.items) {
      if (it.index_code !== 'SP500' && it.index_code !== 'NDX') continue;
      const ds = shDay(it.ts);
      this.putSeries('pe:' + it.index_code, [[ds, [it.pe, it.pe_percentile ?? null, it.pb ?? null, it.pb_percentile ?? null, it.roe ?? null, it.yeild ?? null]]]);
      out.push(`${it.index_code} ${ds} pe=${it.pe}`);
    }
    return out.join(', ');
  }
  async task_pc() {
    const got = [];
    const today = etDay();
    for (let i = 0; i < 6; i++) {
      const ds = addDays(today, -i);
      const wd = new Date(ds + 'T00:00:00Z').getUTCDay();
      if (wd === 0 || wd === 6) continue;
      try {
        const d = JSON.parse(await http(`https://cdn.cboe.com/data/us/options/market_statistics/daily/${ds}_daily_options`));
        const r = Object.fromEntries((d.ratios || []).map((x) => [x.name, num(x.value)]));
        const v = [r['TOTAL PUT/CALL RATIO'] ?? null, r['EQUITY PUT/CALL RATIO'] ?? null, r['INDEX PUT/CALL RATIO'] ?? null];
        if (v[0] !== null) { this.putSeries('pc', [[ds, v]]); got.push(ds); }
      } catch { /* 当天未发布 */ }
    }
    return `${got.length} days`;
  }
  async task_fred() {
    const start = addDays(utcDay(), -60);
    let n = 0;
    const key = this.env.FRED_API_KEY;
    if (!key) throw new Error('缺 FRED_API_KEY（Worker secret）；CF 出口访问 fredgraph.csv 被拒 520');
    for (const s of FRED) n += this.putSeries('fred:' + s, await fredApi(s, start, key));
    return `${n} rows`;
  }
  async task_treasury() {
    const y = new Date().getUTCFullYear();
    const url = `https://home.treasury.gov/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/${y}/all?type=daily_treasury_yield_curve&field_tdr_date_value=${y}&page&_format=csv`;
    const rows = [];
    for (const r of csvRows(await http(url))) { const v = num(r['10 Yr']); if (v !== null && r.Date) rows.push([mdy(r.Date), v]); }
    return `${this.putSeries('tsy:10y', rows)} rows`;
  }
  async task_rates() {
    const r = await cdesRates();
    this.putMeta('rates', r);
    return `asOf ${r.asOf} ${r.meetings.length} meetings`;
  }
  async task_aaii() {
    const s = await http('https://www.aaii.com/sentimentsurvey/sent_results', AAII_H, { timeout: 60000 });
    const t = s.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');
    const i = t.indexOf('Reported Date');
    const today = new Date();
    const rows = [];
    for (const m of t.slice(i, i + 3000).matchAll(/(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d{1,2}) ([\d.]+)% ([\d.]+)% ([\d.]+)%/g)) {
      let y = today.getUTCFullYear();
      let dt = new Date(Date.UTC(y, MONTHS[m[1]] - 1, Number(m[2])));
      if (dt.getTime() > today.getTime() + 3 * 86400e3) dt = new Date(Date.UTC(y - 1, MONTHS[m[1]] - 1, Number(m[2])));
      rows.push([iso(dt), [Number(m[3]), Number(m[4]), Number(m[5])]]);
    }
    if (!rows.length) throw new Error('AAII 页面未解析到数据');
    this.putSeries('aaii', rows);
    return `${rows[0][0]} bull ${rows[0][1][0]}%`;
  }
  async task_breadth() {
    const syms = this.sql.exec('SELECT DISTINCT sym FROM stk').toArray().map((r) => r.sym);
    if (!syms.length) throw new Error('stk 为空，需先导入成分股历史');
    let n = 0;
    for (let k = 0; k < syms.length; k += 60) {
      const q = await tencentQuotes(syms.slice(k, k + 60));
      for (const [sym, f] of Object.entries(q)) {
        if (f.length > 30 && num(f[3]) && /^\d{4}-\d\d-\d\d/.test(f[30] || '')) { this.sql.exec('INSERT OR REPLACE INTO stk(sym,d,c) VALUES(?,?,?)', sym, f[30].slice(0, 10), num(f[3])); n++; }
      }
    }
    const out = this.breadthRecalc(addDays(utcDay(), -10));
    if (new Date().getUTCHours() === 22) this.sql.exec('DELETE FROM stk WHERE d < ?', addDays(utcDay(), -420));
    return `${n} quotes, last ${out.length ? out[out.length - 1][0] : '-'}`;
  }
  breadthRecalc(since) {
    const per = new Map();
    for (const r of this.sql.exec('SELECT sym,d,c FROM stk ORDER BY sym,d')) {
      if (!per.has(r.sym)) per.set(r.sym, []);
      per.get(r.sym).push([r.d, r.c]);
    }
    const agg = new Map();
    for (const rows of per.values()) {
      let s50 = 0, s200 = 0;
      for (let i = 0; i < rows.length; i++) {
        const [d, cl] = rows[i];
        s50 += cl; s200 += cl;
        if (i >= 50) s50 -= rows[i - 50][1];
        if (i >= 200) s200 -= rows[i - 200][1];
        if (since && d < since) continue;
        if (!agg.has(d)) agg.set(d, [0, 0, 0, 0]);
        const a = agg.get(d);
        if (i >= 49) { a[1]++; if (cl > s50 / 50) a[0]++; }
        if (i >= 199) { a[3]++; if (cl > s200 / 200) a[2]++; }
      }
    }
    const nSym = per.size;
    const out = [...agg.entries()].sort((x, y) => (x[0] < y[0] ? -1 : 1)).filter(([, a]) => a[1] >= nSym * 0.9 && a[3] >= nSym * 0.9).map(([d, a]) => [d, [[a[0], a[1]], [a[2], a[3]]]]);
    this.putSeries('breadth', out);
    return out;
  }

  static TASKS = {
    // name: [开盘间隔秒, 收盘间隔秒]
    live: [30, 1800], daily_px: [3600, 10800], vol: [900, 3600], cnn: [60, 1800], pe: [3600, 3600], pc: [1800, 10800],
    fred: [3600, 10800], treasury: [3600, 10800], rates: [900, 3600], aaii: [7200, 7200], breadth: [600, 7200],
  };

  async runTask(name) {
    const t0 = Date.now();
    try {
      const msg = await this['task_' + name]();
      this.putMeta('task:' + name, { ok: true, msg, sec: Math.round((Date.now() - t0) / 100) / 10 });
      return [true, msg];
    } catch (e) {
      this.putMeta('task:' + name, { ok: false, msg: `${e?.name || 'Error'}: ${e?.message || e}`.slice(0, 300), sec: Math.round((Date.now() - t0) / 100) / 10 });
      return [false, String(e?.message || e)];
    }
  }

  async alarm() {
    await this.ctx.storage.setAlarm(Date.now() + 30000);
    const now = Date.now() / 1000;
    const open = usMarketOpen();
    const next = Object.fromEntries(this.sql.exec('SELECT name,next FROM sched').toArray().map((r) => [r.name, r.next]));
    const due = Object.keys(PullbackDO.TASKS).filter((n) => now >= (next[n] || 0));
    // 一次最多跑 4 个，避免单次 alarm 过长
    for (const name of due.slice(0, 4)) {
      const [ok] = await this.runTask(name);
      const iv = PullbackDO.TASKS[name][open ? 0 : 1];
      this.sql.exec('INSERT OR REPLACE INTO sched(name,next) VALUES(?,?)', name, Date.now() / 1000 + (ok ? iv : Math.min(iv, 600)));
    }
    if (due.length) this.bundle = null;
  }
  async ensureAlarm() { if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 1000); }

  buildBundle() {
    const series = {};
    for (const r of this.sql.exec('SELECT key,d,v FROM obs ORDER BY key,d')) {
      const lim = Object.entries(SINCE).find(([p]) => r.key.startsWith(p))?.[1];
      if (lim && r.d < lim) continue;
      (series[r.key] ||= []).push([r.d, JSON.parse(r.v)]);
    }
    return JSON.stringify({ ok: true, time: Date.now() / 1000, series, meta: this.metaAll() });
  }
  buildLive() {
    const last = {};
    for (const key of ['vol:VIX', 'vol:VXN', 'vol:VIX3M', 'cnn']) last[key] = this.sql.exec('SELECT d,v FROM obs WHERE key=? ORDER BY d DESC LIMIT 2', key).toArray().map((r) => [r.d, JSON.parse(r.v)]);
    return { ok: true, time: Date.now() / 1000, meta: this.metaAll(), last };
  }

  async fetch(request) {
    await this.ensureAlarm();
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api\/pullback/, '').replace(/\/$/, '');
    if (path.startsWith('/__admin/')) {
      if (!this.env.ADMIN_TOKEN || request.headers.get('x-admin-token') !== this.env.ADMIN_TOKEN) return new Response('forbidden', { status: 403 });
      if (path === '/__admin/import') {
        const b = await request.json();
        for (const [k, d, v] of b.obs || []) this.sql.exec('INSERT OR REPLACE INTO obs(key,d,v) VALUES(?,?,?)', k, d, v);
        for (const [k, v, t] of b.meta || []) this.sql.exec('INSERT OR REPLACE INTO meta(key,v,t) VALUES(?,?,?)', k, v, t);
        for (const [s, d, c] of b.stk || []) this.sql.exec('INSERT OR REPLACE INTO stk(sym,d,c) VALUES(?,?,?)', s, d, c);
        this.bundle = null;
        return json({ ok: true, obs: (b.obs || []).length, meta: (b.meta || []).length, stk: (b.stk || []).length });
      }
      if (path === '/__admin/run') {
        const out = {};
        for (const n of (url.searchParams.get('tasks') || '').split(',').filter((x) => PullbackDO.TASKS[x])) out[n] = await this.runTask(n);
        this.bundle = null;
        return json(out);
      }
      if (path === '/__admin/bundle') return new Response(this.buildBundle(), { headers: { 'content-type': 'application/json' } });
      if (path === '/__admin/counts') return json({ obs: this.sql.exec('SELECT key, count(*) n, max(d) last FROM obs GROUP BY key').toArray(), stk: this.sql.exec('SELECT count(*) n, count(DISTINCT sym) s, max(d) last FROM stk').toArray()[0] });
      return new Response('not found', { status: 404 });
    }
    if (path === '/bundle') {
      if (!this.bundle || Date.now() - this.bundleAt > 60000) { this.bundle = this.buildBundle(); this.bundleAt = Date.now(); }
      return new Response(this.bundle, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (path === '/live') return json(this.buildLive());
    if (path === '/status') {
      const tasks = {};
      for (const [k, v] of Object.entries(this.metaAll())) if (k.startsWith('task:')) tasks[k.slice(5)] = { ...v.v, at: v.t };
      return json({ ok: true, tasks });
    }
    if (path === '/embed') return new Response(EMBED_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
    if (path === '/static/echarts.min.js') return new Response(ECHARTS_JS, { headers: { 'content-type': 'application/javascript; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
    if (path === '') return json({ ok: true, service: 'pullback-api', routes: ['/bundle', '/live', '/status'] });
    return json({ ok: false, error: 'not found' }, 404);
  }
}
