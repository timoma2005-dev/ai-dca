import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Area, ComposedChart, Line, ReferenceDot, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis
} from 'recharts';
import { Pencil, Plus } from 'lucide-react';
import { Button } from '../../components/ui/button.jsx';
import { getDaily, getSeries, getSwitchDays, poolStoreKey, putSwitchDay } from './rotatorApi.js';
import ImportPanel from './ImportPanel.jsx';
import { minuteLabel, pnlToNow, priceAt, rotationPortfolio, shanghaiTs, shortName, toNowSeries } from './rotatorCharts.js';

// 换车收益：按天记录「起始持仓 + 依次换车」（成交价自己填；本机 localStorage + 账户里各存一份，换设备也能看），
// 用当天 5 秒价格算「我（换了 N 次）」和「一直拿起始那只」各赚多少，以及每一次换车单独比不换多赚多少。
const STORE_KEY = 'aidca.rotator.days.v2';
const OLD_KEY = 'aidca.rotator.switches.v1';
const MAX_DAYS = 60;
const RED = '#dc2626';
const GREEN = '#059669';
const CIRCLED = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';
const mark = (n) => CIRCLED[n - 1] || `(${n})`;

function todayShanghai() {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
}

// 纳指沿用原 key；标普等其它池各存一份（poolStoreKey 加后缀），旧版迁移只对纳指
function loadDays(pool = 'ndx') {
  try {
    const days = JSON.parse(localStorage.getItem(poolStoreKey(STORE_KEY, pool)) || 'null');
    if (days && typeof days === 'object') return days;
    if (pool !== 'ndx') return {};
    const old = JSON.parse(localStorage.getItem(OLD_KEY) || '[]');
    const out = {};
    for (const r of Array.isArray(old) ? old : []) {
      if (!r?.day || out[r.day]) continue;
      out[r.day] = {
        startCode: r.sellCode,
        startShares: r.sellShares,
        switches: [{ id: r.id || String(Date.now()), time: r.time, buyCode: r.buyCode, sellPx: r.sellPx, buyPx: r.buyPx, buyShares: r.buyShares }]
      };
    }
    return out;
  } catch {
    return {};
  }
}

function storeDays(days, pool = 'ndx') {
  const keep = Object.keys(days).sort().reverse().slice(0, MAX_DAYS);
  try { localStorage.setItem(poolStoreKey(STORE_KEY, pool), JSON.stringify(Object.fromEntries(keep.map((k) => [k, days[k]])))); } catch { /* 隐私模式 */ }
}

const yuan = (v) => Math.round(Math.abs(v)).toLocaleString('zh-CN');
const signed = (v) => `${v < 0 ? '−' : '+'}${yuan(v)}`;
const verdict = (v) => (v >= 0 ? `多赚 ${yuan(v)} 元` : `少赚 ${yuan(v)} 元`);
const tone = (v) => (v >= 0 ? 'text-red-600' : 'text-emerald-600');
const px3 = (v) => (Number(v) > 0 ? Number(v).toFixed(3) : '—');
const inputCls = 'h-9 min-w-0 rounded-md border border-input bg-background px-2 text-sm text-foreground tabular-nums';
const yTick = (v) => `${v > 0 ? '+' : ''}${Math.round(v).toLocaleString('zh-CN')}`;

function Field({ label, children, className = '' }) {
  return (
    <label className={`flex min-w-0 flex-col gap-1 text-xs text-muted-foreground ${className}`}>
      {label}
      {children}
    </label>
  );
}

function axis(points) {
  const xMin = points.length ? points[0].x : 0;
  const xMax = points.length ? points[points.length - 1].x : 240;
  const ticks = [0, 60, 120, 180, 240].filter((t) => t > xMin + 15 && t < xMax - 15);
  return { xMin, xMax, ticks: [xMin, ...ticks, xMax] };
}

function XAx({ points }) {
  const { xMin, xMax, ticks } = axis(points);
  return <XAxis dataKey="x" type="number" domain={[xMin, xMax]} ticks={ticks} tickFormatter={(x) => (x === 120 ? '午休' : minuteLabel(x))} tick={{ fontSize: 10 }} interval={0} />;
}

