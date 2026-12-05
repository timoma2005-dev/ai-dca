import { useEffect, useState } from 'react';
import { apiUrl } from '../../app/apiBase.js';
import { authHeaders, rotatorPath } from './rotatorApi.js';
import { shortName } from './rotatorCharts.js';

// 周反转提示（只提示，不下单）：本周涨幅 = 现价（或最近收盘）/ 上周最后一个交易日收盘。
// 规则来自周线回测：周五收盘前，持仓本周涨幅比最弱者高 ≥ 阈值（1%）就切到最弱的，之后一直拿到下次信号，不切回。
const REFRESH_MS = 60000;
const pct = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);

function advice(w, name) {
  const weak = w.rows[0];
  if (!w.holding) return `本周最弱：${name(weak.code)} ${pct(weak.ret_pct)}。设置持仓后可判断是否切换。`;
  if (w.holding === weak.code) return `持仓 ${name(w.holding)} 就是本周最弱，不动。`;
  if (w.gap_pct === undefined) return `本周最弱：${name(weak.code)} ${pct(weak.ret_pct)}（持仓不在池内）。`;
  const base = `持仓 ${name(w.holding)} 比最弱 ${name(weak.code)} 高 ${w.gap_pct.toFixed(2)}%`;
  if (!w.signal) return `${base}，不到 ${w.threshold_pct}%，不切。`;
  if (w.live && w.is_friday) return `${base}，已过 ${w.threshold_pct}%：收盘前切到 ${name(weak.code)}，之后一直拿着。`;
  if (w.live) return `${base}，周五收盘前仍 ≥ ${w.threshold_pct}% 再切。`;
  return `${base}，按上周五收盘已满足 ${w.threshold_pct}%。`;
}

export default function WeeklyReversal({ pool, holding }) {
  const [w, setW] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await fetch(apiUrl(rotatorPath('/api/rotator/weekly', pool)), {
          method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', cache: 'no-store'
        });
        const json = await res.json().catch(() => ({}));
        if (alive && res.ok) setW(json?.weekly || null);
      } catch { /* 下次再取 */ }
    };
    load();
    const t = setInterval(load, REFRESH_MS);
    return () => { alive = false; clearInterval(t); };
  }, [pool, holding]);
  if (!w?.rows?.length) return null;
  const name = (code) => shortName(w.rows.find((r) => r.code === code)?.name || '', code);
  const hit = w.signal && w.live && w.is_friday;
  return (
    <div className={`rounded-xl border px-3 py-2 text-sm leading-6 tabular-nums sm:px-4 ${hit ? 'border-orange-500/50 bg-orange-100/70 dark:bg-orange-500/15' : 'border-border bg-card'}`}>
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium">周五换车</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">本周涨幅 · 对比 {w.ref_day.slice(5)} 收盘{w.live ? ' · 实时' : ` · 截至 ${w.end_day.slice(5)}`}</span>
      </div>
      <div className={hit ? 'font-semibold' : ''}>{advice(w, name)}</div>
      <div className="mt-1 flex flex-wrap gap-x-3 text-xs text-muted-foreground">
        {w.rows.map((r) => (
          <span key={r.code} className={r.code === w.holding ? 'font-medium text-foreground' : ''}>{name(r.code)} {pct(r.ret_pct)}</span>
        ))}
      </div>
    </div>
  );
}
