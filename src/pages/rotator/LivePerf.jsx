import { useEffect, useState } from 'react';
import { getComposite } from './rotatorApi.js';

// 实盘表现：收盘合成分（close_composite.py，纳指冻结于 2026-12-03、标普500 冻结于 2026-12-04）每天记录。
// 池子由 poolKey 决定（ndx 12 只 / sp500 4 只），「N 只」按当天记录里的只数显示。
// 合成分 = 收盘相对位置、尾盘 14:00 起变化、溢价（收盘价/T-2 净值）减 20 日均值、近 5 日相对涨跌，四项在 12 只里的排名等权平均；-1 最便宜，+1 最贵。
// 用法：偏离差过阈值的候选里挑合成分最低的。实盘对比「合成最便宜」与「偏离最低」次日比 12 只中位多涨多少。
const fmt = (v, n = 1) => (v === null || v === undefined || Number.isNaN(v) ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(n)}`);
const pct = (v) => (v ? `${v >= 1 ? '+' : ''}${((v - 1) * 100).toFixed(2)}%` : '—');
const tone = (v) => (v > 0 ? 'text-red-600' : v < 0 ? 'text-emerald-600' : '');
const card = 'rounded-xl border border-border bg-card px-3 py-2 sm:px-4';

export default function LivePerf({ close, poolKey = 'ndx' }) {
  const [perf, setPerf] = useState(null);
  const [error, setError] = useState('');
  const [detail, setDetail] = useState(false);
  useEffect(() => {
    const c = new AbortController();
    getComposite(c.signal, poolKey).then((p) => { setPerf(p); setError(''); }).catch((e) => { if (e?.name !== 'AbortError') setError(e?.message || '读取失败'); });
    return () => c.abort();
  }, [poolKey]);
  if (error) return <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div>;
  if (!perf) return <div className="px-1 py-4 text-sm text-muted-foreground">读取中…</div>;
  const today = perf.today;
  const codes = today?.codes || {};
  const order = Object.keys(codes).filter((c) => codes[c].rank).sort((a, b) => codes[a].rank - codes[b].rank);
  const name = (c) => codes[c]?.name || c;
  const t = perf.tracks || {};
  const bt = perf.backtest || {};
  const n = Object.keys(codes).length || (poolKey === 'sp500' ? 4 : 12);
  const btParts = [
    bt.test_comp ? `便宜度 ${fmt(bt.test_comp[0])}bp${bt.test_comp[1] != null ? `、胜 ${bt.test_comp[1]}%` : ''}` : null,
    bt.test_dev ? `偏离 ${fmt(bt.test_dev[0])}bp${bt.test_dev[1] != null ? `、胜 ${bt.test_dev[1]}%` : ''}` : null,
    bt.all_comp ? `近一年便宜度 ${fmt(bt.all_comp[0])}bp、胜 ${bt.all_comp[1]}%` : null
  ].filter(Boolean);
  const comp = close?.composite;
  const sameDay = close?.day && today?.day === close.day;

  let advice = null;
  if (sameDay && close.holding) {
    if (!close.switch) advice = <>你持 <b>{name(close.holding)}</b>，偏离差 {fmt(close.gap_bps)}bp，没过 {close.enter}bp 门槛，<b>不换</b>。</>;
    else if (comp?.code) advice = <>你持 <b>{name(close.holding)}</b>，偏离差过 {close.enter}bp 的有 {comp.candidates} 只，其中最便宜的是 <b>{name(comp.code)}</b>（排第 {comp.rank}）→ <b>换 {name(comp.code)}</b>{comp.code !== close.cheapest ? `；只看偏离会换 ${name(close.cheapest)}` : ''}。</>;
  }

  return (
    <div className="space-y-3 text-sm leading-6 tabular-nums">
      <div className={card}>
        <div className="font-medium">{today?.day || ''} 收盘建议</div>
        <div>{advice || '先在上方设置持仓；每个交易日 15:02 出结果。'}</div>
        <div className="text-xs text-muted-foreground">规则：先看偏离差够不够门槛（决定换不换），再在够门槛的几只里挑「便宜度」排名最前的（决定换哪只）。只提示，不下单。</div>
      </div>

      <div className={card}>
        <div className="font-medium">实盘记录（{perf.start} 起）</div>
        {perf.comp?.n ? (
          <div>
            按便宜度选的，次日平均比 {n} 只中位多涨 <span className={tone(perf.comp.avg)}>{fmt(perf.comp.avg)}bp</span>，{perf.comp.win}% 的天跑赢；
            只按偏离选的 <span className={tone(perf.dev.avg)}>{fmt(perf.dev.avg)}bp</span>、{perf.dev.win}%（共 {perf.comp.n} 天）。
          </div>
        ) : <div>还没有结果，下一个交易日收盘后出第一天。</div>}
        {btParts.length ? <div className="text-xs text-muted-foreground">回测参考：{btParts.join('；')}。</div> : null}
        {perf.days?.length ? (
          <table className="mt-1 w-full text-xs sm:text-sm">
            <thead className="text-muted-foreground">
              <tr><th className="py-1 text-left font-normal">日期</th><th className="text-left font-normal">便宜度选</th><th className="text-right font-normal">次日</th><th className="pl-2 text-left font-normal">偏离选</th><th className="text-right font-normal">次日</th></tr>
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
        ) : null}
      </div>

      <div className={card}>
        <div className="font-medium">模拟账户（{perf.start} 从 {name(perf.start_hold)} 起，门槛 {perf.track_th}bp）</div>
        {[['comp', '按便宜度换'], ['dev', '按偏离换']].map(([k, label]) => (
          <div key={k}>
            {label}：现持 <b>{name(t[k]?.held)}</b>，换了 {t[k]?.switches ?? 0} 次，比一直拿 {name(perf.start_hold)} <span className={tone((t[k]?.vs_start || 1) - 1)}>{pct(t[k]?.vs_start)}</span>
          </div>
        ))}
        <div className="text-xs text-muted-foreground">收盘价成交、佣金万 0.5，不考虑盘后成交不了的情况。</div>
      </div>

      {order.length ? (
        <div className={card}>
          <div className="flex items-center justify-between">
            <span className="font-medium">{today.day} 便宜度排名</span>
            <button type="button" className="text-xs text-primary" onClick={() => setDetail(!detail)}>{detail ? '收起明细' : '看四项明细'}</button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs sm:text-sm">
              <thead className="text-muted-foreground">
                <tr>
                  <th className="py-1 text-left font-normal">基金</th>
                  <th className="text-right font-normal">便宜度</th>
                  {detail ? <><th className="text-right font-normal">收盘位置</th><th className="text-right font-normal">尾盘</th><th className="text-right font-normal">溢价变化</th><th className="text-right font-normal">5 日</th></> : null}
                </tr>
              </thead>
              <tbody>
                {order.map((c) => (
                  <tr key={c} className={`border-t border-border/60 ${c === close?.holding ? 'font-medium' : ''}`}>
                    <td className="py-1">{codes[c].rank}. {codes[c].name}{c === close?.holding ? '（持有）' : ''}</td>
                    <td className="text-right">{fmt(codes[c].comp, 2)}</td>
                    {detail ? <><td className="text-right">{fmt(codes[c].dev)}</td><td className="text-right">{fmt(codes[c].tail60)}</td><td className="text-right">{fmt(codes[c].prem20)}</td><td className="text-right">{fmt(codes[c].rel5d)}</td></> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            便宜度 -1 最便宜、+1 最贵，是四项各自排名的平均。{detail ? `四项（bp，越负越便宜）：收盘位置 = 收盘相对 ${n} 只的位置减今天中位；尾盘 = 14:00 到收盘这段相对涨跌；溢价变化 = 溢价（用 ${today.nav_day || 'T-2'} 净值）减自己 20 日平均；5 日 = 近 5 天相对涨跌。收盘位置和看板的偏离算法不同，数值不一样。` : ''}
          </div>
        </div>
      ) : null}
    </div>
  );
}
