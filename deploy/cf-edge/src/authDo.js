import { DurableObject } from 'cloudflare:workers';
import { DatabaseSync } from 'node:sqlite';
import { createApp } from '../auth/server.js';
import { createApp as createCnDataApp } from '../cndata/server.js';
import { installFetchRouting } from './fetchRouting.js';
import { processOnce as authSyncOnce } from '../auth/syncWorker.js';
import { processOnce as cnSyncOnce } from '../cndata/syncDaemon.js';
import { deliverNotification, loadTestDeliverySettings } from '../cndata/notify/testDelivery.js';
import { runMonitorTick } from '../cndata/notify/switchMonitor.js';
import { isInTradingSession } from '../cndata/notify/switchStrategyPort.js';
const SWITCH_TICK_MS = 3000; // 切换策略监控：交易时段每 3 秒一次（原 cn-data switchMonitorLoop 每秒）

const SYNC_INTERVAL_MS = 30000;

// node http (req,res) 适配到 fetch。
async function runNodeHandler(handler, request) {
  const bodyBuf = ['GET', 'HEAD'].includes(request.method) ? null : new Uint8Array(await request.arrayBuffer());
  const headers = {};
  for (const [k, v] of request.headers) headers[k.toLowerCase()] = v;
  const u = new URL(request.url);
  const listeners = {};
  const req = {
    method: request.method, url: u.pathname + u.search, headers, socket: {},
    on(ev, cb) { (listeners[ev] ||= []).push(cb); if (ev === 'end') queueMicrotask(() => { if (bodyBuf?.length) (listeners.data || []).forEach((f) => f(Buffer.from(bodyBuf))); cb(); }); return req; },
    destroy() {},
  };
  return new Promise((resolve, reject) => {
    let status = 200; let outHeaders = {};
    const res = {
      writeHead(s, h = {}) { status = s; outHeaders = { ...outHeaders, ...h }; return res; },
      setHeader(k, v) { outHeaders[k] = v; },
      end(body) { resolve(new Response(status === 204 ? null : body ?? '', { status, headers: outHeaders })); },
    };
    Promise.resolve(handler(req, res)).catch(reject);
  });
}

