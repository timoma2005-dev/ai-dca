// 2026-12-30 CF 迁移：原本机 market-collector `GET /fund-metrics?codes=` 已没有，
// 改用云端 ai-dca-market-collector `POST /api/mc/fund-metrics {codes}`（经 service binding），
// 字段从 snake_case 映射回旧形状（premiumPercent / asOf / expiresAt / quality / suspended）。
const toShanghaiIso = (v) => {
  const t = Date.parse(v || '');
  if (!Number.isFinite(t)) return '';
  return new Date(t + 8 * 3600e3).toISOString().replace('Z', '+08:00');
};

export async function fetchCollectorFundMetrics(codes = [], { fetchImpl = fetch, timeoutMs = 10000 } = {}) {
  const base = process.env.MARKET_COLLECTOR_URL || 'https://api.freebacktrack.tech/api/mc';
  const res = await fetchImpl(`${base}/fund-metrics`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ codes }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) return { ok: false, status: res.status, payload: null };
  const raw = await res.json().catch(() => null);
  const items = (raw && Array.isArray(raw.items) ? raw.items : []).map((it) => ({
    ...it,
    code: String(it?.code || it?.symbol || ''),
    premiumPercent: it?.premiumPercent ?? it?.computed_premium_percent ?? it?.vendor_premium_percent ?? null,
    asOf: it?.asOf || toShanghaiIso(it?.price_timestamp || it?.collected_at),
    expiresAt: it?.expiresAt || toShanghaiIso(it?.expires_at),
  }));
  return { ok: true, status: res.status, payload: { ...(raw || {}), items, generatedAt: toShanghaiIso(raw?.generatedAt) || new Date().toISOString() } };
}
