import { closeAdvice, closePlan, shortName } from './rotatorCharts.js';
import { FoldClose, FoldLine } from './Fold.jsx';

// 收盘调仓：14:56 预估，14:57–15:00 按收盘集合竞价虚拟撮合价实时算（提示同时挂买卖单），15:01 按收盘价定。只给一句结论 + 一句依据；要换时提示盘后先看目标有没有卖单，再分块先买后卖（买不进就是没换，不会空仓过夜）。只提示，不下单。
const hhmmss = (ts) => (ts ? new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '');

// 盘后操作那一句：服务器每 10 秒拉一次目标那只的盘后挂单
function BookLine({ plan }) {
  const b = plan.book;
  const from = plan.from.join('、');
  const t = plan.target;
  const step = `先用现金买一块约 2 万 ${t}，成交后再卖同样金额的 ${from}，循环`;
  let cls = '';
  let text = `15:05 盘后开始后先看 ${t} 有没有卖单：有就${step}；没有卖单就不换。`;
  if (b?.state === 'ok') {
    cls = 'text-emerald-700 dark:text-emerald-400';
    text = `${hhmmss(b.at)} ${t} 有 ${b.ask} 手卖单（约 ${b.askWan} 万），可以${step}。`;
  } else if (b?.state === 'empty') {
    cls = 'text-red-700 dark:text-red-400';
    text = `${hhmmss(b.at)} ${t} 没有卖单，买单排了 ${b.bid} 手（约 ${b.bidWan} 万）。先别买也别卖，有卖单了这里会变。`;
  } else if (b?.state === 'unknown') {
    text = `${t} 盘口没拉到，自己看一下有没有卖单：有就${step}；没有就不换。`;
  } else if (b?.state === 'closed') {
    text = `盘后已收市，${t} 今天盘后成交 ${b.ahLots ?? '—'} 手。`;
  }
  return <div className={`mt-1 border-t border-orange-500/20 pt-1 text-xs font-medium ${cls}`}>{text}</div>;
}

// 14:57–15:00 收盘集合竞价：按虚拟撮合价算的结果，提示同时挂买卖单（挂了撤不了）
function AuctionLine({ plan, at }) {
  const o = plan.orders;
  const sells = (o?.sells || []).map((s) => `卖 ${s.name} 限价 ${s.px ?? '低 1%'}`).join('、');
  const text = o
    ? `${hhmmss(at)} 按虚拟撮合价：14:59:30 前同时挂 买 ${plan.target} 限价 ${o.buy}、${sells}，都按收盘价成交。挂了撤不了，最后几秒价格还会变。`
    : `${hhmmss(at)} 按虚拟撮合价：14:59:30 前同时挂买 ${plan.target}、卖 ${plan.from.join('、')}，买价高 1%、卖价低 1%。挂了撤不了。`;
  return <div className="mt-1 border-t border-orange-500/20 pt-1 text-xs font-medium text-orange-800 dark:text-orange-300">{text}</div>;
}

export default function CloseAdvice({ close, rows, holding, cheapest, gap, fold }) {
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
  const strong = hit && (plan.final || plan.auction);
  const blocked = plan.book?.state === 'empty';
  const comp = close?.composite?.code && close.composite.code !== close.cheapest ? name(close.composite.code) : null;
  if (fold && !fold.open) return <FoldLine title="收盘调仓" summary={plan.head} onOpen={fold.toggle} />;
  return (
    <div className={`rounded-xl border px-3 py-2.5 text-sm leading-6 tabular-nums sm:px-4 ${strong && !blocked ? 'border-orange-500/50 bg-orange-100/70 dark:bg-orange-500/15' : strong ? 'border-red-500/40 bg-red-50 dark:bg-red-500/10' : 'border-border bg-card'}`}>
      <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
        <span className="font-medium text-foreground">收盘调仓</span>
        <span className="rounded bg-muted px-1.5 py-0.5">{plan.final ? '按收盘价 · 已定' : plan.auction ? `竞价虚拟价 ${hhmmss(close.at)} · 15:01 定` : '14:56 预估 · 15:01 定'}</span>
      </div>
      <div className={`mt-0.5 text-base font-semibold ${blocked ? 'text-red-700 dark:text-red-400' : strong ? 'text-orange-700 dark:text-orange-400' : ''}`}>{plan.head}</div>
      <div className="text-muted-foreground">{plan.detail}</div>
      {strong && plan.auction ? <AuctionLine plan={plan} at={close.at} /> : strong ? <BookLine plan={plan} /> : null}
      {comp ? <div className="text-xs text-muted-foreground">合成分更推荐 {comp}</div> : null}
      {fold ? <FoldClose onClose={fold.toggle} /> : null}
    </div>
  );
}