export class AuthDO extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.db = new DatabaseSync(ctx.storage);
    globalThis.__aidcaDb = this.db;
    if (env.EMAIL) globalThis.__aidcaEmail = env.EMAIL;
    installFetchRouting(env);
    this.ready = false;
  }
  ensureApp() {
    const has = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='users'").get();
    if (!has) return null;
    if (!this.handler) this.handler = createApp(this.db);
    return this.handler;
  }
  async ensureAlarm() {
    if (!(await this.ctx.storage.getAlarm())) await this.ctx.storage.setAlarm(Date.now() + 5000);
  }
  // 原 auth syncWorker（5s）+ cn-data syncDaemon（30s）：把 outbox 推到 CF 云端 Worker（D1 副本、notify 规则）。
  async alarm() {
    const inSession = isInTradingSession(new Date());
    if (inSession) {
      try {
        const summary = await runMonitorTick(this.db, { now: new Date() });
        if ((summary.triggered || 0) > 0 || (summary.pushed || 0) > 0 || summary.error || (summary.skipped && summary.skipped !== 'outside-trading-session' && summary.skipped !== 'no-switch-clients')) {
          console.log('[switch-monitor]', JSON.stringify(summary));
        }
      } catch (err) { console.error('[switch-monitor] tick failed', err?.message || err); }
    }
    if (Date.now() - (this.lastSync || 0) < SYNC_INTERVAL_MS - 1000) {
      await this.ctx.storage.setAlarm(Date.now() + (inSession ? SWITCH_TICK_MS : SYNC_INTERVAL_MS));
      return;
    }
    this.lastSync = Date.now();
    const report = {};
    try {
      if (this.env.INTERNAL_SYNC_TOKEN) {
        process.env.INTERNAL_SYNC_TOKEN = this.env.INTERNAL_SYNC_TOKEN;
        report.auth = await authSyncOnce(this.db);
        const base = 'https://api.freebacktrack.tech';
        const config = { token: this.env.INTERNAL_SYNC_TOKEN, intervalMs: SYNC_INTERVAL_MS, urls: {
          notify: base + '/api/notify/internal/sync-rules', account: base + '/api/account/internal/sync', sync: base + '/api/sync/internal/sync-backup' } };
        if (this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='cn_sync_outbox'").get()) {
          report.cn = await cnSyncOnce(this.db, { config, fetchImpl: (u, init) => fetch(u, init) });
        }
      }
    } catch (err) {
      console.error('[do-alarm] sync failed', err?.message || err);
    }
    if (report.auth?.processed || report.cn?.processed) console.log('[do-alarm]', JSON.stringify(report));
    await this.ctx.storage.setAlarm(Date.now() + (isInTradingSession(new Date()) ? SWITCH_TICK_MS : SYNC_INTERVAL_MS));
  }

  // 一次性公告：写进每个用户的「通知记录」，配了 Bark / Server酱 / 邮箱的同时推送。按 noticeId 去重，可分批（offset/limit）。
  async broadcast({ noticeId, title, summary, body, url, send = false, offset = 0, limit = 1000, users: only = null }) {
    if (!noticeId || !title || !body) return { error: 'noticeId/title/body required' };
    let list = this.db.prepare('SELECT id, username FROM users ORDER BY created_at').all();
    if (Array.isArray(only) && only.length) list = list.filter((u) => only.includes(u.username));
    list = list.slice(offset, offset + limit);
    const stats = { users: list.length, mode: send ? 'send' : 'dry-run' };
    const lines = String(body).split('\n');
    for (const u of list) {
      const account = { userId: u.id, username: u.username, clientId: `account:${u.id}` };
      const settings = loadTestDeliverySettings(this.db, account);
      if (settings.bark?.enabled) stats.has_bark = (stats.has_bark || 0) + 1;
      if (settings.serverChan3?.enabled) stats.has_sc = (stats.has_sc || 0) + 1;
      if (settings.email?.address && settings.email?.enabled !== false) stats.has_email = (stats.has_email || 0) + 1;
      if (!send) continue;
      const eventId = `broadcast-${noticeId}-${u.id}`.replace(/[^a-zA-Z0-9:_.-]+/g, '-');
      const exists = this.db.prepare("SELECT 1 FROM notify_user_records WHERE owner_user_id = ? AND record_type = 'event' AND record_id = ?").get(u.id, `${account.clientId}::${eventId}`);
      if (exists) { stats.duplicate = (stats.duplicate || 0) + 1; continue; }
      const n = { eventId, eventType: 'account-notice', ruleId: `broadcast-${noticeId}`, title, summary: summary || title, body, body_md: lines.map((l) => (l ? `${l}  ` : '')).join('\n'), symbol: '', strategyName: '账号消息', triggerCondition: '站点公告', detailUrl: url || '', url: url || '' };
      try {
        const r = await deliverNotification(this.db, account, n, { reason: 'broadcast' });
        for (const c of r.events[0]?.channels || []) { const k = `${c.channel}:${c.status}`; stats[k] = (stats[k] || 0) + 1; }
      } catch (err) { stats.error = (stats.error || 0) + 1; stats.last_error = String(err?.message || err); }
    }
    return stats;
  }

  async fetch(request) {
    this.ctx.waitUntil(this.ensureAlarm());
    const url = new URL(request.url);
    if (url.pathname.startsWith('/__admin/')) {
      if (request.headers.get('x-admin-token') !== this.env.ADMIN_TOKEN || !this.env.ADMIN_TOKEN) return new Response('forbidden', { status: 403 });
      if (url.pathname === '/__admin/switch-tick-dry') {
        // 演练：指定时间跑一次切换监控，不推送不写状态以外的东西（deliver 打桩）
        const sent = [];
        const now = new Date(url.searchParams.get('at') || Date.now());
        const summary = await runMonitorTick(this.db, { now, deliver: async (_db, account, n) => { sent.push({ user: account?.username || account?.userId, title: n?.title }); return { events: [] }; } });
        return Response.json({ summary, sent });
      }
      if (url.pathname === '/__admin/exec' && request.method === 'POST') {
        const stmts = await request.json();
        let n = 0;
        this.ctx.storage.transactionSync(() => { for (const s of stmts) { this.db.sql.exec(s.sql, ...(s.args || [])); n++; } });
        return Response.json({ ok: true, n });
      }
      if (url.pathname === '/__admin/testmail' && request.method === 'POST') {
        const { to } = await request.json();
        try {
          const r = await this.env.EMAIL.send({ to, from: { email: 'notify@freebacktrack.tech', name: '美股策略助手' }, subject: '邮件通道测试（CF Worker）', text: '这是一封测试邮件：ai-dca 迁移到 Cloudflare 后的邮件通道。' });
          return Response.json({ ok: true, messageId: r?.messageId || null });
        } catch (err) { return Response.json({ ok: false, error: String(err?.message || err) }); }
      }
      if (url.pathname === '/__admin/broadcast' && request.method === 'POST') return Response.json(await this.broadcast(await request.json()));
      if (url.pathname === '/__admin/query' && request.method === 'POST') {
        const { sql, args = [] } = await request.json();
        return Response.json(this.db.sql.exec(sql, ...args).toArray());
      }
      return new Response('nf', { status: 404 });
    }
    const handler = this.ensureApp();
    if (!handler) return Response.json({ message: '认证服务数据未就绪' }, { status: 503 });
    if (request.headers.get('x-aidca-target') === 'cndata') {
      const hasCn = this.db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='notify_configs'").get();
      if (!hasCn) return Response.json({ message: '数据服务未就绪' }, { status: 503 });
      if (!this.cnHandler) this.cnHandler = createCnDataApp(this.db);
      return runNodeHandler(this.cnHandler, request);
    }
    return runNodeHandler(handler, request);
  }
}
