import { SP500_ETFS } from '../../app/nasdaqCatalog.js';

// 换基方案的标的池：纳指100（默认）/ 标普500。方案本身不存池字段，按它用到的代码归类：
// 只要碰到标普 ETF 就算标普池，其余（含旧方案）都归纳指池。
export const SWITCH_POOLS = Object.freeze([
  { id: 'ndx', label: '纳指100' },
  { id: 'sp500', label: '标普500' }
]);
export const SWITCH_POOL_DEFAULT_PAIR = Object.freeze({ ndx: ['159632', '513100'], sp500: ['513500', '513650'] });

const SP500_CODES = new Set(SP500_ETFS.map((item) => item.code));
const POOL_KEY = 'aiDcaSwitchPool';

export function normalizeSwitchPool(value) {
  return String(value || '').trim().toLowerCase() === 'sp500' ? 'sp500' : 'ndx';
}

export function ruleCodes(rule = {}) {
  const codes = [
    ...(rule.benchmarkCodes || []),
    ...(rule.enabledCodes || []),
    ...(rule.highCodes || []),
    ...(rule.lowCodes || []),
    ...Object.keys(rule.premiumClass || {})
  ];
  return codes.map((code) => String(code || '').replace(/^(sh|sz)/i, '').trim()).filter(Boolean);
}

export function switchRulePool(rule = {}) {
  return ruleCodes(rule).some((code) => SP500_CODES.has(code)) ? 'sp500' : 'ndx';
}

export function readSwitchPool() {
  if (typeof window === 'undefined') return 'ndx';
  try {
    const fromUrl = new URLSearchParams(window.location.search).get('pool');
    if (fromUrl) return normalizeSwitchPool(fromUrl);
    return normalizeSwitchPool(window.localStorage?.getItem(POOL_KEY));
  } catch {
    return 'ndx';
  }
}

export function writeSwitchPool(pool) {
  if (typeof window === 'undefined') return;
  const next = normalizeSwitchPool(pool);
  try { window.localStorage?.setItem(POOL_KEY, next); } catch { /* ignore */ }
  try {
    const url = new URL(window.location.href);
    if (next === 'ndx') url.searchParams.delete('pool');
    else url.searchParams.set('pool', next);
    window.history.replaceState(window.history.state, '', url);
  } catch { /* ignore */ }
}
