import { useEffect, useState } from 'react';
import { apiUrl } from '../../app/apiBase.js';
import { authHeaders, rotatorPath } from './rotatorApi.js';
import { shortName } from './rotatorCharts.js';
import { OPEN_DIP_REFRESH_MS, openDipView } from './openDip.js';
import { FoldClose, FoldLine } from './Fold.jsx';

const pct = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);
const px = (v) => (v ? v.toFixed(3) : '—');
const TONE = {
  go: ['border-orange-500/50 bg-orange-100/70 dark:bg-orange-500/15', 'bg-orange-500 text-white'],
  alert: ['border-red-500/60 bg-red-100/70 dark:bg-red-500/15', 'bg-red-600 text-white'],
  stop: ['border-border bg-card', 'bg-muted text-muted-foreground'],
  wait: ['border-border bg-card', 'bg-muted text-foreground'],
  done: ['border-border bg-card', 'bg-muted text-muted-foreground']
};

export function OpenDipView({ od, fold }) {
  const v = openDipView(od);
  if (!v) return null;
  const [box, tagCls] = TONE[v.tone] || TONE.wait;
  if (fold && !fold.open) return <FoldLine title="10:30 开盘回落" summary={`${v.tag} · NQ ${pct(v.nq)}`} onOpen={fold.toggle} tone={v.tone === 'go' || v.tone === 'alert' ? box : ''} />;
  const priced = v.rows.some((r) => r.p0);
  const strong = v.tone === 'go' || v.tone === 'alert';
  return (
    <div className={`rounded-xl border px-3 py-3 text-sm tabular-nums sm:px-4 ${box}`}>
      <div className="flex items-center gap-2">
        <span className="font-medium">10:30 开盘回落</span>
        <span className="text-xs text-muted-foreground">NQ {od.prev_day?.slice(5) || '昨'} 15:00 起</span>
        <span className={`ml-auto rounded-full px-2.5 py-0.5 text-sm font-semibold ${tagCls}`}>{v.tag}</span>
      </div>
      <div className="mt-2 flex items-baseline gap-2">
        <span className="text-xs text-muted-foreground">{v.nqLabel}</span>
        <span className={`text-2xl font-bold ${v.nq > 0 ? 'text-red-600' : v.nq < 0 ? 'text-emerald-600' : ''}`}>{pct(v.nq)}</span>
        <span className="text-xs text-muted-foreground">跌 0~3% 触发</span>
      </div>
      {v.lines.map((t, i) => <div key={i} className={`mt-1 ${strong && i === 0 ? 'font-semibold' : ''}`}>{t}</div>)}
      {priced ? (
        <table className="mt-2 w-full text-right text-xs">
          <thead className="text-muted-foreground">
            <tr><th className="text-left font-normal">基金</th><th className="font-normal">P0</th><th className="font-normal">买回价</th><th className="font-normal">最低</th><th className="font-normal">状态</th></tr>
          </thead>
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.code} className={r.held ? 'font-medium' : 'text-muted-foreground'}>
                <td className="py-0.5 text-left">{shortName(r.name, r.code)}</td>
                <td>{px(r.p0)}</td>
                <td className="font-semibold">{px(r.target)}</td>
                <td>{px(r.low)}</td>
                <td className={r.hit ? 'text-emerald-600' : ''}>{r.hit ? `${r.hit_at} 打到` : '未到'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      <div className="mt-2 text-xs text-muted-foreground">
        只提示，不下单。是否打到按行情最低价估算，以实际成交为准。每笔低于约 18 万先算 5 元佣金。{od.nq_src ? ` NQ：${od.nq_src}。` : ''}
      </div>
      {fold ? <FoldClose onClose={fold.toggle} /> : null}
    </div>
  );
}

export default function OpenDipCard({ pool, holdings, fold }) {
  const [od, setOd] = useState(null);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      try {
        const res = await fetch(apiUrl(rotatorPath('/api/rotator/open-dip', pool)), {
          method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', cache: 'no-store'
        });
        const json = await res.json().catch(() => ({}));
        if (alive && res.ok) setOd(json?.open_dip || null);
      } catch { /* 下次再取 */ }
    };
    load();
    const t = setInterval(load, OPEN_DIP_REFRESH_MS);
    return () => { alive = false; clearInterval(t); };
  }, [pool, holdings]);
  return <OpenDipView od={od} fold={fold} />;
}
