import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, ChevronRight, Lock, Moon, Palette, RefreshCw, Sun } from 'lucide-react';
import './cn-home.css';
import { PremiumChart } from './cn-home/PremiumChart.jsx';
import { HOME_RANGES, buildDailySeries, rangeLabel } from './cn-home/dailyPremium.mjs';
import { loadHomePremium } from './cn-home/homePremiumClient.js';
import { useRbac } from '../app/rbac/useRbac.js';
import { canViewEtfHistory } from '../app/etfHistoryClient.js';
import { openAccountAuth, openUpgradeQr } from '../app/accountAuthEvents.js';

const BASE = String(import.meta.env?.VITE_MARKETS_API_BASE || '/api/market-collector').replace(/\/$/, '');
const ROUTES = {
  overview: '/aggregates/home-market-overview',
  series: '/aggregates/home-market-series',
  limits: '/aggregates/fund-limit-overview',
};
const DATASETS = {
  overview: '/datasets/home-market-overview/global',
  series: '/datasets/home-market-series/today%3A5m',
  limits: '/datasets/fund-limit-overview/global',
};
// Phase 1 (D3): theme state lives on the .cn-home root; localStorage keys use the cn-home: prefix.
const THEME_KEY = 'cn-home:theme';
const COLOR_MODE_KEY = 'cn-home:colorMode';
const MARKET_STATES = {
  open: { label: '交易中', tone: 'open' }, trading: { label: '交易中', tone: 'open' },
  pre_open: { label: '待开市', tone: 'rest' }, lunch_break: { label: '午间休市', tone: 'rest' },
  break: { label: '午间休市', tone: 'rest' }, closed: { label: '已收市', tone: 'closed' },
  holiday: { label: '休市', tone: 'closed' }, unknown: { label: '状态待确认', tone: 'unknown' },
};
function marketMeta(data) {
  const key = String(data?.marketState || data?.sessionState || data?.marketStatus || 'unknown').toLowerCase();
  return { key, ...(MARKET_STATES[key] || { label: data?.marketStateLabel || '状态待确认', tone: 'unknown' }) };
}

function readStoredTheme() { try { return localStorage.getItem(THEME_KEY) === 'dark' ? 'dark' : 'light'; } catch { return 'light'; } }
function readStoredColorMode() { try { return localStorage.getItem(COLOR_MODE_KEY) === 'us' ? 'us' : 'cn'; } catch { return 'cn'; } }
function cacheKey(section) { return `cn-home:${section}:v1`; }
function readCache(section) { try { return JSON.parse(localStorage.getItem(cacheKey(section)) || 'null'); } catch { return null; } }
function writeCache(section, value) { try { localStorage.setItem(cacheKey(section), JSON.stringify(value)); } catch { /* 隐私模式忽略 */ } }
async function request(path) {
  const response = await fetch(`${BASE}${path}`, { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const value = await response.json();
  return value?.payload || value;
}
async function loadSection(section, force) {
  try { return await request(ROUTES[section]); }
  catch (firstError) {
    try { return await request(DATASETS[section]); }
    catch {
      if (!force) throw firstError;
      const collected = await request('/aggregates/home-market-collect');
      return collected[section] || collected[section === 'limits' ? 'limits' : section];
    }
  }
}
function number(value) { const n = Number(value); return Number.isFinite(n) ? n : null; }
function pct(value) { const n = number(value); return n == null ? '—' : `${n > 0 ? '+' : ''}${n.toFixed(2)}%`; }
function compact(value, currency = 'CNY') {
  const n = number(value); if (n == null) return '—';
  const sign = currency === 'USD' ? '$' : '¥';
  if (Math.abs(n) >= 100000000) return `${sign}${(n / 100000000).toFixed(1)}亿`;
  if (Math.abs(n) >= 10000) return `${sign}${(n / 10000).toFixed(1)}万`;
  return `${sign}${n.toLocaleString('zh-CN', { maximumFractionDigits: 0 })}`;
}
function timeText(value) { if (!value) return '—'; const d = new Date(value); return Number.isNaN(d.getTime()) ? String(value).slice(0, 16) : d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }); }
function count(source, ...keys) { for (const key of keys) { const value = number(source?.[key]); if (value != null) return value; } return 0; }
function Section({ title, side, loading, error, onRetry, children, className = '' }) {
  return <section className={`cn-home-card ${className}`} data-scroll-card="true"><header className="cn-home-title"><span>{title}</span>{side}</header>{loading && !children ? <div className="cn-home-empty"><RefreshCw className="cn-home-spin" />正在读取本地数据…</div> : error && !children ? <button className="cn-home-retry" onClick={onRetry}><AlertCircle />加载失败，点击重试</button> : children}</section>;
}

