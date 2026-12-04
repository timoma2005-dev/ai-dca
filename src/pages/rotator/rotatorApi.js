import { apiUrl } from '../../app/apiBase.js';
import { loadCloudSession } from '../../app/authSession.js';

// 轮动池：纳指100（ndx，默认，旧接口行为）/ 标普500（sp500，第二个影子实例）。所有接口都带 ?pool=。
export const ROTATOR_POOLS = [{ key: 'ndx', label: '纳指100' }, { key: 'sp500', label: '标普500' }];
const POOL_STORE = 'aidca.rotator.pool.v1';
export const normPool = (p) => (p === 'sp500' ? 'sp500' : 'ndx');
export function loadPool() { try { return normPool(localStorage.getItem(POOL_STORE)); } catch { return 'ndx'; } }
export function savePool(p) { try { localStorage.setItem(POOL_STORE, normPool(p)); } catch { /* 隐私模式 */ } }
// 本机缓存的 key：纳指沿用原 key（旧数据不丢），其它池加后缀
export const poolStoreKey = (base, pool) => (normPool(pool) === 'ndx' ? base : `${base}.${normPool(pool)}`);
export function rotatorPath(path, pool, params = {}) {
  const qs = new URLSearchParams({ ...params, pool: normPool(pool) });
  return `${path}?${qs}`;
}

export function authHeaders(extra = {}) {
  const headers = { Accept: 'application/json', ...extra };
  const s = loadCloudSession();
  if (s?.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
  return headers;
}

export async function getSeries(day, codes, signal, pool = 'ndx') {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/series', pool, { day, codes: codes.join(',') })), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  return json?.series || {};
}

// 换车那天之后每个交易日的收盘价：{ code: [['YYYY-MM-DD', close], ...] }
export async function getDaily(from, codes, signal, pool = 'ndx') {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/daily', pool, { from, codes: codes.join(',') })), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  return json?.series || {};
}

// 券商成交截图识别（ocr-proxy 的 /api/ocr，返回 rows: {date, code, type, price, shares, amount}）
export async function recognizeTrades(file) {
  if (!file || !String(file.type || '').startsWith('image/')) throw Error('请选择截图图片');
  if (file.size > 10 * 1024 * 1024) throw Error('图片请控制在 10MB 内');
  const body = new FormData();
  body.append('file', file, file.name || 'trades.jpg');
  const res = await fetch(apiUrl('/api/ocr'), { method: 'POST', headers: authHeaders(), body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.error || `识别失败（HTTP ${res.status}）`);
  return { rows: Array.isArray(json?.rows) ? json.rows : [], warnings: Array.isArray(json?.warnings) ? json.warnings : [] };
}

// 换车收益记录存到账户里（换设备也在）：{ 'YYYY-MM-DD': { startCode, startShares, switches, updatedAt } }
export async function getSwitchDays(signal, pool = 'ndx') {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/switch-days', pool)), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  return json?.days && typeof json.days === 'object' ? json.days : {};
}

export async function putSwitchDay(day, rec, pool = 'ndx') {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/switch-days', pool)), {
    method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), credentials: 'same-origin', redirect: 'manual',
    body: JSON.stringify({ day, rec })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `保存失败（HTTP ${res.status}）`);
  return json;
}

// 收盘合成分实盘表现（close_composite.py → composite_perf.json）
export async function getComposite(signal, pool = 'ndx') {
  const res = await fetch(apiUrl(rotatorPath('/api/rotator/composite', pool)), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  if (!json?.perf) throw Error('还没有记录（每个交易日 15:02 生成）');
  return json.perf;
}
