import { useEffect, useState } from 'react';
import { getComposite } from './rotatorApi.js';

// 实盘表现：收盘合成分（close_composite.py，模型冻结于 2026-12-03）每天记录。
// 合成分 = 收盘偏离、尾盘 14:00 起相对变化、溢价（收盘价/T-2 净值）减 20 日均值、近 5 日相对涨跌，四项在 12 只里的排名等权平均；越低越便宜。
// 用法：偏离差过阈值的候选里挑合成分最低的。这里对比「合成分最低」与「偏离最低」次日相对 12 只中位的涨幅，以及两个虚拟账户。
const fmt = (v, n = 1) => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(n)}`);
const pct = (v) => (v ? `${v >= 1 ? '+' : ''}${((v - 1) * 100).toFixed(2)}%` : '—');
const tone = (v) => (v > 0 ? 'text-red-600' : v < 0 ? 'text-emerald-600' : '');

export default function LivePerf() {
  const [perf, setPerf] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    const c = new AbortController();
    getComposite(c.signal).then((p) => { setPerf(p); setError(''); }).catch((e) => { if (e?.name !== 'AbortError') setError(e?.message || '读取失败'); });
    return () => c.abort();
  }, []);
  if (error) return <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>;
  if (!perf) return <div className="px-1 py-4 text-sm text-muted-foreground">读取中…</div>;
  const today = perf.today;
  const codes = today?.codes || {};
  const order = Object.keys(codes).filter((c) => codes[c].rank).sort((a, b) => codes[a].rank - codes[b].rank);
  const name = (c) => codes[c]?.name || c;
  const t = perf.tracks || {};
  const bt = perf.backtest || {};
  return (
    <div className="space-y-3 text-sm tabular-nums">
      <div className="rounded-xl border border-border bg-card px-3 py-2 sm:px-4">
        <div className="font-medium">次日相对 12 只中位（{perf.start} 起实盘）</div>
        <div className="mt-1 grid grid-cols-3 gap-2 text-xs sm:text-sm">
          <div />
          <div className="text-muted-foreground">合成分最低</div>
          <div className="text-muted-foreground">偏离最低</div>
          <div className="text-muted-foreground">实盘</div>
          <div className={tone(perf.comp?.avg)}>{perf.comp?.n ? `${fmt(perf.comp.avg)}bp · 胜 ${perf.comp.win}% · ${perf.comp.n} 天` : '等第一个交易日'}</div>
          <div className={tone(perf.dev?.avg)}>{perf.dev?.n ? `${fmt(perf.dev.avg)}bp · 胜 ${perf.dev.win}%` : '—'}</div>
          <div className="text-muted-foreground">回测验证期</div>
          <div>{bt.test_comp ? `${fmt(bt.test_comp[0])}bp · 胜 ${bt.test_comp[1]}%` : '—'}</div>
          <div>{bt.test_dev ? `${fmt(bt.test_dev[0])}bp · 胜 ${bt.test_dev[1]}%` : '—'}</div>
        </div>
      </div>

      <div className="rounded-xl border border-border bg-card px-3 py-2 sm:px-4">
        <div className="font-medium">虚拟账户（{perf.start} 收盘持 {name(perf.start_hold)}，偏离差 ≥ {perf.track_th}bp 才换，收盘价成交，佣金万 0.5）</div>
        <div className="mt-1 grid grid-cols-4 gap-2 text-xs sm:text-sm">
          <div />
          <div className="text-muted-foreground">现持</div>
          <div className="text-muted-foreground">换车</div>
          <div className="text-muted-foreground">相对等权 / 一直拿</div>
          {[['comp', '换到合成分最低'], ['dev', '换到偏离最低']].map(([k, label]) => (
            <div key={k} className="contents">
              <div className="text-muted-foreground">{label}</div>
              <div>{name(t[k]?.held)}</div>
              <div>{t[k]?.switches ?? 0} 次</div>
              <div>{pct(t[k]?.vs_ew)} / {pct(t[k]?.vs_start)}</div>
            </div>
          ))}
        </div>
      </div>

      {order.length ? (
        <div className="rounded-xl border border-border bg-card px-3 py-2 sm:px-4">
          <div className="font-medium">{today.day} 收盘合成分</div>
          <div className="mt-1 overflow-x-auto">
            <table className="w-full text-xs sm:text-sm">
              <thead className="text-muted-foreground">
                <tr><th className="py-1 text-left font-normal">基金</th><th className="text-right font-normal">合成</th><th className="text-right font-normal">偏离</th><th className="text-right font-normal">尾盘</th><th className="text-right font-normal">溢价差</th><th className="text-right font-normal">5 日</th></tr>
              </thead>
              <tbody>
                {order.map((c) => (
                  <tr key={c} className="border-t border-border/60">
                    <td className="py-1">{codes[c].rank}. {codes[c].name}</td>
                    <td className="text-right">{fmt(codes[c].comp, 2)}</td>
                    <td className="text-right">{fmt(codes[c].dev)}</td>
                    <td className="text-right">{fmt(codes[c].tail60)}</td>
                    <td className="text-right">{fmt(codes[c].prem20)}</td>
                    <td className="text-right">{fmt(codes[c].rel5d)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">单位 bp；合成为四项排名平均（-1 最便宜）。溢价用 T-2 净值（{today.nav_day || '—'}），减自身 20 日均值。</div>
        </div>
      ) : null}

      {perf.days?.length ? (
        <div className="rounded-xl border border-border bg-card px-3 py-2 sm:px-4">
          <div className="font-medium">每日记录</div>
          <table className="mt-1 w-full text-xs sm:text-sm">
            <thead className="text-muted-foreground">
              <tr><th className="py-1 text-left font-normal">日期</th><th className="text-left font-normal">合成最低</th><th className="text-right font-normal">次日</th><th className="text-left font-normal pl-2">偏离最低</th><th className="text-right font-normal">次日</th></tr>
            </thead>
            <tbody>
              {[...perf.days].reverse().map((d) => (
                <tr key={d.day} className="border-t border-border/60">
                  <td className="py-1">{d.day.slice(5)}</td>
                  <td>{name(d.comp_pick)}</td>
                  <td className={`text-right ${tone(d.comp_rel)}`}>{fmt(d.comp_rel)}</td>
                  <td className="pl-2">{name(d.dev_pick)}</td>
                  <td className={`text-right ${tone(d.dev_rel)}`}>{fmt(d.dev_rel)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      <div className="px-1 text-xs text-muted-foreground">每个交易日 15:02 计算（15:40 落库后复核），只记录不下单。</div>
    </div>
  );
}
