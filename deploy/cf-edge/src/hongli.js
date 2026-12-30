import seed from '../../hongli/data.json' with { type: 'json' };
import embedHtml from '../../hongli/embed.html' with { type: 'text' };

const KEY = '/__data/hongli/data.json';
const CSI_URL = 'https://www.csindex.com.cn/csindex-home/perf/index-perf';
const DATA_PATH = '/api/hongli/data.json';
const EMBED_PATH = '/api/hongli/embed';
const REFRESH_PATH = '/api/hongli/refresh';

function json(body, status = 200) {
  return Response.json(body, { status, headers: { 'cache-control': 'private, no-store' } });
}

export function mergeIndexSeries(base, rows, code) {
  const points = new Map(base.map(([date, close]) => [date, close]));
  for (const row of rows) {
    const date = String(row?.tradeDate || '');
    const close = Number(row?.close);
    if (row?.indexCode === code && /^\d{8}$/.test(date) && Number.isFinite(close) && close > 0) {
      points.set(date, close);
    }
  }
  return [...points].sort(([a], [b]) => a.localeCompare(b));
}

function shanghaiToday(now) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(now);
  const field = (type) => parts.find((part) => part.type === type).value;
  return field('year') + field('month') + field('day');
}

function previousWeek(date) {
  const value = new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(4, 6)) - 1, Number(date.slice(6))));
  value.setUTCDate(value.getUTCDate() - 7);
  return value.toISOString().slice(0, 10).replaceAll('-', '');
}

export async function collectHongli(base, fetcher = fetch, now = new Date()) {
  const today = shanghaiToday(now);
  const indices = {};
  for (const [key, index] of Object.entries(base.indices)) {
    const lastDate = index.series.at(-1)?.[0];
    if (!/^\d{8}$/.test(lastDate || '')) throw new Error('Invalid index history');
    const from = previousWeek(lastDate);
    if (from > today) throw new Error('Index history is newer than today');
    const url = `${CSI_URL}?indexCode=${encodeURIComponent(index.code)}&startDate=${from}&endDate=${today}`;
    const response = await fetcher(url, {
      headers: { 'User-Agent': 'Mozilla/5.0 (compatible; AI-DCA/1.0)' },
      signal: AbortSignal.timeout(12000),
    });
    if (!response.ok) throw new Error(`CSI ${index.code} HTTP ${response.status}`);
    const payload = await response.json();
    if (payload.code !== '200' || !Array.isArray(payload.data)) throw new Error(`CSI ${index.code} invalid response`);
    indices[key] = { ...index, series: mergeIndexSeries(index.series, payload.data, index.code) };
  }
  return {
    updatedAt: new Intl.DateTimeFormat('sv-SE', {
      timeZone: 'Asia/Shanghai', dateStyle: 'short', timeStyle: 'medium',
    }).format(now),
    indices,
  };
}

async function currentData(env) {
  return (await env.ASSETS.get(KEY, { type: 'json' })) || seed;
}

export async function updateHongli(env, fetcher = fetch, now = new Date()) {
  const data = await collectHongli(await currentData(env), fetcher, now);
  await env.ASSETS.put(KEY, JSON.stringify(data));
  return data;
}

export async function hongli(request, env) {
  const url = new URL(request.url);
  const path = url.pathname;
  if (![DATA_PATH, EMBED_PATH, REFRESH_PATH].includes(path)) return json({ error: 'Not found' }, 404);
  if (request.method !== (path === REFRESH_PATH ? 'POST' : 'GET')) return json({ error: 'Method not allowed' }, 405);
  if (path === REFRESH_PATH) {
    const origin = request.headers.get('origin');
    if ((origin && origin !== url.origin) || (!origin && !request.headers.has('authorization'))) {
      return json({ error: '无权限访问' }, 403);
    }
  }

  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const headers = new Headers();
  for (const name of ['authorization', 'cookie']) {
    if (request.headers.has(name)) headers.set(name, request.headers.get(name));
  }
  let check;
  try {
    check = await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:hongli', url.origin), { headers }));
  } catch {
    return json({ error: '身份验证暂不可用' }, 503);
  }
  if (!check.ok) {
    const status = check.status === 401 ? 401 : check.status === 403 ? 403 : 503;
    return json({ error: status === 401 ? '请先登录' : status === 403 ? '无权限访问' : '身份验证暂不可用' }, status);
  }

  if (path === EMBED_PATH) {
    return new Response(embedHtml, { headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'private, no-store',
      'content-security-policy': "frame-ancestors 'self'",
    } });
  }
  if (path === DATA_PATH) return json(await currentData(env));
  try {
    const data = await updateHongli(env);
    return json({ ok: true, updatedAt: data.updatedAt });
  } catch {
    return json({ error: '中证指数数据暂不可用；未覆盖已有行情。' }, 502);
  }
}
