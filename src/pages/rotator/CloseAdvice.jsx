import { closeAdvice, closePlan, shortName } from './rotatorCharts.js';

// 收盘调仓：14:56 预估，15:01 按收盘价定。只给一句结论 + 一句依据；要换时提示盘后先看目标有没有卖单，再分块先买后卖（买不进就是没换，不会空仓过夜）。只提示，不下单。
export default function CloseAdvice({ close, rows, holding, cheapest, gap }) {
  const name = (code) => {
    const r = (rows || []).find((x) => x.code === code);
    return r ? shortName(r.name, code) : code;
  };
  const plan = closePlan(close);
  if (!plan) {
    const live = closeAdvice({ holding, cheapest, gap, holdingName: name(holding), cheapestName: name(cheapest) });
    if (!live) return null;
    return (
      <div className="rounded-xl border border-border bg-card px-3 py-2 text-sm leading-6 sm:px-4">
        <span className="font-medium">收盘调仓</span>
        <span className="ml-2 text-muted-foreground">{live.text}</span>
      </div>
    );
  }
  const hit = plan.action === 'switch';
  const strong = hit && plan.final;
  const comp = close?.composite?.code && close.composite.code !== close.cheapest ? name(close.composite.code) : null;
  return (
    <div className={`rounded-xl border px-3 py-2.5 text-sm leading-6 tabular-nums sm:px-4 ${strong ? 'border-orange-500/50 bg-orange-100/70 dark:bg-orange-500/15' : 'border-border bg-card'}`}>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">收盘调仓</span>
        <span className="rounded bg-muted px-1.5 py-0.5">{plan.final ? '按收盘价 · 已定' : '14:56 预估 · 15:01 定'}</span>
      </div>
      <div className={`mt-0.5 text-base font-semibold ${strong ? 'text-orange-700 dark:text-orange-400' : ''}`}>{plan.head}</div>
      <div className="text-muted-foreground">{plan.detail}</div>
      {strong ? (
        <div className="mt-1 border-t border-orange-500/20 pt-1 text-xs">
          15:05 后先看 {plan.target} 有没有卖单：有就先用现金买一块约 2 万，成交后再卖同样金额的 {plan.from.join('、')}，循环；没有卖单就不换。
        </div>
      ) : null}
      {comp ? <div className="text-xs text-muted-foreground">合成分更推荐 {comp}</div> : null}
    </div>
  );
}
