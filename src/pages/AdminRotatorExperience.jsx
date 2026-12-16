import { useCallback, useEffect, useRef, useState } from 'react';
import { Repeat } from 'lucide-react';
import { apiUrl } from '../app/apiBase.js';
import CloseAdvice from './rotator/CloseAdvice.jsx';
import DeviationBars from './rotator/DeviationBars.jsx';
import SwitchPnlCard from './rotator/SwitchPnlCard.jsx';
import HoldingSettings from './rotator/HoldingSettings.jsx';
import LivePerf from './rotator/LivePerf.jsx';
import OpenDipCard from './rotator/OpenDipCard.jsx';
import WeeklyReversal from './rotator/WeeklyReversal.jsx';
import { useFold } from './rotator/Fold.jsx';
import { ROTATOR_POOLS, authHeaders, loadPool, rotatorPath, savePool } from './rotator/rotatorApi.js';

// 日内轮动看板（adminRotator，2026-12-15 起登录即可）：cn 上腾讯行情源的 ratio_rotator 影子实例。
// 读：GET /api/rotator/status（每 5 秒）、GET /api/rotator/series（换车收益曲线的当日价格）；写：POST /api/rotator/holding 设置当前账户的持仓，
// POST /api/rotator/settings 设置当前账户的入场阈值 bps（默认 30；进程账户保存后下个交易日启动时生效）。
// status.close：全池偏离快照（14:56 预估，15:01 按收盘价定）按当前账户持仓算出的收盘调仓建议（阈值 15bps，只提示）。
// 持仓按账户存 SQLite（rotator_api.py），行情/偏离全局共享；运行日志与进程信号只返回给驱动进程的账户（is_owner）。
// 权限由 nginx auth_request（api:rotator）校验，前端只负责展示。
// 顶部「纳指100 | 标普500」切换池子（记在 localStorage），所有接口带 ?pool=ndx|sp500，持仓/阈值/换车记录按账户+池分开存。
export const ROTATOR_REFRESH_MS = 5000;
const STALE_S = 20;

async function getStatus(signal, pool) {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/status', pool)), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  if (res.status === 401) throw Error('未登录');
  if (res.status === 403) throw Error('请先登录');
  if (!res.ok) throw Error(`读取失败（HTTP ${res.status}）`);
  return res.json();
}

async function postHolding(codes, pool) {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/holding', pool)), {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'same-origin',
    redirect: 'manual',
    body: JSON.stringify({ codes })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `保存失败（HTTP ${res.status}）`);
  return json;
}

async function postSettings(enterBps, pool) {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/settings', pool)), {
    method: 'POST',
    headers: authHeaders({ 'Content-Type': 'application/json' }),
    credentials: 'same-origin',
    redirect: 'manual',
    body: JSON.stringify({ enter_bps: enterBps })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `保存失败（HTTP ${res.status}）`);
  return json;
}

const clock = (ts) => (ts ? new Date(ts * 1000).toLocaleTimeString('zh-CN', { hour12: false, timeZone: 'Asia/Shanghai' }) : '—');