function AllTip({ active, payload, baseName }) {
  const p = active && payload?.[0]?.payload;
  if (!p) return null;
  return (
    <div className="rounded-lg border border-border bg-background/95 px-2.5 py-2 text-[11px] shadow-lg tabular-nums">
      <div className="text-muted-foreground">{minuteLabel(p.x)}</div>
      <div className="mt-0.5 font-semibold">我 {signed(p.mine)} 元</div>
      <div className="text-muted-foreground">一直拿{baseName} {signed(p.base)} 元</div>
      <div className={`mt-0.5 ${tone(p.mine - p.base)}`}>{verdict(p.mine - p.base)}</div>
    </div>
  );
}

function LegTip({ active, payload }) {
  const p = active && payload?.[0]?.payload;
  if (!p) return null;
  return (
    <div className="rounded-lg border border-border bg-background/95 px-2.5 py-2 text-[11px] shadow-lg tabular-nums">
      <div className="text-muted-foreground">{minuteLabel(p.x)}</div>
      <div className={`mt-0.5 font-semibold ${tone(p.v)}`}>{verdict(p.v)}</div>
    </div>
  );
}

function AllChart({ result, nameOf }) {
  const { points, legs, last, startCode } = result;
  const { xMin, xMax } = axis(points);
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><i className="inline-block h-0.5 w-4 bg-foreground" />我（换了 {legs.length} 次）</span>
        <span className="flex items-center gap-1"><i className="inline-block w-4 border-t border-dashed border-muted-foreground" />一直拿{nameOf(startCode)}</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-3 rounded-sm bg-red-500/20" />多赚</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-3 rounded-sm bg-emerald-500/20" />少赚</span>
      </div>
      <div className="mt-1 h-60 w-full min-w-0 sm:h-72">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ top: 16, right: 20, bottom: 0, left: 0 }}>
            <XAx points={points} />
            <YAxis width={48} tick={{ fontSize: 10 }} tickFormatter={yTick} />
            <Tooltip content={<AllTip baseName={nameOf(startCode)} />} />
            {xMin < 120 && xMax > 120 ? <ReferenceLine x={120} stroke="currentColor" strokeOpacity={0.2} strokeDasharray="2 3" /> : null}
            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.25} />
            <Area dataKey="up" type="linear" stroke="none" fill={RED} fillOpacity={0.18} isAnimationActive={false} />
            <Area dataKey="down" type="linear" stroke="none" fill={GREEN} fillOpacity={0.18} isAnimationActive={false} />
            <Line dataKey="base" type="linear" stroke="#9ca3af" strokeWidth={1.2} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
            <Line dataKey="mine" type="linear" stroke="currentColor" strokeWidth={1.8} dot={false} isAnimationActive={false} />
            {legs.map((l) => (
              <ReferenceDot key={l.n} ifOverflow="visible" x={l.x} y={l.y} r={8} fill="var(--background, #fff)" stroke="currentColor" strokeWidth={1.2}
                label={{ value: String(l.n), position: 'center', fontSize: 10, fontWeight: 600, fill: 'currentColor' }} />
            ))}
            {last ? <ReferenceDot x={last.x} y={last.mine} r={3} fill="currentColor" stroke="none" /> : null}
          </ComposedChart>
        </ResponsiveContainer>
      </div>
    </>
  );
}