// 首页顶部总览：压成两行小条（涨跌比 + 中位溢价 / 场外额度），把屏幕留给溢价走势。
function OverviewBar({ data, limits, loading, error, onRetry }) {
  const b = data?.breadth || {};
  const totals = limits?.currencyTotals || [];
  const cny = totals.find((x) => String(x.currency).toUpperCase() === 'CNY');
  const usd = totals.find((x) => String(x.currency).toUpperCase() === 'USD');
  const rise = count(b, 'riseCount', 'rise');
  const fall = count(b, 'fallCount', 'fall');
  const flat = count(b, 'flatCount', 'flat');
  const total = rise + fall + flat;
  const upPct = total ? (rise / total) * 100 : 0;
  const flatPct = total ? (flat / total) * 100 : 0;
  const downPct = total ? (fall / total) * 100 : 0;
  const median = b.premiumMedianPercent ?? b.premiumMedian;
  const prevMedian = b.previousPremiumMedianPercent ?? b.previousPremiumMedian;
  const medianDelta = number(median) != null && number(prevMedian) != null ? number(median) - number(prevMedian) : null;
  const highPremium = number(median) != null && number(median) >= 8;
  const market = marketMeta(data);
  const anomaly = (data?.anomalies || [])[0];
  const quota = (row, currency) => (
    <div className="cn-home-ovbar-cell" title={row ? `${row.fundCount ?? '—'} 只跟踪 / ${row.limitedCount ?? '—'} 只限额` : '暂无额度数据'}>
      <span className="cn-home-ovbar-label">{currency === 'USD' ? '美元' : '人民币'}</span><b>{compact(row?.amount, currency)}</b>{row ? <small>{row.limitedCount ?? '—'}/{row.fundCount ?? '—'}限</small> : null}
    </div>
  );
  if (!data && !limits) {
    return <section className="cn-home-card cn-home-ovbar" data-scroll-card="true">{error ? <button type="button" className="cn-home-ovbar-retry" onClick={onRetry}><AlertCircle />总览加载失败，点击重试</button> : <div className="cn-home-ovbar-row is-muted"><RefreshCw className="cn-home-spin" />{loading ? '正在读取总览…' : '暂无总览'}</div>}</section>;
  }
  return <section className="cn-home-card cn-home-ovbar" data-scroll-card="true" aria-label="全局市场总览">
    <div className="cn-home-ovbar-row">
      <span className="cn-home-ovbar-cell" title={`${market.label} · ${timeText(data?.priceAsOf || data?.generatedAt)}｜场内全池 ${total} 只：${rise} 涨 / ${fall} 跌 / ${flat} 平`}>
        <span className="cn-home-ovbar-label">涨跌</span>
        <b className="cn-home-metric-value is-up">{rise}</b><i>/</i><b className="cn-home-metric-value is-down">{fall}</b>{flat ? <><i>/</i><b>{flat}</b></> : null}
        <span className="cn-home-breadth-progress" role="img" aria-label={`上涨 ${upPct.toFixed(1)}%，持平 ${flatPct.toFixed(1)}%，下跌 ${downPct.toFixed(1)}%`}>
          <span className="cn-home-progress-up" style={{ width: `${upPct.toFixed(1)}%` }} />
          <span className="cn-home-progress-flat" style={{ width: `${flatPct.toFixed(1)}%` }} />
          <span className="cn-home-progress-down" style={{ width: `${downPct.toFixed(1)}%` }} />
        </span>
      </span>
      <span className="cn-home-ovbar-cell" title={`场内溢价中位数，计算公式：(现价 - 估值NAV) / NAV${prevMedian == null ? '，实时口径' : `；昨日 ${pct(prevMedian)}`}`}>
        <span className="cn-home-ovbar-label">中位溢价</span>
        <b className={`cn-home-metric-value ${number(median) >= 0 ? 'is-up' : 'is-down'}`}>{pct(median)}</b>
        {medianDelta != null ? <small className="cn-home-ovbar-delta">{medianDelta >= 0 ? '↑' : '↓'}{Math.abs(medianDelta).toFixed(2)}</small> : null}
      </span>
      {limits ? <>{quota(cny, 'CNY')}{quota(usd, 'USD')}</> : null}
      <span className="cn-home-ovbar-end">{highPremium ? <span className="cn-home-badge is-up">高溢价</span> : null}{anomaly ? <AlertCircle className="cn-home-ovbar-warn" aria-label={anomaly?.message || String(anomaly)}><title>{anomaly?.message || String(anomaly)}</title></AlertCircle> : null}{data ? <span className="cn-home-ovbar-time"><span className={`cn-home-dot is-${market.tone}`} />{market.label} · {timeText(data?.priceAsOf || data?.generatedAt)}</span> : null}</span>
    </div>
  </section>;
}