export default function AdminRotatorExperience() {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [tab, setTab] = useState('live');
  const [pool, setPool] = useState(loadPool);
  const poolRef = useRef(pool);

  const load = useCallback(async (signal) => {
    try {
      const json = await getStatus(signal, pool);
      // 切池后旧池的响应晚到就丢掉
      if (poolRef.current !== pool) return;
      setData(json);
      setError('');
    } catch (err) {
      if (err?.name !== 'AbortError' && poolRef.current === pool) setError(err?.message || '读取失败');
    }
  }, [pool]);

  const switchPool = (p) => {
    if (p === pool) return;
    savePool(p);
    poolRef.current = p;
    setData(null);
    setError('');
    setPool(p);
  };

  useEffect(() => {
    let controller = new AbortController();
    load(controller.signal);
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      controller.abort();
      controller = new AbortController();
      load(controller.signal);
    }, ROTATOR_REFRESH_MS);
    return () => { clearInterval(timer); controller.abort(); };
  }, [load]);

  const st = data?.status || null;
  const rows = st?.rows || [];
  // 盘前/午休没有行情行时，下拉框用接口给的默认池
  const poolRows = rows.length ? rows : (data?.pool || []);
  const stale = data?.age_s === null || data?.age_s === undefined || data.age_s > STALE_S;
  const holding = st?.holding;
  const savedCodes = Object.keys(data?.manual?.holdings || {});
  const savedCode = savedCodes[0] || holding || '';
  const heldCodes = Object.keys(st?.holdings || {});
  const settings = data?.settings || null;
  const enter = settings?.enter_bps ?? st?.params?.enter;
  const gap = st?.gap_bps;
  const foldOpenDip = useFold('open');
  const foldClose = useFold('close');
  const foldWeekly = useFold('weekly');

  const statusText = `腾讯行情 · 每 5 秒刷新 · 更新于 ${clock(st?.updated_at)}${stale && st ? '（非实时）' : ''}`;

  return (
    <div className="mx-auto w-full max-w-5xl space-y-3 px-3 py-4 sm:space-y-4 sm:px-4 sm:py-6">
      <div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-2">
          <Repeat className="h-5 w-5 shrink-0" />
          <h1 className="whitespace-nowrap text-xl font-semibold">日内轮动</h1>
          <span className="whitespace-nowrap rounded-md border border-amber-300 bg-amber-50 px-1.5 py-0.5 text-[10px] font-bold text-amber-700 dark:border-amber-500/40 dark:bg-amber-500/10 dark:text-amber-400">测试中</span>
          {data ? (
            <span className={`whitespace-nowrap rounded-full px-2 py-0.5 text-xs ${data.running ? 'bg-emerald-500/15 text-emerald-600' : 'bg-red-500/15 text-red-600'}`}>
              {data.running ? '运行中' : '未运行'}
            </span>
          ) : null}
          <div role="tablist" aria-label="轮动池" className="ml-auto flex shrink-0 rounded-full bg-muted p-0.5 text-xs sm:text-sm">
            {ROTATOR_POOLS.map((p) => (
              <button
                key={p.key}
                type="button"
                role="tab"
                aria-selected={pool === p.key}
                onClick={() => switchPool(p.key)}
                className={`whitespace-nowrap rounded-full px-3 py-1 transition-colors ${pool === p.key ? 'bg-background font-medium text-foreground shadow-sm' : 'text-muted-foreground'}`}
              >{p.label}</button>
            ))}
          </div>
        </div>
        <div className="mt-1 text-xs text-muted-foreground" title={st?.note || ''}>{statusText}</div>
        <div className="mt-0.5 text-[11px] leading-4 text-muted-foreground/70">信号与数据仅供参考，不构成任何投资建议；投资有风险，决策请独立判断。</div>
      </div>

      {error ? <div className="rounded-lg border border-red-500/40 bg-red-500/10 px-3 py-2 text-sm text-red-600">{error}</div> : null}

      <HoldingSettings
        key={`hold-${pool}`}
        pool={poolRows}
        codes={savedCodes.length ? savedCodes : (holding ? [holding] : [])}
        enter={enter}
        settings={settings}
        isOwner={!!data?.is_owner}
        onHolding={async (cs) => { await postHolding(cs, pool); load(); }}
        onEnter={async (v) => { const json = await postSettings(v, pool); load(); return json; }}
      />

      <div className="flex gap-1 rounded-lg bg-muted p-1 text-sm">
        {[['live', '实时偏离'], ['pnl', '换车收益'], ['perf', '实盘表现']].map(([k, label]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`flex-1 rounded-md px-3 py-1.5 ${tab === k ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground'}`}
          >{label}</button>
        ))}
      </div>

      {tab === 'live' && pool === 'ndx' ? <OpenDipCard key={`od-${pool}`} pool={pool} holdings={heldCodes.join(',')} fold={foldOpenDip} /> : null}

      {tab === 'perf' ? <LivePerf key={`perf-${pool}`} poolKey={pool} close={data?.close} /> : null}

      {tab === 'perf' ? null : tab === 'pnl'
        ? <SwitchPnlCard key={`pnl-${pool}`} poolKey={pool} pool={poolRows} quotes={data?.quotes} holding={holding} commBps={st?.params?.comm_bps ?? 0.5} />
        : <DeviationBars key={`dev-${pool}`} pool={pool} rows={rows} quotes={data?.quotes} holdings={heldCodes} cheapest={st?.cheapest} enter={enter} auction={!!st?.auction} closeEnter={data?.close?.enter} halted={st?.halted || []} at={clock(st?.updated_at)} />}

      {tab === 'live' ? <CloseAdvice close={data?.close} rows={rows} holding={holding} cheapest={st?.cheapest} gap={gap} fold={foldClose} /> : null}
      {tab === 'live' && pool === 'ndx' ? <WeeklyReversal key={`wk-${pool}`} pool={pool} holding={savedCode} fold={foldWeekly} /> : null}
    </div>
  );
}
