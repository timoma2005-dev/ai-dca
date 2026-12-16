import { useEffect } from 'react';
import { deviationBars, emptyHint, inLunch, premSummary, quoteRows, shanghaiDay, shortName } from './rotatorCharts.js';
import { poolStoreKey } from './rotatorApi.js';

const LAST_KEY = 'aidca.rotator.lastbars.v1';
function loadLast(pool) { try { return JSON.parse(localStorage.getItem(poolStoreKey(LAST_KEY, pool)) || 'null'); } catch { return null; } }

const pct = (bps, d = 2) => `${bps > 0 ? '+' : bps < 0 ? '−' : ''}${Math.abs(bps / 100).toFixed(d)}%`;
const chgText = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v).toFixed(2)}%`);
// A 股习惯：涨红跌绿
const chgCls = (v) => (v > 0 ? 'text-red-600 dark:text-red-400' : v < 0 ? 'text-emerald-600 dark:text-emerald-400' : 'text-muted-foreground');
const GRID = 'grid-cols-[3.5rem_3rem_3.25rem_1fr_1fr] sm:grid-cols-[4.5rem_3.5rem_4rem_1fr_1fr]';
const px3 = (v) => (Number.isFinite(Number(v)) && v !== null ? Number(v).toFixed(3) : '—');

function Summary({ bars, holdings, cheapest, enter, auction }) {
  const c = bars.find((b) => b.code === cheapest);
  if (!c) return null;
  const hs = bars.filter((b) => holdings.includes(b.code));
  const head = <div>最便宜：<b>{c.name}</b> {px3(c.price)}，比今天基准便宜 {Math.abs(c.dev / 100).toFixed(2)}%</div>;
  if (!hs.length) return <>{head}<div className="text-xs text-muted-foreground">未设置持仓</div></>;
  const th = Number.isFinite(enter) ? `${(enter / 100).toFixed(2)}%` : '—';
  return (
    <>
      {head}
      {hs.map((h) => {
        if (h.code === c.code) return <div key={h.code}>{h.name} 已是最便宜的 → <b>不换</b></div>;
        const gap = h.dev - c.dev;
        const hit = Number.isFinite(enter) && gap >= enter;
        return <div key={h.code}>{h.name} 比它贵 <b>{(gap / 100).toFixed(2)}%</b> → {hit ? <b className="text-orange-700">换</b> : '不换'}</div>;
      })}
      <div className="text-xs text-muted-foreground">{auction ? '收盘阈值' : '盘中阈值'} {th}</div>
    </>
  );
}

// 午休时后端只剩上午最后一笔留档；万一也没有，就用本机记下的上午最后一次有效数据
export default function DeviationBars(props) {
  const live = deviationBars(props.rows).length > 0;
  const { rows, cheapest, at, pool } = props;
  useEffect(() => {
    if (!live) return;
    try { localStorage.setItem(poolStoreKey(LAST_KEY, pool), JSON.stringify({ day: shanghaiDay(), rows, cheapest, at })); } catch { /* 隐私模式 */ }
  }, [live, rows, cheapest, at, pool]);
  const lunch = inLunch();
  const last = !live && lunch ? loadLast(pool) : null;
  const use = last?.day === shanghaiDay() ? { ...props, ...last } : props;
  return <Bars {...use} lunch={lunch} />;
}

function Bars({ rows, quotes, holdings = [], cheapest, enter, at, lunch, auction, closeEnter, halted = [] }) {
  const bars = deviationBars(rows);
  if (!bars.length) {
    const [title, sub] = emptyHint();
    const qs = quoteRows(quotes);
    if (qs.length) return <QuoteList rows={qs} holdings={holdings} title={title} />;
    return (
      <div className="rounded-xl border border-dashed border-border bg-card px-4 py-10 text-center">
        <div className="text-base font-medium">{title}</div>
        <div className="mt-1 text-sm text-muted-foreground">{sub}</div>
      </div>
    );
  }
  return (
    <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="text-sm font-medium">
        {lunch ? <span className="mr-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">午休中 · 13:00 恢复</span> : null}
        {auction ? <span className="mr-1 rounded bg-orange-100 px-1.5 py-0.5 text-xs font-normal text-orange-800 dark:bg-orange-500/15 dark:text-orange-300">收盘竞价 · 虚拟撮合价</span> : null}
        <span className="tabular-nums">{at || '—'}</span> 各只比今天的基准贵/便宜多少
      </div>
      <div className="mt-1 text-xs text-muted-foreground">
        每只只和自己今天的基准溢价比
      </div>
      {halted.length ? (
        <div className="mt-1 text-xs text-amber-700 dark:text-amber-400">
          {halted.map((h) => shortName(h.name, h.code)).join('、')} 停牌中，已暂时移出，复牌后自动加回
        </div>
      ) : null}
      <div className={`mt-3 grid ${GRID} whitespace-nowrap px-1 text-[11px] font-medium sm:text-xs`}>
        <div className="text-muted-foreground">基金</div>
        <div className="text-muted-foreground">现价</div>
        <div className="text-muted-foreground">涨跌</div>
        <div className="pr-1 text-right text-sky-700">← 便宜</div>
        <div className="pl-1 text-orange-700">贵 →</div>
      </div>
      <div className="mt-1 space-y-0.5 text-sm tabular-nums">
        {bars.map((b) => {
          const held = holdings.includes(b.code);
          const cheap = b.code === cheapest;
          const w = `${Math.max(b.ratio * 62, 2)}%`;
          return (
            <div
              key={b.code}
              className={`grid ${GRID} items-center whitespace-nowrap rounded px-1 py-0.5 ${cheap ? 'bg-amber-100/70 dark:bg-amber-500/15' : held ? 'bg-sky-100/70 dark:bg-sky-500/15' : ''}`}
              title={`${b.code} 现价 ${px3(b.price)} · 基准 ${px3(b.basePx)}`}
            >
              <div className={`truncate ${cheap || held ? 'font-semibold' : ''}`}>{b.name}</div>
              <div className="text-xs text-muted-foreground">{px3(b.price)}</div>
              <div className={`text-xs ${chgCls(b.chg)}`}>{chgText(b.chg)}</div>
              <div className="flex items-center justify-end gap-1 border-r border-foreground/70 pr-0.5">
                {b.dev < 0 ? (
                  <>
                    <span className={`text-xs ${cheap ? 'font-semibold' : ''}`}>{pct(b.dev)}</span>
                    <span className="h-3.5 rounded-sm border border-sky-900/60 bg-sky-300/80" style={{ width: w }} />
                  </>
                ) : held ? <span className="text-xs font-semibold">我拿着 →</span> : null}
              </div>
              <div className="flex items-center gap-1 pl-0.5">
                {b.dev >= 0 ? (
                  <>
                    <span className="h-3.5 rounded-sm border border-orange-900/60 bg-orange-200" style={{ width: w }} />
                    <span className={`text-xs ${held ? 'font-semibold' : ''}`}>{pct(b.dev)}</span>
                  </>
                ) : cheap ? <span className="text-xs font-semibold">← 最便宜</span> : held ? <span className="text-xs font-semibold">← 我拿着</span> : null}
              </div>
            </div>
          );
        })}
      </div>
      <div className="mt-3 rounded-lg bg-amber-100/60 px-3 py-2 text-sm leading-6 tabular-nums dark:bg-amber-500/10">
        <Summary bars={bars} holdings={holdings} cheapest={cheapest} enter={auction && Number.isFinite(closeEnter) ? closeEnter : enter} auction={auction} />
      </div>
    </div>
  );
}

// 还没有偏离（盘前、10:30 基准没出来、轮动没跑）：照样列现价、今天涨跌和实时溢价
const premText = (v) => (v === null || v === undefined ? '—' : `${v.toFixed(2)}%`);
function PremSummary({ rows, holdings }) {
  const s = premSummary(rows, holdings);
  if (!s) return null;
  return (
    <div className="mt-3 rounded-lg bg-amber-100/60 px-3 py-2 text-sm leading-6 tabular-nums dark:bg-amber-500/10">
      <div>在交易的 {s.count} 只里溢价最低：<b>{s.low.name}</b> {premText(s.low.prem)}</div>
      {s.held.map((h) => (
        <div key={h.code}>
          {h.halted ? `${h.name} 停牌中` : h.self ? `${h.name} 就是溢价最低的` : <>{h.name} 比它高 <b>{h.gap.toFixed(2)}</b> 个百分点</>}
        </div>
      ))}
      <div className="text-xs text-muted-foreground">
        {s.halted ? `${s.halted} 只停牌，一般 10:30 复牌。` : ''}溢价按基金公司 IOPV 算，仅供参考，换不换看 10:30 后的偏离
      </div>
    </div>
  );
}

function QuoteList({ rows, holdings, title }) {
  const t = rows.find((r) => r.time)?.time;
  const hasPrem = rows.some((r) => r.prem !== null || r.halted);
  const cols = hasPrem ? 'grid-cols-[1fr_3.75rem_4rem_4rem]' : 'grid-cols-[1fr_4rem_4.5rem]';
  return (
    <div className="rounded-xl border border-border bg-card p-3 sm:p-4">
      <div className="text-sm font-medium">
        <span className="mr-1 rounded bg-muted px-1.5 py-0.5 text-xs font-normal text-muted-foreground">{title} · 偏离稍后出</span>
        <span className="tabular-nums">{t || '—'}</span> {hasPrem ? '各只实时溢价' : '各只今天涨跌'}
      </div>
      <div className="mt-1 text-xs text-muted-foreground">偏离要等 10:30 基准算出来；先看{hasPrem ? '溢价和涨跌' : '涨跌'}，每 5 秒刷新</div>
      <div className={`mt-3 grid ${cols} whitespace-nowrap px-1 text-[11px] font-medium text-muted-foreground sm:text-xs`}>
        <div>基金</div><div className="text-right">现价</div><div className="text-right">涨跌</div>{hasPrem ? <div className="text-right">溢价</div> : null}
      </div>
      <div className="mt-1 space-y-0.5 text-sm tabular-nums">
        {rows.map((r) => (
          <div key={r.code} className={`grid ${cols} items-center whitespace-nowrap rounded px-1 py-0.5 ${holdings.includes(r.code) ? 'bg-sky-100/70 dark:bg-sky-500/15' : ''} ${r.halted ? 'text-muted-foreground' : ''}`} title={r.code}>
            <div className={`truncate ${holdings.includes(r.code) ? 'font-semibold' : ''}`}>{r.name}{holdings.includes(r.code) ? <span className="ml-1 text-xs font-semibold">← 我拿着</span> : null}</div>
            <div className="text-right text-xs text-muted-foreground">{px3(r.price)}</div>
            <div className={`text-right text-xs font-medium ${r.halted ? '' : chgCls(r.chg)}`}>{r.halted ? '—' : chgText(r.chg)}</div>
            {hasPrem ? <div className="text-right text-xs font-medium">{r.halted ? '停牌' : premText(r.prem)}</div> : null}
          </div>
        ))}
      </div>
      <PremSummary rows={rows} holdings={holdings} />
    </div>
  );
}
