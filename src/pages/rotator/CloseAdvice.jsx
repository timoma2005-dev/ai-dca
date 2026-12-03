import { closeAdvice, shortName } from './rotatorCharts.js';

// 收盘调仓提示：14:56 预估，15:01 按收盘价定信号；15:05–15:30 盘后固定价格按收盘价分块换（每块约 2 万，先卖后买），手动下单。只提示，不下单。
export default function CloseAdvice({ close, rows, holding, cheapest, gap }) {
  const name = (code) => {
    const r = (rows || []).find((x) => x.code === code);
    return r ? shortName(r.name, code) : code;
  };
  const view = close ? {
    ...close,
    holding_name: close.holding ? shortName(close.holding_name || '', close.holding) : null,
    cheapest_name: shortName(close.cheapest_name || '', close.cheapest)
  } : null;
  const advice = closeAdvice({ close: view, holding, cheapest, gap, holdingName: name(holding), cheapestName: name(cheapest) });
  if (!advice) return null;
  const hit = advice.action === 'switch';
  return (
    <div className={`rounded-xl border px-3 py-2 text-sm leading-6 tabular-nums sm:px-4 ${hit && advice.final ? 'border-orange-500/50 bg-orange-100/70 dark:bg-orange-500/15' : 'border-border bg-card'}`}>
      <div className="flex flex-wrap items-center gap-x-2">
        <span className="font-medium">收盘调仓</span>
        <span className="rounded bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{advice.final ? '今日收盘价已定' : '预估 · 15:01 按收盘价定'}</span>
      </div>
      <div className={hit && advice.final ? 'font-semibold' : ''}>{advice.text}</div>
      {close?.composite?.code ? (
        <div className="text-xs">
          合成分建议：过阈值的 {close.composite.candidates} 只里换到 <span className="font-medium">{name(close.composite.code)}</span>（合成第 {close.composite.rank}，偏离差 {close.composite.gap_bps}bp）
          {close.composite.code !== close.cheapest ? '，与偏离最低不同' : ''}
        </div>
      ) : null}
      {hit && advice.final ? <div className="text-xs text-muted-foreground">集合竞价不卖。15:05–15:30 盘后按收盘价分块换：每次先卖约 2 万，成交后用这笔钱买入，循环到换完，需自己下单。卖不出去就是没换，最多剩一块现金过夜。</div> : null}
    </div>
  );
}