function LegChart({ leg, nameOf }) {
  const res = leg.single;
  const points = (res?.points || []).map((p) => ({ ...p, pos: Math.max(p.v, 0), neg: Math.min(p.v, 0) }));
  if (!points.length) return <div className="mt-6 text-center text-sm text-muted-foreground">这次换车之后没有价格数据</div>;
  const { min, max, last } = res;
  const { xMin, xMax } = axis(points);
  return (
    <>
      <div className="mt-3 text-xs text-muted-foreground">
        {mark(leg.n)} {nameOf(leg.from)} → {nameOf(leg.to)}，比拿着{nameOf(leg.from)}不换多赚/少赚多少（元）
      </div>
      <div className="mt-1 h-60 w-full min-w-0 sm:h-72">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={points} margin={{ top: 16, right: 20, bottom: 0, left: 0 }}>
            <XAx points={points} />
            <YAxis width={48} tick={{ fontSize: 10 }} tickFormatter={yTick} />
            <Tooltip content={<LegTip />} />
            {xMin < 120 && xMax > 120 ? <ReferenceLine x={120} stroke="currentColor" strokeOpacity={0.2} strokeDasharray="2 3" /> : null}
            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.5} strokeDasharray="4 3" />
            <Area dataKey="pos" type="linear" stroke="none" fill={RED} fillOpacity={0.15} isAnimationActive={false} />
            <Area dataKey="neg" type="linear" stroke="none" fill={GREEN} fillOpacity={0.15} isAnimationActive={false} />
            <Line dataKey="v" type="linear" stroke="currentColor" strokeWidth={1.5} dot={false} isAnimationActive={false} />
            {min.v < 0 ? <ReferenceDot x={min.x} y={min.v} r={4} fill={GREEN} stroke="none" /> : null}
            {max.v > 0 ? <ReferenceDot x={max.x} y={max.v} r={4} fill={RED} stroke="none" /> : null}
            <ReferenceDot x={last.x} y={last.v} r={4} fill={last.v >= 0 ? RED : GREEN} stroke="none" />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 rounded-lg bg-muted/60 px-3 py-2 text-xs tabular-nums">
        这一次在 <span className="font-semibold text-emerald-600">{signed(min.v)}</span> 和 <span className="font-semibold text-red-600">{signed(max.v)}</span> 之间来回摆
        {min.v < 0 ? `（${minuteLabel(min.x)} 最多少赚 ${yuan(min.v)}）` : ''}，{minuteLabel(last.x) >= '15:00' ? '收盘' : minuteLabel(last.x)}
        <span className={`ml-1 font-semibold ${tone(last.v)}`}>{verdict(last.v)}</span>
      </div>
    </>
  );
}

function NowTip({ active, payload, baseName }) {
  const p = active && payload?.[0]?.payload;
  if (!p) return null;
  return (
    <div className="rounded-lg border border-border bg-background/95 px-2.5 py-2 text-[11px] shadow-lg tabular-nums">
      <div className="text-muted-foreground">{p.label}</div>
      <div className="mt-0.5 font-semibold">我 {signed(p.mine)} 元</div>
      <div className="text-muted-foreground">一直拿{baseName} {signed(p.base)} 元</div>
      <div className={`mt-0.5 ${tone(p.mine - p.base)}`}>{verdict(p.mine - p.base)}</div>
    </div>
  );
}

