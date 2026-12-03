import { apiUrl } from '../../app/apiBase.js';
import { loadCloudSession } from '../../app/authSession.js';

export function authHeaders(extra = {}) {
  const headers = { Accept: 'application/json', ...extra };
  const s = loadCloudSession();
  if (s?.accessToken) headers.Authorization = `Bearer ${s.accessToken}`;
  return headers;
}

export async function getSeries(day, codes, signal) {
  const qs = new URLSearchParams({ day, codes: codes.join(',') });
  const res = await fetch(apiUrl(`/api/rotator/series?${qs}`), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  return json?.series || {};
}

// 换车那天之后每个交易日的收盘价：{ code: [['YYYY-MM-DD', close], ...] }
export async function getDaily(from, codes, signal) {
  const qs = new URLSearchParams({ from, codes: codes.join(',') });
  const res = await fetch(apiUrl(`/api/rotator/daily?${qs}`), {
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
export async function getSwitchDays(signal) {
  const res = await fetch(apiUrl('/api/rotator/switch-days'), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  return json?.days && typeof json.days === 'object' ? json.days : {};
}

export async function putSwitchDay(day, rec) {
  const res = await fetch(apiUrl('/api/rotator/switch-days'), {
    method: 'POST', headers: authHeaders({ 'Content-Type': 'application/json' }), credentials: 'same-origin', redirect: 'manual',
    body: JSON.stringify({ day, rec })
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `保存失败（HTTP ${res.status}）`);
  return json;
}

// 收盘合成分实盘表现（close_composite.py → composite_perf.json）
export async function getComposite(signal) {
  const res = await fetch(apiUrl('/api/rotator/composite'), {
    method: 'GET', headers: authHeaders(), credentials: 'same-origin', redirect: 'manual', signal, cache: 'no-store'
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw Error(json?.message || `读取失败（HTTP ${res.status}）`);
  if (!json?.perf) throw Error('还没有记录（每个交易日 15:02 生成）');
  return json.perf;
}