function pickSeries(payload, mode, group) {
  const block = payload?.modes?.[mode] || {};
  if (group === 'all') {
    const rows = block?.aggregate?.series || block?.aggregate || [];
    return Array.isArray(rows) ? rows : [];
  }
  const funds = Array.isArray(block.series) ? block.series.filter((x) => x.groupKey === group) : [];
  if (funds.length) return funds;
  const aggregate = block?.aggregate?.series || [];
  return aggregate.filter((x) => x.groupKey === group);
}
function trendAmount(row, currency) {
  if (!row) return null;
  const key = currency === 'USD' ? 'usd' : 'cny';
  return number(row[key] ?? row?.totalByCurrency?.[currency]);
}
function trendBadge(summaries) {
  const ups = summaries.filter((s) => (s.delta || 0) > 0).length;
  const downs = summaries.filter((s) => (s.delta || 0) < 0).length;
  if (ups > downs) return { text: '放宽', tone: 'is-down' };
  if (downs > ups) return { text: '收紧', tone: 'is-up' };
  return { text: '稳定', tone: 'is-info' };
}
// Phase 4: limits section keeps its data logic; rendering follows the reference
// (7-day trend card with status badge + events board styling).
function Limits({ data, onFund }) {
  const totals = Array.isArray(data?.currencyTotals) ? data.currencyTotals : [];
  const trend = (Array.isArray(data?.trend) ? data.trend : []).slice(-7);
  const summaries = ['CNY', 'USD'].map((currency) => {
    const values = trend.map((row) => trendAmount(row, currency)).filter((value) => value != null);
    const delta = values.length > 1 ? values[values.length - 1] - values[0] : null;
    return { currency, label: currency === 'USD' ? '美元额度' : '人民币额度', delta };
  }).filter((row) => totals.some((total) => String(total.currency).toUpperCase() === row.currency));
  const badge = useMemo(() => trendBadge(summaries), [summaries]);
  const meaningful = (Array.isArray(data?.events) ? data.events : []).filter((event) => ['new_limit', 'tighten', 'relax', 'suspend', 'resume'].includes(event.type));
  const latestDay = meaningful.reduce((best, event) => String(event.effectiveAt || '') > best ? String(event.effectiveAt || '') : best, '');
  const latest = latestDay ? meaningful.filter((event) => String(event.effectiveAt || '') === latestDay) : [];
  const groups = [
    { key: 'tighten', label: '额度收紧', tone: 'warning', events: latest.filter((event) => ['tighten', 'suspend'].includes(event.type)) },
    { key: 'relax', label: '额度放宽', tone: 'positive', events: latest.filter((event) => ['new_limit', 'relax', 'resume'].includes(event.type)) },
  ].filter((group) => group.events.length);
  const changeText = (event) => {
    if (event.type === 'suspend') return `${compact(event.previousAmount, event.currency)} → 暂停`;
    if (event.type === 'resume') return `暂停 → ${compact(event.currentAmount, event.currency)}`;
    return `${compact(event.previousAmount, event.currency)} → ${compact(event.currentAmount, event.currency)}`;
  };
  return <>
    <div className="cn-home-limit-total">{totals.length ? totals.map((row) => { const currency = String(row.currency).toUpperCase(); return <div className="cn-home-limit-cell" key={currency}><small>{currency === 'USD' ? '美元份额' : '人民币份额'}</small><strong>{compact(row.amount, currency)}</strong></div>; }) : <div><small>人民币份额</small><strong>—</strong><em>等待本地采集</em></div>}</div>
    {summaries.length ? <div className="cn-home-quota-trend">
      <div className="cn-home-trend-head"><span>场外额度 7 日趋势</span><span className={`cn-home-badge ${badge.tone}`}>{badge.text}</span></div>
      {summaries.map((row) => <div className="cn-home-trend-row" key={row.currency}><span>{row.label}</span><b className={row.delta > 0 ? 'is-relax' : row.delta < 0 ? 'is-tighten' : ''}>{row.delta == null ? '趋势样本不足' : row.delta === 0 ? '持平' : `${row.delta > 0 ? '增加' : '减少'} ${compact(Math.abs(row.delta), row.currency)} ${row.delta > 0 ? '↑' : '↓'}`}</b></div>)}
      <div className="cn-home-trend-source">数据源：基金管理人官方公告</div>
    </div> : null}
    {groups.length ? <div className="cn-home-quota-board" role="region" aria-label="最近限额变动" tabIndex={0}><h3>{latestDay ? `${latestDay.slice(5, 7)}月${latestDay.slice(8, 10)}日 限额变动` : '限额变动'}</h3>{groups.map((group) => <section key={group.key} className={`is-${group.tone}`}><header><span />{group.label}{latestDay ? `（${Number(latestDay.slice(5, 7))}月${Number(latestDay.slice(8, 10))}日起生效）` : ''}</header>{group.events.map((event) => <button key={event.id || `${event.code}-${event.type}`} onClick={() => onFund?.(event.code)}><div><b>{event.name || event.code}</b><small>{event.code}</small></div><strong>{changeText(event)}</strong><ChevronRight /></button>)}</section>)}</div> : null}
    <p className="cn-home-limit-disclaimer">额度是公开渠道的产品申购上限汇总，不代表任何用户账户的实际剩余额度。</p>
  </>;
}

