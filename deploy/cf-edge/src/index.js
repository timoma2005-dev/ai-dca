export { AuthDO } from './authDo.js';
export { RotatorDO } from './rotatorDo.js';
export { PullbackDO } from './pullbackDo.js';
import { updateEtfHistory } from './etfHistory.js';
import { hongli, refreshHongli } from './hongli.js';
import { switchGuideRoute, updateSwitchGuides } from './switchGuide.js';
import { updateHomePremium, importHomePremiumCache, premiumHistoryRoute, demoTeaserRoute } from './homePremium.js';
// ai-dca CN 应急前端：静态文件存 KV（key = 路径），/api/* 转发云端 Worker。
const UPSTREAM = 'https://api.freebacktrack.tech';
const TYPES = { html: 'text/html; charset=utf-8', js: 'application/javascript; charset=utf-8', mjs: 'application/javascript; charset=utf-8', css: 'text/css; charset=utf-8', json: 'application/json; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', ico: 'image/x-icon', txt: 'text/plain; charset=utf-8', woff2: 'font/woff2', woff: 'font/woff', webmanifest: 'application/manifest+json', xml: 'application/xml', map: 'application/json' };

// 同 zone 的子请求不会触发 api.freebacktrack.tech 上的 Worker 路由（会直达假源站 522），所以用 service binding 按路径分发。
function pickService(env, path) {
  if (path === '/api/geo') return env.SVC_GEO;
  if (path.startsWith('/api/account/')) return env.SVC_ACCOUNT;
  if (path.startsWith('/api/mc/')) return env.SVC_MC;
  if (path.startsWith('/api/markets/')) return env.SVC_MARKETS;
  if (path.startsWith('/api/sync/')) return env.SVC_SYNC;
  if (path.startsWith('/api/etf-pcf')) return env.SVC_ETF;
  if (path.startsWith('/api/notify') || path.startsWith('/api/wechat')) return env.SVC_NOTIFY;
  return env.SVC_DEFAULT;
}

async function proxyApi(request, url, env) {
  const target = new URL(url.pathname + url.search, UPSTREAM);
  const headers = new Headers(request.headers);
  headers.delete('host');
  const init = { method: request.method, headers, redirect: 'manual' };
  if (!['GET', 'HEAD'].includes(request.method)) init.body = request.body;
  const svc = pickService(env, url.pathname);
  return svc ? svc.fetch(new Request(target, init)) : fetch(target, init);
}

// 原 nginx：/api/notify/*、/api/account/*、/api/sync/analytics/track、/api/sync → cn-data（8081）。
function cnDataPath(path) {
  if (path === '/api/sync') return '/sync';
  if (path === '/api/sync/analytics/track') return path;
  if (path.startsWith('/api/notify/nasdaq-radar') || path.startsWith('/api/notify/share-report')) return null;
  if (path.startsWith('/api/notify/') || path.startsWith('/api/account/')) return path;
  return null;
}

// 前端静态文件：Workers Static Assets（绑定 STATIC，目录 ./static），Worker 先跑再取文件，统一补缓存头。
async function serveAsset(request, env, path) {
  const u = new URL(request.url);
  u.pathname = path;
  u.search = '';
  const res = await env.STATIC.fetch(new Request(u, { method: request.method, headers: request.headers }));
  if (res.status === 404) return null;
  if (res.status >= 300 && res.status < 400) return res;
  const ext = path.endsWith('/') ? 'html' : (path.split('/').pop().includes('.') ? path.split('.').pop().toLowerCase() : 'html');
  const headers = new Headers(res.headers);
  headers.set('cache-control', ext === 'html' || path.endsWith('-sw.js') ? 'no-cache' : path.startsWith('/react-assets') ? 'public, max-age=31536000, immutable' : 'public, max-age=600');
  return new Response(res.body, { status: res.status, headers });
}