function NowChart({ pts, result, nameOf, day }) {
  if (pts.length < 2) return <div className="mt-6 text-center text-sm text-muted-foreground">那天之后还没有行情</div>;
  const lastI = pts.length - 1;
  const firstOfDay = pts.filter((p, i) => i === 0 || p.tick !== pts[i - 1].tick).map((p) => p.i);
  const step = Math.max(1, Math.ceil(firstOfDay.length / 6));
  const ticks = [...new Set([...firstOfDay.filter((_, k) => k % step === 0), lastI])];
  const end = pts[lastI];
  return (
    <>
      <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-muted-foreground">
        <span className="flex items-center gap-1"><i className="inline-block h-0.5 w-4 bg-foreground" />我（{day.slice(5)} 换 {result.legs.length} 次后拿着）</span>
        <span className="flex items-center gap-1"><i className="inline-block w-4 border-t border-dashed border-muted-foreground" />一直拿{nameOf(result.startCode)}</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-3 rounded-sm bg-red-500/20" />多赚</span>
        <span className="flex items-center gap-1"><i className="inline-block h-2.5 w-3 rounded-sm bg-emerald-500/20" />少赚</span>
      </div>
      <div className="mt-1 h-60 w-full min-w-0 sm:h-72">
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={pts} margin={{ top: 16, right: 20, bottom: 0, left: 0 }}>
            <XAxis dataKey="i" type="number" domain={[0, lastI]} ticks={ticks} interval={0} tick={{ fontSize: 10 }}
              tickFormatter={(i) => (pts[i]?.now ? '现在' : pts[i]?.tick || '')} />
            <YAxis width={48} tick={{ fontSize: 10 }} tickFormatter={yTick} />
            <Tooltip content={<NowTip baseName={nameOf(result.startCode)} />} />
            <ReferenceLine y={0} stroke="currentColor" strokeOpacity={0.25} />
            <Area dataKey="up" type="linear" stroke="none" fill={RED} fillOpacity={0.18} isAnimationActive={false} />
            <Area dataKey="down" type="linear" stroke="none" fill={GREEN} fillOpacity={0.18} isAnimationActive={false} />
            <Line dataKey="base" type="linear" stroke="#9ca3af" strokeWidth={1.2} strokeDasharray="4 3" dot={false} isAnimationActive={false} />
            <Line dataKey="mine" type="linear" stroke="currentColor" strokeWidth={1.8} dot={{ r: 1.5 }} isAnimationActive={false} />
            {pts.filter((p) => p.n).map((p) => (
              <ReferenceDot key={p.n} ifOverflow="visible" x={p.i} y={p.mine} r={8} fill="var(--background, #fff)" stroke="currentColor" strokeWidth={1.2}
                label={{ value: String(p.n), position: 'center', fontSize: 10, fontWeight: 600, fill: 'currentColor' }} />
            ))}
            <ReferenceDot x={end.i} y={end.mine} r={3} fill="currentColor" stroke="none" />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 rounded-lg bg-muted/60 px-3 py-2 text-xs tabular-nums">
        {day.slice(5)} 换车 → {end.label}：我 <span className={`font-semibold ${tone(end.mine)}`}>{signed(end.mine)}</span>，一直拿{nameOf(result.startCode)} {signed(end.base)}，
        <span className={`ml-1 font-semibold ${tone(end.mine - end.base)}`}>{verdict(end.mine - end.base)}</span>
      </div>
    </>
  );
}

function SwitchForm({ draft, setDraft, fromCode, pool, nameOf, marketSell, marketBuy, onSave, onCancel, onDelete }) {
  const set = (k) => (e) => setDraft((d) => ({ ...d, [k]: e.target.value }));
  return (
    <div className="rounded-lg border border-primary/40 bg-primary/5 p-3">
      <div className="mb-2 text-xs text-muted-foreground">卖出 <span className="font-medium text-foreground">{nameOf(fromCode) || '—'}</span>，换成：</div>
      <div className="grid grid-cols-2 gap-2">
        <Field label="时间"><input type="time" step="1" className={inputCls} value={draft.time} onChange={set('time')} /></Field>
        <Field label="换成">
          <select className={inputCls} value={draft.buyCode} onChange={set('buyCode')}>
            <option value="">选择</option>
            {pool.filter((r) => r.code !== fromCode).map((r) => <option key={r.code} value={r.code}>{shortName(r.name, r.code)} {r.code}</option>)}
          </select>
        </Field>
        <Field label="卖出成交价"><input type="number" inputMode="decimal" step="0.001" className={inputCls} value={draft.sellPx} placeholder={marketSell ? `行情 ${px3(marketSell)}` : ''} onChange={set('sellPx')} /></Field>
        <Field label="买入成交价"><input type="number" inputMode="decimal" step="0.001" className={inputCls} value={draft.buyPx} placeholder={marketBuy ? `行情 ${px3(marketBuy)}` : ''} onChange={set('buyPx')} /></Field>
        <Field label="卖出份额"><input type="number" inputMode="numeric" step="100" className={inputCls} value={draft.sellShares || ''} placeholder="留空 = 全部" onChange={set('sellShares')} /></Field>
        <Field label="买入份额"><input type="number" inputMode="numeric" step="100" className={inputCls} value={draft.buyShares} placeholder="留空按卖出金额折整百" onChange={set('buyShares')} /></Field>
      </div>
      <div className="mt-1.5 text-[11px] text-muted-foreground">成交价留空按该时刻行情价算；盘后（15:00 后）按收盘价换的，时间照填</div>
      <div className="mt-2 flex gap-2">
        <Button size="sm" onClick={onSave} disabled={!draft.time || !draft.buyCode}>保存</Button>
        <Button size="sm" variant="outline" onClick={onCancel}>取消</Button>
        {onDelete ? <Button size="sm" variant="ghost" className="ml-auto text-red-600" onClick={onDelete}>删除</Button> : null}
      </div>
    </div>
  );
}

