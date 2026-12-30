// DO / Worker 内对 api.freebacktrack.tech 的子请求改走 service binding（同 zone 子请求会绕过 Worker 路由直达假源站）。
let installed = false;
export function pickService(env, path) {
  if (path === '/api/geo') return env.SVC_GEO;
  if (path.startsWith('/api/account/')) return env.SVC_ACCOUNT;
  if (path.startsWith('/api/mc/')) return env.SVC_MC;
  if (path.startsWith('/api/markets/')) return env.SVC_MARKETS;
  if (path.startsWith('/api/sync/')) return env.SVC_SYNC;
  if (path.startsWith('/api/etf-pcf')) return env.SVC_ETF;
  if (path.startsWith('/api/notify') || path.startsWith('/api/wechat')) return env.SVC_NOTIFY;
  return env.SVC_DEFAULT;
}
export function installFetchRouting(env) {
  if (installed) return;
  installed = true;
  const orig = globalThis.fetch.bind(globalThis);
  globalThis.fetch = (input, init) => {
    const req = new Request(input, init);
    const u = new URL(req.url);
    if (u.hostname === 'api.freebacktrack.tech') {
      const svc = pickService(env, u.pathname);
      if (svc) return svc.fetch(req);
    }
    return orig(req);
  };
}