async function loadEveningDigest() {
  const response = await fetch('/api/notify/evening-digest', { headers: { accept: 'application/json' }, cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}
function digestFmtShares(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || !n) return '0';
  const sign = n > 0 ? '+' : '-';
  const abs = Math.abs(n);
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿份`;
  return `${sign}${(abs / 1e4).toFixed(0)}万份`;
}
function digestFmtLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '不限';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  return `${(n / 1e4).toFixed(0)}万`;
}
function digestLimitText(item) {
  if (item.kind === 'suspended') return `${item.name} 暂停申购`;
  if (item.kind === 'resumed') return `${item.name} 恢复申购`;
  return `${item.name} ${digestFmtLimit(item.from)}→${digestFmtLimit(item.to)}`;
}
// 盘后日报：份额异动 / 限购变化 / 溢价排名，数据来自服务端每晚汇总（公开数据）。
function EveningDigestCard({ digest, onOpen }) {
  if (!digest) return null;
  const label = digest.date ? `${Number(digest.date.slice(5, 7))}月${Number(digest.date.slice(8, 10))}日` : '';
  const rows = [];
  if (digest.premium?.length) {
    rows.push({ key: 'premium', label: `溢价 Top${digest.premiumDate && digest.premiumDate !== digest.date ? '（前日净值）' : ''}`, text: digest.premium.map((p) => `${p.name} ${Number(p.prem).toFixed(1)}%`).join('、') });
  }
  if (digest.shareMoves?.length) {
    rows.push({ key: 'shares', label: '份额异动', text: digest.shareMoves.map((m) => `${m.name} ${digestFmtShares(m.dsh)}`).join('、') });
  }
  if (digest.limitChanges?.length) {
    rows.push({ key: 'limits', label: '限购变化', text: digest.limitChanges.map(digestLimitText).join('；') });
  }
  if (!rows.length && digest.suspendedCount) {
    rows.push({ key: 'suspended', label: '申购状态', text: `当前 ${digest.suspendedCount} 只暂停申购` });
  }
  if (!rows.length) return null;
  return <section className="cn-home-card cn-home-digest" data-scroll-card="true" aria-label="盘后日报">
    <header className="cn-home-title"><span>盘后日报 · {label}</span><button type="button" className="cn-home-digest-more" onClick={onOpen}>份额新增<ChevronRight /></button></header>
    <div className="cn-home-digest-rows">
      {rows.map((row) => <div className="cn-home-digest-row" key={row.key}><span className="cn-home-digest-label">{row.label}</span><span className="cn-home-digest-text">{row.text}</span></div>)}
    </div>
  </section>;
}

export function CnHomeExperience({ topSlot = null } = {}) {
  const [state, setState] = useState(() => Object.fromEntries(['overview','series','limits'].map((key) => [key, { data: readCache(key), loading: true, error: null }])));
  const [mode, setMode] = useState('premium'); const [group, setGroup] = useState('all');
  // 长周期（3月/半年/1年）：所有人可见按钮，SVIP（api:etf-history）才可切换；其他人点了弹登录/升级。
  const rbac = useRbac();
  const canLong = canViewEtfHistory(rbac);
  const [range, setRange] = useState('today');
  const [daily, setDaily] = useState({ state: 'idle', data: null });
  const [digest, setDigest] = useState(null);
  useEffect(() => {
    let alive = true;
    loadEveningDigest().then((data) => { if (alive && data?.date) setDigest(data); }).catch(() => {});
    return () => { alive = false; };
  }, []);
  // 未登录点了长周期：登录后若是 SVIP 直接切过去，否则接着弹开通二维码。
  const pendingRange = useRef('');
  useEffect(() => {
    const want = pendingRange.current;
    if (!want || !rbac?.loggedIn) return;
    if (!rbac?.permVersion && !rbac?.isAdmin && !canLong) return; // 等服务端权限回来
    pendingRange.current = '';
    if (canLong) setRange(want);
    else openUpgradeQr({ source: 'home-premium-range', role: 'svip' });
  }, [rbac, canLong]);
  function chooseRange(key) {
    if (key === 'today') { setRange('today'); return; }
    if (!canLong) {
      pendingRange.current = key;
      if (!rbac?.loggedIn) openAccountAuth({ mode: 'login', source: 'home-premium-range', trigger: 'home', notice: '3月 / 半年 / 1年 溢价走势属于 SVIP 权限，暂不对外开放；已是 SVIP 登录即可查看。' });
      else openUpgradeQr({ source: 'home-premium-range', role: 'svip' });
      return;
    }
    setRange(key);
  }
  useEffect(() => {
    if (range === 'today' || !canLong || daily.state === 'ready' || daily.state === 'loading') return undefined;
    let alive = true;
    setDaily((d) => ({ ...d, state: 'loading' }));
    loadHomePremium().then((v) => { if (!alive) return; setDaily({ state: v.state, data: v.data || null }); if (v.state === 'locked' || v.state === 'login') setRange('today'); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [range, canLong]);
  useEffect(() => { if (!canLong && range !== 'today') setRange('today'); }, [canLong, range]);
  // Phase 1: theme + color mode, scoped to the .cn-home root (D3).
  const [theme, setTheme] = useState(readStoredTheme);
  const [colorMode, setColorMode] = useState(readStoredColorMode);
  const [groupAutoApplied, setGroupAutoApplied] = useState(false);
  const refresh = useCallback((force = false) => { ['overview','series','limits'].forEach((section) => { setState((s) => ({ ...s, [section]: { ...s[section], loading: true, error: null } })); loadSection(section, force).then((data) => { writeCache(section, data); setState((s) => ({ ...s, [section]: { data, loading: false, error: null } })); }).catch((error) => setState((s) => ({ ...s, [section]: { ...s[section], loading: false, error } }))); }); }, []);
  useEffect(() => { refresh(false); }, [refresh]);
  const groups = state.series.data?.groups || state.overview.data?.groups || [{ key: 'all', label: '全部' }];
  // Phase 3 (D4): on narrow screens default to the Nasdaq-100 group once server groups arrive.
  useEffect(() => {
    if (groupAutoApplied || typeof window === 'undefined') return;
    if (window.innerWidth < 640) {
      const nasdaq = (groups || []).find((g) => /nasdaq/i.test(String(g.key || '')) || /纳指/.test(String(g.label || '')));
      if (nasdaq) { setGroup(nasdaq.key); setGroupAutoApplied(true); }
      return;
    }
    setGroupAutoApplied(true);
  }, [groups, groupAutoApplied]);
  function toggleTheme() { const next = theme === 'dark' ? 'light' : 'dark'; setTheme(next); try { localStorage.setItem(THEME_KEY, next); } catch { /* storage may be unavailable */ } }
  function toggleColorMode() { const next = colorMode === 'us' ? 'cn' : 'us'; setColorMode(next); try { localStorage.setItem(COLOR_MODE_KEY, next); } catch { /* storage may be unavailable */ } }
  const isDaily = range !== 'today';
  const dailyLines = useMemo(() => (isDaily && daily.data ? buildDailySeries(daily.data, { mode, group, range }) : []), [isDaily, daily.data, mode, group, range]);
  const lines = isDaily ? dailyLines : pickSeries(state.series.data, mode, group);
  const seriesMeta = isDaily
    ? (daily.state === 'loading' ? `${rangeLabel(range)} · 加载中` : daily.state === 'ready' ? `${rangeLabel(range)} · 截至 ${daily.data?.end || '—'}` : `${rangeLabel(range)} · 加载失败`)
    : `${state.series.data?.windowLabel || '今日 · 5 分钟'} · ${timeText(state.series.data?.generatedAt)}`;
  function openFund(code) { if (!code) return; window.dispatchEvent(new CustomEvent('workspace:navigate', { detail: { tab: 'markets', search: `symbol=${encodeURIComponent(code)}` } })); }
  // 新手入门未关闭时，首页只显示任务卡；点叉号（或跳过）后才出现原有首页内容。
  return <main className="cn-home" data-theme={theme} data-color={colorMode}><div className="cn-home-head"><div><h1>市场首页</h1><p>全球指数基金实时概览</p></div><div className="cn-home-head-actions"><button type="button" onClick={toggleColorMode} title={colorMode === 'cn' ? '切换为 US 绿涨红跌' : '切换为 CN 红涨绿跌'} aria-label="切换涨跌配色"><Palette /><span className="btn-label">{colorMode === 'cn' ? 'CN 红涨绿跌' : 'US 绿涨红跌'}</span></button><button type="button" onClick={toggleTheme} title={theme === 'light' ? '切换深色模式' : '切换浅色模式'} aria-label="切换深浅色主题">{theme === 'light' ? <Moon /> : <Sun />}<span className="btn-label">{theme === 'light' ? '深色' : '浅色'}</span></button><button type="button" className="refresh" onClick={() => refresh(true)} disabled={Object.values(state).some((x) => x.loading)}><RefreshCw />刷新</button></div></div>{topSlot}<OverviewBar data={state.overview.data} limits={state.limits.data} loading={state.overview.loading} error={state.overview.error} onRetry={() => refresh(true)} /><EveningDigestCard digest={digest} onOpen={() => window.dispatchEvent(new CustomEvent('workspace:navigate', { detail: { tab: 'shares' } }))} /><Section className="cn-home-market" title={<>场内走势</>} loading={state.series.loading} error={state.series.error} onRetry={() => refresh(true)} side={<span className="cn-home-series-meta">{seriesMeta}</span>}><div className="cn-home-market-controls"><div className="cn-home-chips">{groups.map((item) => <button type="button" key={item.key} aria-pressed={group === item.key} className={group === item.key ? 'active' : ''} onClick={() => setGroup(item.key)}>{item.label}</button>)}</div><div className="cn-home-market-toolbar"><div className="cn-home-segment cn-home-range" role="group" aria-label="走势区间">{HOME_RANGES.map((r) => { const locked = r.key !== 'today' && !canLong; return <button type="button" key={r.key} aria-pressed={range === r.key} className={`${range === r.key ? 'active' : ''}${locked ? ' is-locked' : ''}`} title={locked ? 'SVIP 专享，点击升级' : `看${r.label}`} onClick={() => chooseRange(r.key)}>{locked ? <Lock aria-hidden="true" /> : null}{r.label}</button>; })}</div><div className="cn-home-segment" role="group" aria-label="走势指标"><button type="button" aria-pressed={mode === 'premium'} className={mode === 'premium' ? 'active' : ''} onClick={() => setMode('premium')}>溢价</button><button type="button" aria-pressed={mode === 'price'} className={mode === 'price' ? 'active' : ''} onClick={() => setMode('price')}>价格</button></div></div></div>{isDaily && daily.state === 'loading' && !daily.data ? <div className="cn-home-empty">加载中…</div> : isDaily && daily.state === 'error' && !daily.data ? <button type="button" className="cn-home-retry" onClick={() => { setDaily({ state: 'idle', data: null }); setRange('today'); }}>加载失败，返回今日</button> : <PremiumChart series={lines} mode={mode} daily={isDaily} />}</Section></main>;
}
