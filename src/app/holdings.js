import {
  createEmptyHoldingRow,
  getHoldingCodeList,
  hasMeaningfulHoldingRow,
  isHoldingCode,
  round,
  sanitizeHoldingRows
} from './holdingsCore.js';
import { getNavSnapshots, getNavHistory } from './navService.js';

const HOLDINGS_STORAGE_KEY = 'aiDcaFundHoldingsState';
const HOLDINGS_STORAGE_SOURCE = 'react-fund-holdings-workspace';
const HOLDINGS_STORAGE_VERSION = 1;




function normalizeSnapshotEntry(entry = {}) {
  const code = String(entry?.code || '').trim();
  if (!isHoldingCode(code)) {
    return null;
  }

  return {
    code,
    name: String(entry?.name || '').trim(),
    latestNav: round(Number(entry?.latestNav) || 0, 4),
    latestNavDate: String(entry?.latestNavDate || '').trim(),
    previousNav: round(Number(entry?.previousNav) || 0, 4),
    previousNavDate: String(entry?.previousNavDate || '').trim(),
    updatedAt: String(entry?.updatedAt || '').trim(),
    cacheHit: entry?.cacheHit === true,
    cacheSource: String(entry?.cacheSource || '').trim(),
    cacheKey: String(entry?.cacheKey || '').trim(),
    error: String(entry?.error || '').trim()
  };
}

function normalizeLastNavMeta(meta = {}) {
  return {
    status: String(meta?.status || 'idle').trim() || 'idle',
    updatedAt: String(meta?.updatedAt || '').trim(),
    successCount: Math.max(Number(meta?.successCount) || 0, 0),
    failureCount: Math.max(Number(meta?.failureCount) || 0, 0),
    cache: meta?.cache && typeof meta.cache === 'object'
      ? {
        key: String(meta.cache.key || '').trim(),
        hit: meta.cache.hit === true,
        source: String(meta.cache.source || '').trim(),
        stale: meta.cache.stale === true,
        codeCount: Math.max(Number(meta.cache.codeCount) || 0, 0)
      }
      : null,
    errors: Array.isArray(meta?.errors) ? meta.errors.map((item) => String(item || '').trim()).filter(Boolean).slice(0, 8) : []
  };
}

export function createDefaultHoldingsState() {
  return {
    fileName: '',
    rows: [createEmptyHoldingRow('holding-empty-1')],
    snapshotsByCode: {},
    lastNavMeta: normalizeLastNavMeta()
  };
}

export function normalizeHoldingsState(rawState = {}) {
  const rawRows = Array.isArray(rawState?.rows) ? rawState.rows : [];
  const meaningfulRows = sanitizeHoldingRows(rawRows, { filterInvalid: false }).filter((row) => hasMeaningfulHoldingRow(row));

  const snapshotsByCode = {};
  const rawSnapshots = rawState?.snapshotsByCode;

  if (rawSnapshots && typeof rawSnapshots === 'object') {
    for (const [code, entry] of Object.entries(rawSnapshots)) {
      const normalizedEntry = normalizeSnapshotEntry({ ...entry, code });
      if (normalizedEntry) {
        snapshotsByCode[normalizedEntry.code] = normalizedEntry;
      }
    }
  }

  return {
    fileName: String(rawState?.fileName || '').trim(),
    rows: meaningfulRows.length ? meaningfulRows : [createEmptyHoldingRow('holding-empty-1')],
    snapshotsByCode,
    lastNavMeta: normalizeLastNavMeta(rawState?.lastNavMeta)
  };
}

export function readHoldingsState() {
  if (typeof window === 'undefined' || !window.localStorage) {
    return createDefaultHoldingsState();
  }

  try {
    const rawValue = window.localStorage.getItem(HOLDINGS_STORAGE_KEY);
    if (!rawValue) {
      return createDefaultHoldingsState();
    }

    return normalizeHoldingsState(JSON.parse(rawValue));
  } catch (_error) {
    return createDefaultHoldingsState();
  }
}

export function persistHoldingsState(state = {}) {
  if (typeof window === 'undefined' || !window.localStorage) {
    return;
  }

  const normalizedState = normalizeHoldingsState(state);
  const rows = sanitizeHoldingRows(normalizedState.rows, { filterInvalid: false }).filter((row) => hasMeaningfulHoldingRow(row));
  const codeSet = new Set(getHoldingCodeList(rows));
  const snapshotsByCode = Object.fromEntries(
    Object.entries(normalizedState.snapshotsByCode || {}).filter(([code, entry]) => codeSet.has(code) || (entry?.latestNav > 0 && entry?.previousNav > 0))
  );

  const payload = {
    source: HOLDINGS_STORAGE_SOURCE,
    version: HOLDINGS_STORAGE_VERSION,
    fileName: normalizedState.fileName,
    rows,
    snapshotsByCode,
    lastNavMeta: normalizedState.lastNavMeta
  };

  window.localStorage.setItem(HOLDINGS_STORAGE_KEY, JSON.stringify(payload));
}


export async function requestHoldingsNav(codes = []) {
  return getNavSnapshots(codes);
}

export async function requestHoldingsNavHistory(code, { from = '', to = '', days = 365, force = false } = {}) {
  const normalized = getHoldingCodeList([{ code }]);
  const fundCode = normalized[0];
  if (!fundCode) {
    return { ok: false, code: '', items: [], error: '缺少有效基金代码' };
  }
  const payload = await getNavHistory(fundCode, { from, to, days, forceRefresh: force });
  const items = (Array.isArray(payload.items) ? payload.items : [])
    .map((item) => {
      const date = String(item?.date || '').slice(0, 10);
      const nav = round(Number(item?.nav) || 0, 4);
      return /^\d{4}-\d{2}-\d{2}$/.test(date) && nav > 0 ? { date, nav } : null;
    })
    .filter(Boolean);
  return {
    ok: payload?.ok !== false,
    code: fundCode,
    from: String(payload?.from || from || '').trim(),
    to: String(payload?.to || to || '').trim(),
    count: Math.max(Number(payload?.count) || items.length, items.length),
    items,
    generatedAt: String(payload?.generatedAt || '').trim(),
    cache: payload?.cache || null,
    stale: payload?.stale === true
  };
}