// 公众号文章存档（原服务器 /var/www/wechat 静态站）随 12-29 宕机丢失、未备份；恢复前 /wechat/* 返回提示页，避免 iframe 套进 SPA 白屏。
const WECHAT_PLACEHOLDER = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light only"><title>文章存档恢复中</title>
<style>body{margin:0;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;background:#fff;color:#1f2937}.w{max-width:520px;margin:0 auto;padding:64px 24px;text-align:center}h1{font-size:20px;margin:0 0 12px}p{font-size:15px;line-height:1.7;color:#6b7280;margin:0}</style></head>
<body><div class="w"><h1>文章存档恢复中</h1><p>服务器迁移后，公众号文章存档暂时无法访问，正在恢复。<br>其它功能不受影响。</p></div>
<script>try{parent.postMessage({type:'wechat-article:height',height:document.documentElement.scrollHeight},location.origin)}catch(e){}</script></body></html>`;
function wechatPlaceholder(request) {
  return new Response(request.method === 'HEAD' ? null : WECHAT_PLACEHOLDER, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-cache' } });
}

// 日内轮动：原 nginx auth_request(api:rotator) → 这里先问 AuthDO /check，再按池转 RotatorDO。
async function rotator(request, url, env) {
  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const ch = new Headers();
  for (const k of ['authorization', 'cookie']) if (request.headers.get(k)) ch.set(k, request.headers.get(k));
  const check = await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:rotator', url.origin), { headers: ch }));
  if (!check.ok) return new Response(await check.text(), { status: check.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const pool = url.searchParams.get('pool') === 'sp500' ? 'sp500' : 'ndx';
  const headers = new Headers(request.headers);
  headers.set('x-auth-user-id', check.headers.get('x-auth-user-id') || '');
  headers.set('x-auth-username', encodeURIComponent(check.headers.get('x-auth-username') || ''));
  const stub = env.ROTATOR.get(env.ROTATOR.idFromName(pool));
  return stub.fetch(new Request(request.url, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body }));
}

// 份额「历史」页签：原 nginx auth_request(api:etf-history) + 静态 JSON → KV /__data/etf-history/*.json
async function etfHistory(request, url, env) {
  const m = url.pathname.match(/^\/api\/etf-history\/([0-9]{6}|index|home-premium)\.json$/);
  if (!m) return new Response('not found', { status: 404 });
  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const ch = new Headers();
  for (const k of ['authorization', 'cookie']) if (request.headers.get(k)) ch.set(k, request.headers.get(k));
  const check = await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:etf-history', url.origin), { headers: ch }));
  if (!check.ok) return new Response(await check.text(), { status: check.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  const body = await env.ASSETS.get(`/__data/etf-history/${m[1]}.json`, { type: 'arrayBuffer' });
  if (body === null) return new Response('{"error":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } });
  return new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'private, no-store' } });
}

// 回调助手：原 nginx auth_request(api:pullback) → AuthDO /check，再转 PullbackDO。
async function pullback(request, url, env) {
  if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method Not Allowed', { status: 405 });
  const auth = env.AUTH.get(env.AUTH.idFromName('main'));
  const ch = new Headers();
  for (const k of ['authorization', 'cookie']) if (request.headers.get(k)) ch.set(k, request.headers.get(k));
  const check = await auth.fetch(new Request(new URL('/api/sync/auth/check?perm=api:pullback', url.origin), { headers: ch }));
  if (!check.ok) return new Response(await check.text(), { status: check.status, headers: { 'content-type': 'application/json; charset=utf-8' } });
  return env.PULLBACK.get(env.PULLBACK.idFromName('main')).fetch(new Request(request.url, { method: 'GET' }));
}

export default {
  async scheduled(event, env, ctx) {
    if (event.cron === '5 11 * * 1-5') {
      // 红利低波：工作日北京 19:05
      ctx.waitUntil(refreshHongli(env).then((r) => console.log('[hongli]', JSON.stringify(r))).catch((e) => console.error('[hongli]', e?.stack || e)));
      return;
    }
    // 换基引导日线溢价：随份额历史一起（09:45 / 12:30 / 22:30）
    ctx.waitUntil(updateSwitchGuides(env).then((r) => console.log('[switch-guide]', JSON.stringify(r))).catch((e) => console.error('[switch-guide]', e?.stack || e)));
    // 首页长周期溢价（原 12:45 / 22:45，这里随份额历史 cron）
    ctx.waitUntil(updateHomePremium(env).then((r) => console.log('[home-premium]', JSON.stringify(r))).catch((e) => console.error('[home-premium]', e?.stack || e)));
    // 份额历史：工作日北京 09:45 / 12:30 / 22:30
    ctx.waitUntil(updateEtfHistory(env).then((r) => console.log('[etf-history]', JSON.stringify(r))).catch((e) => console.error('[etf-history]', e?.stack || e)));
  },
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (url.pathname === '/__admin/etf-history-run' && request.headers.get('x-admin-token') === env.ADMIN_TOKEN && env.ADMIN_TOKEN) {
      return Response.json(await updateEtfHistory(env));
    }
    if (url.pathname === '/__admin/switch-guide-run' && request.headers.get('x-admin-token') === env.ADMIN_TOKEN && env.ADMIN_TOKEN) return Response.json(await updateSwitchGuides(env));
    if (url.pathname === '/api/notify/switch/guide') return switchGuideRoute(request, url, env);
    // 原服务器 market-collector 的服务端回测（/api/market-collector/backtest）已随宕机下线；回 502 让前端自动改用浏览器 JS 引擎。
    if (url.pathname.startsWith('/api/market-collector/premium/')) return (await premiumHistoryRoute(url, env)) || new Response('{"error":"not_found"}', { status: 404 });
    if (url.pathname.startsWith('/api/notify/demo-teaser/')) { const r = await demoTeaserRoute(request, url, env); if (r) return r; }
    if (url.pathname.startsWith('/__admin/home-premium') && env.ADMIN_TOKEN && request.headers.get('x-admin-token') === env.ADMIN_TOKEN) {
      return Response.json(request.method === 'POST' ? await importHomePremiumCache(env, await request.json()) : await updateHomePremium(env));
    }
    if (url.pathname === '/api/market-collector/health') return Response.json({ ok: true, edge: true });
    // GoatCounter（原 CN 机 :8085）随服务器下线：静默 204，避免回落到 SPA 首页 HTML。
    if (url.pathname === '/gc/count' || url.pathname === '/gc/count.js') return new Response(null, { status: 204 });
    if (url.pathname.startsWith('/api/market-collector/')) return Response.json({ ok: false, error: '服务端回测暂不可用，已改用浏览器引擎' }, { status: 502 });
    const cnPath = cnDataPath(url.pathname);
    if (cnPath) {
      const stub = env.AUTH.get(env.AUTH.idFromName('main'));
      const headers = new Headers(request.headers);
      headers.set('x-real-ip', request.headers.get('cf-connecting-ip') || '');
      headers.set('x-aidca-target', 'cndata');
      const target = new URL(cnPath + url.search, url.origin);
      return stub.fetch(new Request(target, { method: request.method, headers, body: ['GET', 'HEAD'].includes(request.method) ? undefined : request.body }));
    }
    if (url.pathname === '/__admin/rotator-composite' && env.ADMIN_TOKEN && request.headers.get('x-admin-token') === env.ADMIN_TOKEN) {
      const pool = url.searchParams.get('pool') === 'sp500' ? 'sp500' : 'ndx';
      const op = request.method === 'POST' ? '__composite_import' : url.searchParams.get('view') ? '__debug' : '__composite';
      return env.ROTATOR.get(env.ROTATOR.idFromName(pool)).fetch(new Request(new URL(`/api/rotator/${op}?pool=${pool}`, url.origin), { method: request.method, headers: { 'x-admin-token': env.ADMIN_TOKEN, 'content-type': 'application/json' }, body: request.method === 'POST' ? request.body : undefined }));
    }
    if (url.pathname.startsWith('/api/rotator/')) return rotator(request, url, env);
    if (url.pathname.startsWith('/api/etf-history/')) return etfHistory(request, url, env);
    if (url.pathname.startsWith('/__admin/pullback/')) return env.PULLBACK.get(env.PULLBACK.idFromName('main')).fetch(new Request(new URL(url.pathname.replace('/__admin/pullback', '/__admin') + url.search, url.origin), request));
    if (url.pathname === '/__admin/hongli-refresh' && request.headers.get('x-admin-token') === env.ADMIN_TOKEN && env.ADMIN_TOKEN) return Response.json(await refreshHongli(env));
    if (url.pathname.startsWith('/api/hongli/')) return hongli(request, url, env);
    if (url.pathname === '/api/pullback' || url.pathname.startsWith('/api/pullback/')) return pullback(request, url, env);
    if (url.pathname.startsWith('/api/sync/auth/') || url.pathname.startsWith('/__admin/')) {
      const stub = env.AUTH.get(env.AUTH.idFromName('main'));
      const headers = new Headers(request.headers);
      headers.set('x-real-ip', request.headers.get('cf-connecting-ip') || '');
      return stub.fetch(new Request(request, { headers }));
    }
    if (url.pathname.startsWith('/api/')) return proxyApi(request, url, env);
    if (!['GET', 'HEAD'].includes(request.method)) return new Response('Method Not Allowed', { status: 405 });
    const path = url.pathname;
    if (path.startsWith('/__data')) return new Response('Not Found', { status: 404 });
    const hit = await serveAsset(request, env, path);
    if (hit) return hit;
    if (path.startsWith('/wechat/')) return wechatPlaceholder(request);
    const last = path.split('/').pop();
    if (last.includes('.') && !last.endsWith('.html')) return new Response('Not Found', { status: 404 });
    return (await serveAsset(request, env, '/index.html')) || new Response('Not Found', { status: 404 });
  },
};