export default function SwitchPnlCard({ pool, poolKey = 'ndx', quotes = [], holding = '', commBps = 0 }) {
  const [days, setDays] = useState(() => loadDays(poolKey));
  const [day, setDay] = useState(todayShanghai);
  const [draft, setDraft] = useState(null);
  const [view, setView] = useState(0);
  const [cache, setCache] = useState({});
  const [err, setErr] = useState('');
  const [sync, setSync] = useState('');
  const timers = useRef({});

  // 打开时拉账户里的记录：每天按 updatedAt 新的为准；只在本机有的（旧记录）顺手传上去
  useEffect(() => {
    const ctrl = new AbortController();
    getSwitchDays(ctrl.signal, poolKey).then((remote) => {
      setDays((local) => {
        const merged = { ...local };
        for (const [d, r] of Object.entries(remote)) {
          if (!local[d] || Number(r?.updatedAt || 0) >= Number(local[d]?.updatedAt || 0)) merged[d] = r;
        }
        for (const [d, r] of Object.entries(local)) {
          if (!remote[d] || Number(r?.updatedAt || 0) > Number(remote[d]?.updatedAt || 0)) putSwitchDay(d, r, poolKey).catch(() => {});
        }
        storeDays(merged, poolKey);
        return merged;
      });
      setSync('ok');
    }).catch((e) => { if (e?.name !== 'AbortError') setSync('fail'); });
    return () => ctrl.abort();
  }, [poolKey]);

  function pushDay(d, r) {
    clearTimeout(timers.current[d]);
    timers.current[d] = setTimeout(() => {
      putSwitchDay(d, r, poolKey).then(() => setSync('ok')).catch(() => setSync('fail'));
    }, 800);
  }

  const rec = days[day] || { startCode: holding, startShares: '', switches: [] };
  const nameOf = (c) => (c ? shortName(pool.find((r) => r.code === c)?.name, c) : '');
  const sorted = useMemo(() => (rec.switches || [])
    .map((s) => ({ ...s, ts: shanghaiTs(day, s.time) }))
    .sort((a, b) => (a.ts ?? 0) - (b.ts ?? 0)), [rec.switches, day]);

  function update(next) {
    const r = { ...rec, ...next, updatedAt: Date.now() };
    const all = { ...days, [day]: r };
    setDays(all);
    storeDays(all, poolKey);
    pushDay(day, r);
  }

  const draftTs = draft ? shanghaiTs(day, draft.time) : null;
  const heldAt = (ts, skipId) => {
    let c = rec.startCode;
    for (const s of sorted) if (s.id !== skipId && Number.isFinite(s.ts) && s.ts <= ts) c = s.buyCode;
    return c;
  };
  const draftFrom = draft ? (draft.sellCode || heldAt(Number.isFinite(draftTs) ? draftTs : Infinity, draft.id)) : '';

  const needed = [...new Set([rec.startCode, ...sorted.flatMap((s) => [s.sellCode, s.buyCode]), draftFrom, draft?.buyCode].filter(Boolean))];
  const missing = needed.filter((c) => !cache[`${day}|${c}`]);
  const missingKey = missing.join(',');

  useEffect(() => {
    if (!missingKey) return undefined;
    const codes = missingKey.split(',');
    const ctrl = new AbortController();
    setErr('');
    const chunks = [];
    for (let i = 0; i < codes.length; i += 4) chunks.push(codes.slice(i, i + 4));
    Promise.all(chunks.map((c) => getSeries(day, c, ctrl.signal, poolKey)))
      .then((parts) => setCache((m) => {
        const next = { ...m };
        for (const c of codes) next[`${day}|${c}`] = parts.find((p) => p[c])?.[c] || [];
        return next;
      }))
      .catch((e) => { if (e?.name !== 'AbortError') setErr(e?.message || '读取行情失败'); });
    return () => ctrl.abort();
  }, [day, missingKey, poolKey]);

  const seriesByCode = useMemo(() => Object.fromEntries(needed.map((c) => [c, cache[`${day}|${c}`] || []])), [needed.join(','), cache, day]); // eslint-disable-line react-hooks/exhaustive-deps
  const loading = missing.length > 0;
  const result = useMemo(() => (loading ? null : rotationPortfolio({
    seriesByCode, startCode: rec.startCode, startShares: rec.startShares, switches: sorted, commBps
  })), [loading, seriesByCode, rec.startCode, rec.startShares, sorted, commBps]);
  const ok = result && !result.error && result.points.length;
  const legs = ok ? result.legs : [];
  const shownView = view === 'now' ? 'now' : (view > legs.length ? 0 : view);

  function saveDraft() {
    const prev = (rec.switches || []).find((x) => x.id === draft.id);
    const s = { ...draft, id: draft.id || String(Date.now()), est: Boolean(prev?.est && prev.time === draft.time) };
    update({ switches: [...(rec.switches || []).filter((x) => x.id !== s.id), s] });
    setDraft(null);
  }
  function removeDraft() {
    update({ switches: (rec.switches || []).filter((x) => x.id !== draft.id) });
    setDraft(null);
  }
  function applyImport(plan) {
    const d = plan.day || day;
    const base = Date.now();
    const r = { startCode: plan.startCode, startShares: String(plan.startShares), switches: plan.switches.map((x, i) => ({ ...x, id: String(base + i) })), updatedAt: base };
    const all = { ...days, [d]: r };
    setDays(all);
    storeDays(all, poolKey);
    pushDay(d, r);
    setDay(d);
    setDraft(null);
    setView(0);
  }
  function addSwitch() {
    const lastTime = sorted.length ? sorted[sorted.length - 1].time : '10:00:00';
    setDraft({ id: '', time: lastTime, buyCode: '', sellPx: '', buyPx: '', sellShares: '', buyShares: '' });
  }

  const marketSell = Number.isFinite(draftTs) ? priceAt(cache[`${day}|${draftFrom}`], draftTs) : null;
  const marketBuy = Number.isFinite(draftTs) && draft?.buyCode ? priceAt(cache[`${day}|${draft.buyCode}`], draftTs) : null;
  const legById = (id) => legs.find((l) => l.ts === sorted.find((s) => s.id === id)?.ts && l.to === sorted.find((s) => s.id === id)?.buyCode);
  const last = ok ? result.last : null;
  const nowPx = useMemo(() => Object.fromEntries((quotes || []).filter((q) => Number(q?.price) > 0).map((q) => [q.code, Number(q.price)])), [quotes]);
  const nowAt = (quotes || []).map((q) => q?.quote_time).filter(Boolean).sort().pop() || '';
  const toNow = ok && day < todayShanghai() ? pnlToNow(result, nowPx) : null;
  const isPast = day < todayShanghai();
  const dailyCodes = ok && isPast ? [...new Set([result.startCode, ...Object.keys(result.endHold || {})])].sort().join(',') : '';
  const [daily, setDaily] = useState({ key: '', series: {} });
  useEffect(() => {
    if (!dailyCodes) return undefined;
    const key = `${day}|${dailyCodes}`;
    const ctrl = new AbortController();
    getDaily(day, dailyCodes.split(','), ctrl.signal, poolKey).then((series) => setDaily({ key, series })).catch(() => {});
    return () => ctrl.abort();
  }, [day, dailyCodes, poolKey]);
  const nowPts = useMemo(() => (toNow && daily.key === `${day}|${dailyCodes}` ? toNowSeries(result, day, daily.series, nowPx, nowAt) : []),
    [toNow, daily, day, dailyCodes, result, nowPx, nowAt]);
  const nowSpan = `${day.slice(5)} → ${nowAt ? nowAt.slice(0, 11) : '现在'}`;
  const endLabel = last ? (minuteLabel(last.x) >= '15:00' ? '收盘' : `最新 ${minuteLabel(last.x)}`) : '';

  return (
    <div className="space-y-3">
      <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
        <ImportPanel day={day} pool={pool} poolKey={poolKey} onApply={applyImport} />
        <div className="mt-3 grid grid-cols-[1fr_1fr] gap-2 sm:grid-cols-[10rem_1fr_8rem]">
          <Field label="日期" className="col-span-2 sm:col-span-1">
            <input type="date" className={inputCls} value={day} onChange={(e) => { setDay(e.target.value); setDraft(null); setView(0); }} />
          </Field>
          <Field label="起始持仓">
            <select className={inputCls} value={rec.startCode || ''} onChange={(e) => update({ startCode: e.target.value })}>
              <option value="">选择</option>
              {pool.map((r) => <option key={r.code} value={r.code}>{shortName(r.name, r.code)} {r.code}</option>)}
            </select>
          </Field>
          <Field label="份额">
            <input type="number" inputMode="numeric" step="100" className={inputCls} value={rec.startShares || ''} placeholder="如 52000" onChange={(e) => update({ startShares: e.target.value })} />
          </Field>
        </div>

        <div className="mt-3 divide-y divide-border">
          {sorted.map((s, i) => {
            if (draft && draft.id === s.id) return null;
            const leg = legById(s.id);
            return (
              <button key={s.id} type="button" onClick={() => setDraft({ ...s })} className="flex w-full items-center gap-2 py-2 text-left text-sm">
                <span className="w-5 shrink-0 text-base leading-none">{mark(i + 1)}</span>
                <span className="w-16 shrink-0 tabular-nums text-muted-foreground">{s.est ? '约 ' : ''}{String(s.time).slice(0, 5)}{String(s.time) >= '15:00' ? <span className="block text-[10px]">盘后</span> : null}</span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{nameOf(leg?.from || s.sellCode || heldAt(s.ts ?? 0, s.id))} → {nameOf(s.buyCode)}</span>
                  <span className="block truncate text-[11px] text-muted-foreground tabular-nums">
                    卖 {px3(leg?.sellPx ?? s.sellPx)}{leg?.partial ? ` × ${leg.sellShares.toLocaleString('zh-CN')}` : ''} · 买 {px3(leg?.buyPx ?? s.buyPx)}{leg ? ` × ${leg.buyShares.toLocaleString('zh-CN')}` : ''}
                  </span>
                </span>
                {leg?.single?.last ? <span className={`shrink-0 text-xs tabular-nums ${tone(leg.single.last.v)}`}>{signed(leg.single.last.v)}</span> : null}
                <Pencil className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
              </button>
            );
          })}
        </div>
        {draft ? (
          <div className="mt-2">
            <SwitchForm
              draft={draft} setDraft={setDraft} fromCode={draftFrom} pool={pool} nameOf={nameOf}
              marketSell={marketSell} marketBuy={marketBuy}
              onSave={saveDraft} onCancel={() => setDraft(null)} onDelete={draft.id ? removeDraft : null}
            />
          </div>
        ) : (
          <button type="button" onClick={addSwitch} disabled={!rec.startCode} className="mt-1 flex w-full items-center justify-center gap-1 rounded-lg border border-dashed border-border py-2 text-sm text-muted-foreground disabled:opacity-50">
            <Plus className="h-4 w-4" />添加一次换车
          </button>
        )}
        <div className="mt-2 text-[11px] text-muted-foreground">卖出份额不填就是全部卖出，可以分块、部分换；{sync === 'fail' ? '账户同步失败，先存在这台设备' : '已存到账户，换设备也能看'}；已扣双边佣金（万{commBps}）</div>
      </div>

      <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
        {legs.length ? (
          <div className="flex gap-1 overflow-x-auto text-xs">
            {[0, ...legs.map((l) => l.n)].map((n) => (
              <button key={n} type="button" onClick={() => setView(n)}
                className={`shrink-0 rounded-full border px-3 py-1 ${shownView === n ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground'}`}
              >{n ? `${mark(n)} 这一次` : '全天'}</button>
            ))}
            {nowPts.length > 1 ? (
              <button type="button" onClick={() => setView('now')}
                className={`shrink-0 rounded-full border px-3 py-1 ${shownView === 'now' ? 'border-foreground bg-foreground text-background' : 'border-border text-muted-foreground'}`}
              >截至现在</button>
            ) : null}
          </div>
        ) : null}
        {err ? <div className="mt-2 text-sm text-red-600">{err}</div> : null}
        {!rec.startCode || !(Number(rec.startShares) > 0) ? <div className="py-8 text-center text-sm text-muted-foreground">先填起始持仓和份额</div>
          : !sorted.length ? <div className="py-8 text-center text-sm text-muted-foreground">添加换车后显示曲线</div>
            : loading ? <div className="py-8 text-center text-sm text-muted-foreground">加载行情…</div>
              : result?.error ? <div className="py-8 text-center text-sm text-red-600">{result.error}</div>
                : !ok ? <div className="py-8 text-center text-sm text-muted-foreground">这一天没有价格数据</div>
                  : shownView === 'now' && nowPts.length > 1 ? <NowChart pts={nowPts} result={result} nameOf={nameOf} day={day} />
                  : shownView && shownView !== 'now' ? <LegChart leg={legs[shownView - 1]} nameOf={nameOf} />
                    : <AllChart result={result} nameOf={nameOf} />}
      </div>

      {ok ? (
        <div className="rounded-xl border border-border bg-card px-3 py-1 text-sm sm:px-4">
          {legs.map((l) => (
            <div key={l.n} className="flex gap-2 border-b border-dashed border-border py-2 tabular-nums">
              <span className="w-[4.5rem] shrink-0 font-medium">{mark(l.n)} {l.x >= 240 ? '盘后' : minuteLabel(l.x)}</span>
              <span className="min-w-0 flex-1">
                {nameOf(l.from)} → {nameOf(l.to)}：这一次到{endLabel}
                <span className={`ml-1 font-medium ${tone(l.single?.last?.v ?? 0)}`}>{verdict(l.single?.last?.v ?? 0)}</span>
                {l.single?.min?.v < 0 ? <span className="block text-[11px] text-muted-foreground">{minuteLabel(l.single.min.x)} 一度少赚 {yuan(l.single.min.v)} 元</span> : null}
                {toNow?.legs?.[l.n - 1] != null ? <span className="block text-[11px]">拿到现在（{nowSpan}）<span className={`font-medium ${tone(toNow.legs[l.n - 1])}`}>{verdict(toNow.legs[l.n - 1])}</span></span> : null}
              </span>
            </div>
          ))}
          <div className="flex gap-2 py-2 tabular-nums">
            <span className="w-[4.5rem] shrink-0 font-medium">{endLabel}</span>
            <span className="min-w-0 flex-1">
              一直拿{nameOf(result.startCode)} <span className={tone(last.base)}>{signed(last.base)}</span> 元，换了 {legs.length} 次
              <span className={`ml-1 font-semibold ${tone(last.mine)}`}>{signed(last.mine)} 元</span>
              <span className="block text-[11px] text-muted-foreground">换车合计{verdict(last.mine - last.base)}</span>
            </span>
          </div>
          {toNow ? (
            <div className="flex gap-2 border-t border-border py-2 tabular-nums">
              <span className="w-[4.5rem] shrink-0 font-medium">截至现在<span className="block text-[10px] font-normal text-muted-foreground">{nowSpan}</span></span>
              <span className="min-w-0 flex-1">
                一直拿{nameOf(result.startCode)} <span className={tone(toNow.base)}>{signed(toNow.base)}</span> 元，换完拿到现在
                <span className={`ml-1 font-semibold ${tone(toNow.mine)}`}>{signed(toNow.mine)} 元</span>
                <span className={`block font-medium ${tone(toNow.diff)}`}>换车合计{verdict(toNow.diff)}</span>
                <span className="block text-[11px] text-muted-foreground">按{nowAt ? ` ${nowAt} ` : ''}现价算，假设那天换完后一直拿着；不含分红</span>
              </span>
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
