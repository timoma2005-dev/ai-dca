// cn-data notify Phase 2 routes: port of the notify worker's account-scoped
// endpoints to synchronous node:sqlite (docs/plan-all-routes-to-cn.md Phase 2):
//   GET /api/notify/status (?view=summary|details)
//   GET /api/notify/events
//   GET/POST /api/notify/holdings-rule
//
// Ports:
// - workers/notify/src/accountReadRoutes.js (handleAccountStatus, handleAccountEvents)
// - workers/notify/src/accountRuleRoutes.js (handleFastHoldingsRule)
// - workers/notify/src/accountResourceSettings.js (resource-backed channel merge)
// - workers/notify/src/channels/email.js (normalizeEmailConfig/maskEmailAddress)
// - workers/notify/src/channels/serverChan3.js (maskServerChan3SendKey)
// - workers/notify/src/holdingsNavSupport.js (normalizeHoldingsDigest)
//
// Auth: Bearer session tokens are validated via authSession.resolveUserId,
// the same pattern as /api/account/v1/* routes. Error responses keep the
// notify worker's shape ({ error: message, code }) because the frontend
// (src/app/notifySync.js requestNotify) reads payload.code.
//
// Response bodies are kept byte-identical to the notify worker for the
// account paths because the frontend normalizers
// (normalizeNotifyStatusSummary, normalizeNotifyStatusDetails,
// webNotifyClient, useHoldingsDailyPush) depend on them.
//
// Data sources in cn-data:
// - notify_user_records: replica of the worker's D1 table (migration 003).
//   Holds event / delivery-failure / registration rows plus legacy
//   client / client-channel / client-meta records.
// - account_resource_records: canonical channel settings (resource
//   'notify/client-config'), read first; notify_user_records is the fallback.
// - notify_configs (config_key 'holdings-rule'): holdings-rule storage, the
//   same key the CF->CN migration wrote (scripts/migrate-cf-to-cn/migration.mjs).
//
// Outbox policy: holdings-rule writes upsert notify_configs and enqueue a
// 'notify'/'upsert-config' event inside the same transaction, matching what
// workers/notify/src/internalSyncRules.js consumes ('holdings-rule' is mapped
// back to `holdings-rule:account:<user>` there).
//
// /api/notify/email/* is handled here (migrated from CF worker 2026-10-13).
// Ports workers/notify/src/accountEmailRoutes.js (handleFastEmailRoute)
// and workers/notify/src/emailVerification.js.

import { handleChannelToggle, readBark, readServerChan3, publicBark, publicServerChan3 } from './channelToggle.js';
import { HttpError, resolveUserId } from '../authSession.js';
import { nowIso, withTransaction } from '../db.js';
import { enqueueEvent } from '../outbox.js';
import { compileNotifyRules, normalizeNotifyPayload } from './rules.js';
import { getResourceDescriptor } from '../account/catalog.js';
import { readResourceRow } from '../account/store.js';
import { writeResourceRecord } from '../account/recordStore.js';
import { deliverTestNotification, normalizeTestTarget, notificationFromTestPayload } from './testDelivery.js';
import { readEveningDigestFile } from './eveningDigest.js';
import {
  handleEmailSave,
  handleEmailSendCode,
  handleEmailStatus,
  handleEmailToggle,
  handleEmailUseAccount,
  handleEmailVerify
} from './emailRoutes.js';

const HOLDINGS_RULE_CONFIG_KEY = 'holdings-rule';
const CLIENT_CONFIG_RESOURCE = 'notify/client-config';

const baseHeaders = {
  'cache-control': 'no-store',
  'access-control-expose-headers': 'etag, x-resource-revision'
};

function ok(body, headers = {}) {
  return { status: 200, body, headers: { ...baseHeaders, ...headers } };
}

function fail(error) {
  if (error instanceof HttpError) {
    const body = { error: error.message, code: error.code };
    // Pass through worker-compatible extra fields (e.g. canRebind on EMAIL_REBIND_REQUIRED).
    if (error.canRebind !== undefined) body.canRebind = error.canRebind;
    return { status: error.status, body, headers: baseHeaders };
  }
  console.error('[cn-data notify] 未处理异常', error);
  return { status: 500, body: { error: '服务异常，请稍后重试', code: 'INTERNAL_ERROR' }, headers: baseHeaders };
}

// --- small helpers (ports of worker locals) ---

function text(value = '', max = 240) { return String(value ?? '').trim().slice(0, max); }
function parse(value, fallback = {}) { try { const data = JSON.parse(String(value || '')); return data && typeof data === 'object' ? data : fallback; } catch { return fallback; } }

function normalizeNotifyUserId(value = '') { return String(value || '').trim().replace(/[^a-zA-Z0-9:_-]/g, '').slice(0, 96); }
function buildAccountClientId(userId = '') {
  const id = normalizeNotifyUserId(userId);
  return id ? String(`account:${id}`).trim().slice(0, 120) : '';
}

function maskServerChan3SendKey(value = '') {
  const normalized = String(value || '').trim();
  return normalized ? `${normalized.slice(0, 6)}...${normalized.slice(-4)}` : '';
}

function normalizeEmailAddress(value = '') {
  const email = String(value || '').trim().toLowerCase();
  if (!email || email.length > 254) return '';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return '';
  return email;
}

function normalizeEmailConfig(value = {}) {
  const input = value && typeof value === 'object' ? value : {};
  const address = normalizeEmailAddress(input.address || '');
  const verified = Boolean(address && input.verified);
  return {
    address,
    verified,
    verifiedAt: verified ? String(input.verifiedAt || '').trim() : '',
    enabled: Boolean(verified && input.enabled)
  };
}

function maskEmailAddress(value = '') {
  const email = normalizeEmailAddress(value);
  if (!email) return '';
  const [local, domain] = email.split('@');
  if (!local || !domain) return '';
  const visible = local.length <= 2 ? local.slice(0, 1) : local.slice(0, 2);
  return `${visible}${'*'.repeat(Math.min(Math.max(local.length - visible.length, 2), 6))}@${domain}`;
}

function normalizeHoldingsDigest(digest) {
  const result = { version: 1, generatedAt: '', exchange: [], otc: [] };
  if (!digest || typeof digest !== 'object') return result;
  if (digest.generatedAt) result.generatedAt = String(digest.generatedAt);
  let totalWeight = 0;
  for (const bucket of ['exchange', 'otc']) {
    const list = Array.isArray(digest[bucket]) ? digest[bucket] : [];
    for (const entry of list) {
      const code = String(entry?.code || '').trim();
      const weight = Number(entry?.weight);
      const rawKind = String(entry?.kind || bucket).trim().toLowerCase();
      const kind = rawKind === 'exchange' || rawKind === 'otc' || rawKind === 'qdii' ? rawKind : bucket;
      if (!/^\d{6}$/.test(code)) continue;
      if (!Number.isFinite(weight) || weight <= 0 || weight > 1) continue;
      result[bucket].push({ code, weight, kind });
      totalWeight += weight;
    }
  }
  // 软限制：总权重 ≤ 1.5（两个 bucket 各自合计 ≤ 1，上限考虑取整冗余）
  if (totalWeight > 1.5) return result;
  return result;
}

// --- account resource notify settings (port of accountResourceSettings.js) ---

function resourceText(value = '', max = 5000) { return String(value ?? '').trim().slice(0, max); }

function readAccountResourceNotifySettings(db, userId) {
  const owner = resourceText(userId, 96);
  if (!owner) return null;
  const rows = db.prepare(`SELECT record_id, payload, deleted FROM account_resource_records
    WHERE user_id = ? AND resource = ? ORDER BY position ASC, record_id ASC`).all(owner, CLIENT_CONFIG_RESOURCE);
  if (!rows.length) return null;
  const settings = { barkDeviceKey: '', serverChan3: {}, email: {} };
  let meta = {};
  const channels = new Set();
  for (const row of rows) {
    const id = String(row?.record_id || '');
    if (id.startsWith('channel:')) channels.add(id);
    if (Number(row?.deleted || 0) === 1) continue;
    const value = parse(row?.payload);
    if (id === '__meta__') {
      meta = value;
    } else if (id === 'channel:bark') {
      settings.barkDeviceKey = resourceText(value.barkDeviceKey, 512);
    } else if (id === 'channel:serverchan3') {
      settings.serverChan3 = {
        uid: resourceText(value.serverChan3Uid || value.serverChan3?.uid, 240),
        sendKey: resourceText(value.serverChan3SendKey || value.serverChan3?.sendKey, 512)
      };
    } else if (id === 'channel:email') {
      settings.email = value.email && typeof value.email === 'object' ? value.email : value;
    }
  }
  return { settings, meta, channels, hasResource: true };
}

function mergeAccountResourceNotifySettings(base = {}, resource = null) {
  if (!resource?.hasResource) return base;
  const settings = resource.settings || {};
  const channels = resource.channels instanceof Set ? resource.channels : new Set();
  return {
    ...base,
    ...resource.meta,
    ...(channels.has('channel:bark') ? { barkDeviceKey: resourceText(settings.barkDeviceKey || '', 512) } : {}),
    ...(channels.has('channel:serverchan3') ? { serverChan3: settings.serverChan3 && typeof settings.serverChan3 === 'object' ? settings.serverChan3 : {} } : {}),
    ...(channels.has('channel:email') ? { email: settings.email && typeof settings.email === 'object' ? settings.email : {} } : {})
  };
}

// --- notify_user_records access (replica of the worker's D1 table) ---

function recordRows(db, owner, type, limit = 64) {
  return db.prepare(`SELECT record_id, payload FROM notify_user_records
    WHERE owner_user_id = ? AND record_type = ? ORDER BY updated_at DESC LIMIT ?`).all(owner, type, limit);
}

function parseValue(row) { return parse(row?.payload)?.value; }

// --- auth ---

function resolveAccount(url, body, headers) {
  const { id, username } = resolveUserId(url, body, headers);
  const userId = normalizeNotifyUserId(id);
  const accountUsername = text(username, 48).toLowerCase();
  if (!userId || !accountUsername) throw new HttpError(401, 'AUTH_REQUIRED', '请先登录账户。');
  return { userId, username: accountUsername, clientId: buildAccountClientId(userId) };
}

// --- GET /api/notify/status ---

function handleStatusSummary(db, account) {
  const resourceSettings = readAccountResourceNotifySettings(db, account.userId);
  const ids = [`${account.clientId}::bark`, `${account.clientId}::serverchan3`, `${account.clientId}::email`];
  const records = db.prepare(`SELECT record_type, record_id, payload FROM notify_user_records
    WHERE owner_user_id = ? AND ((record_type = 'client' AND record_id = ?)
    OR (record_type = 'client-channel' AND record_id IN (?, ?, ?))
    OR (record_type = 'client-meta' AND record_id = ?))`)
    .all(account.userId, account.clientId, ...ids, account.clientId);
  const counts = db.prepare(`SELECT SUM(record_type='event') event_count,
    SUM(record_type='delivery-failure') failure_count,
    SUM(record_type='registration') registration_count
    FROM notify_user_records WHERE owner_user_id = ?`).get(account.userId) || {};
  const state = { client: {}, meta: {}, bark: '', server: {}, email: {} };
  for (const row of records) {
    const value = parse(row.payload);
    if (row.record_type === 'client') state.client = value;
    else if (row.record_type === 'client-meta') state.meta = value;
    else if (String(row.record_id).endsWith('::bark')) state.bark = text(value.barkDeviceKey);
    else if (String(row.record_id).endsWith('::serverchan3')) state.server = value.serverChan3 || {};
    else if (String(row.record_id).endsWith('::email')) state.email = value.email || {};
  }
  if (resourceSettings?.hasResource) {
    const merged = mergeAccountResourceNotifySettings({
      ...state.client,
      ...state.meta,
      barkDeviceKey: state.bark,
      serverChan3: state.server,
      email: state.email
    }, resourceSettings);
    state.client = { ...state.client, ...resourceSettings.meta };
    state.bark = text(merged.barkDeviceKey);
    state.server = merged.serverChan3 || {};
    state.email = merged.email || {};
  }
  const bark = readBark(db, account);
  const server = readServerChan3(db, account);
  const email = normalizeEmailConfig(state.email);
  const registrationCount = Number(counts?.registration_count) || 0;
  return ok({
    ok: true,
    schemaVersion: 1,
    data: {
      account: {
        clientId: account.clientId,
        accountClientId: account.clientId,
        username: account.username,
        label: text(state.client.clientLabel) || `账号通知 · ${account.username}`,
        notifyGroupId: account.clientId
      },
      channels: {
        bark: { ...publicBark(bark), configured: Boolean(bark.deviceKey && bark.enabled) },
        serverChan3: { ...publicServerChan3(server), configured: Boolean(server.uid && server.sendKey && server.enabled) },
        email: {
          maskedAddress: maskEmailAddress(email.address),
          verified: Boolean(email.verified),
          verifiedAt: text(email.verifiedAt) || null,
          enabled: Boolean(email.enabled),
          configured: Boolean(email.address && email.verified && email.enabled)
        },
        webWs: { configured: registrationCount > 0 }
      },
      rules: {
        planRuleCount: Number(state.meta?.counts?.planRuleCount) || 0,
        dcaRuleCount: Number(state.meta?.counts?.dcaRuleCount) || 0,
        totalRuleCount: Number(state.meta?.counts?.totalRuleCount) || 0
      },
      timestamps: {
        lastSyncedAt: text(state.meta.lastSyncedAt) || null,
        lastCheckedAt: text(state.meta.lastCheckedAt) || null,
        lastTestedAt: text(state.meta.lastTestedAt) || null
      },
      delivery: {
        eventCount: Number(counts?.event_count) || 0,
        failureCount: Number(counts?.failure_count) || 0
      },
      webSockets: {
        groupId: account.clientId,
        groupMemberCount: registrationCount,
        registrationCount,
        currentClientId: account.clientId,
        currentClientRegistrationCount: registrationCount,
        pairedRegistrationCount: registrationCount,
        unpairedRegistrationCount: 0
      }
    }
  });
}

function handleStatusDetails(db, account) {
  const events = recordRows(db, account.userId, 'event', 30).map(parseValue).filter(Boolean);
  const failures = recordRows(db, account.userId, 'delivery-failure', 30).map(parseValue).filter(Boolean);
  const registrations = recordRows(db, account.userId, 'registration', 64).map((row) => parse(row?.payload)).filter(Boolean);
  const current = registrations.filter((item) => (item.pairedClients || [])
    .some((paired) => paired.groupId === account.clientId || paired.clientId === account.clientId));
  return ok({
    ok: true,
    schemaVersion: 1,
    data: {
      account: { clientId: account.clientId, accountClientId: account.clientId },
      delivery: {
        eventCount: events.length,
        lastEvent: events[0] || null,
        failureCount: failures.length,
        failures
      },
      webSockets: {
        groupMemberClientIds: current.flatMap((item) => (item.pairedClients || []).map((paired) => paired.clientId)).filter(Boolean),
        registrations,
        currentClientRegistrations: current
      }
    }
  });
}

// --- GET /api/notify/events ---

function handleEvents(db, account) {
  const events = recordRows(db, account.userId, 'event', 30).map(parseValue).filter(Boolean);
  return ok({ events });
}

// --- GET/POST /api/notify/holdings-rule ---

const DIGEST_RULE_CONFIG_KEY = 'evening-digest-rule';

function readDigestRule(db, userId) {
  const row = db.prepare('SELECT * FROM notify_configs WHERE user_id = ? AND config_key = ?')
    .get(userId, DIGEST_RULE_CONFIG_KEY);
  if (!row) return null;
  try {
    const value = JSON.parse(row.payload);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function handleDigestRuleGet(db, account) {
  const stored = readDigestRule(db, account.userId);
  // 与投递逻辑一致：默认开启，显式关闭才停发。
  return ok(stored
    ? { enabled: stored.enabled !== false, updatedAt: stored.updatedAt || '', defaultEnabled: !stored || stored.enabled === undefined }
    : { enabled: true, updatedAt: '', defaultEnabled: true });
}

function handleDigestRulePost(db, account, body) {
  const now = nowIso();
  const value = { enabled: Boolean(body?.enabled), updatedAt: now, accountUsername: account.username };
  const row = withTransaction(db, () => {
    db.prepare(`INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, config_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
      .run(account.userId, DIGEST_RULE_CONFIG_KEY, JSON.stringify(value), now);
    return db.prepare('SELECT * FROM notify_configs WHERE user_id = ? AND config_key = ?')
      .get(account.userId, DIGEST_RULE_CONFIG_KEY);
  });
  const saved = JSON.parse(row.payload);
  return ok({ enabled: saved.enabled !== false, updatedAt: saved.updatedAt || '', defaultEnabled: false });
}

function readHoldingsRule(db, userId) {
  const row = db.prepare('SELECT * FROM notify_configs WHERE user_id = ? AND config_key = ?')
    .get(userId, HOLDINGS_RULE_CONFIG_KEY);
  if (!row) return null;
  try {
    const value = JSON.parse(row.payload);
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

function holdingsRuleResponse(stored) {
  return stored
    ? { enabled: Boolean(stored.enabled), digest: stored.digest || null, updatedAt: stored.updatedAt || '' }
    : { enabled: false, digest: null, updatedAt: '' };
}

function handleHoldingsRuleGet(db, account) {
  const stored = readHoldingsRule(db, account.userId);
  const responseBody = holdingsRuleResponse(stored);
  // 服务端默认开启：从未配置过的用户实际上会收到每日汇总，让 UI 显示真实生效状态。
  if (!stored) {
    responseBody.enabled = true;
    responseBody.defaultEnabled = true;
  }
  return ok(responseBody);
}

function handleHoldingsRulePost(db, account, body) {
  const now = nowIso();
  const value = {
    enabled: Boolean(body?.enabled),
    digest: normalizeHoldingsDigest(body?.digest),
    updatedAt: now,
    clientLabel: `账号通知 · ${account.username}`,
    accountUsername: account.username
  };
  const row = withTransaction(db, () => {
    db.prepare(`INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(user_id, config_key) DO UPDATE SET payload = excluded.payload, updated_at = excluded.updated_at`)
      .run(account.userId, HOLDINGS_RULE_CONFIG_KEY, JSON.stringify(value), now);
    const saved = db.prepare('SELECT * FROM notify_configs WHERE user_id = ? AND config_key = ?')
      .get(account.userId, HOLDINGS_RULE_CONFIG_KEY);
    enqueueEvent(db, 'notify', 'upsert-config', { ...saved, payload: JSON.parse(saved.payload) });
    return saved;
  });
  return ok(holdingsRuleResponse(JSON.parse(row.payload)));
}

// --- Phase 4 account channel settings and data sync ---

export function readUserRecord(db, account, type, id = account.clientId) {
  return parse(db.prepare(`SELECT payload FROM notify_user_records
    WHERE owner_user_id = ? AND record_type = ? AND record_id = ?`)
    .get(account.userId, type, id)?.payload);
}

export function writeUserRecord(db, account, type, id, value, now) {
  db.prepare(`INSERT INTO notify_user_records
    (owner_user_id, record_type, record_id, payload, revision, created_at, updated_at)
    VALUES (?, ?, ?, ?, 1, ?, ?)
    ON CONFLICT(owner_user_id, record_type, record_id) DO UPDATE SET
    payload = excluded.payload, revision = notify_user_records.revision + 1, updated_at = excluded.updated_at`)
    .run(account.userId, type, id, JSON.stringify(value), now, now);
}

function handleSettings(db, account, body) {
  const client = readUserRecord(db, account, 'client');
  // Backfill an existing aggregate resource before selecting the channel storage.
  readResourceRow(db, account.userId, CLIENT_CONFIG_RESOURCE);
  const resource = readAccountResourceNotifySettings(db, account.userId);
  const barkRecord = readUserRecord(db, account, 'client-channel', `${account.clientId}::bark`);
  const serverRecord = readUserRecord(db, account, 'client-channel', `${account.clientId}::serverchan3`);
  const current = mergeAccountResourceNotifySettings({
    barkDeviceKey: barkRecord.barkDeviceKey || '',
    serverChan3: serverRecord.serverChan3 || {}
  }, resource);
  const barkDeviceKey = String(body.barkDeviceKey ?? current.barkDeviceKey ?? '').trim();
  const input = body.serverChan3 ?? current.serverChan3 ?? {};
  const serverChan3 = { uid: String(input?.uid || '').trim(), sendKey: String(input?.sendKey || '').trim() };
  if (serverChan3.uid && !serverChan3.sendKey && current.serverChan3?.sendKey) {
    serverChan3.sendKey = current.serverChan3.sendKey;
  }
  const now = nowIso();
  // Update only the caller's own account client channels; multi-device ownership
  // reconciliation (reconcileStaleChannelOwners/prepareUniqueChannelSettings) stays on CF.
  withTransaction(db, () => {
    for (const [channel, value] of [
      ['bark', { barkDeviceKey, enabled: barkRecord.enabled !== false }],
      ['serverchan3', { serverChan3, enabled: serverRecord.enabled !== false }]
    ]) {
      if (resource?.hasResource) {
        const data = channel === 'serverchan3'
          ? { serverChan3Uid: serverChan3.uid, serverChan3SendKey: serverChan3.sendKey, enabled: value.enabled } : value;
        writeResourceRecord(db, account.userId, getResourceDescriptor(CLIENT_CONFIG_RESOURCE), `channel:${channel}`, data,
          { kind: 'channel', position: channel === 'bark' ? 1 : 2 });
      }
      writeUserRecord(db, account, 'client-channel', `${account.clientId}::${channel}`, value, now);
    }
  });
  return ok({ ok: true, setup: {
    barkDeviceKey,
    serverChan3: { uid: serverChan3.uid, sendKeyMasked: maskServerChan3SendKey(serverChan3.sendKey),
      configured: Boolean(serverChan3.uid && serverChan3.sendKey) },
    clientId: account.clientId, accountClientId: account.clientId, accountUsername: account.username,
    clientLabel: text(resource?.meta?.clientLabel || client.clientLabel, 120) || `账号通知 · ${account.username}`
  } });
}

// 2026-11-30 交易计划 / 定投下线：这三类规则不再同步；已有的删掉并发 delete-rule，CF 副本也随之停发。
// 计划本身（plans/store、dca/store）仍留在账号资源里。不传 account 时清全部用户。
export const RETIRED_RULE_TYPES = ['plans', 'dca', 'dca-list'];
export function purgeRetiredPlanRules(db, account = null, now = nowIso()) {
  const where = `rule_type IN (${RETIRED_RULE_TYPES.map(() => '?').join(', ')})`;
  const rows = account
    ? db.prepare(`SELECT user_id, client_id, rule_id FROM notify_rules WHERE user_id = ? AND ${where}`).all(account.userId, ...RETIRED_RULE_TYPES)
    : db.prepare(`SELECT user_id, client_id, rule_id FROM notify_rules WHERE ${where}`).all(...RETIRED_RULE_TYPES);
  for (const row of rows) {
    db.prepare('DELETE FROM notify_rules WHERE user_id = ? AND client_id = ? AND rule_id = ?').run(row.user_id, row.client_id, row.rule_id);
    enqueueEvent(db, 'notify', 'delete-rule', { user_id: row.user_id, client_id: row.client_id, rule_id: row.rule_id, updated_at: now });
  }
  return rows.map((row) => row.rule_id);
}

const RULE_FEATURES = [
  ['market-alerts', (payload) => payload.marketAlerts],
  ['holding-alerts', (payload) => payload.holdingAlerts]
];

// /sync → notify_rules → outbox → CF notify_user_feature_items。CF 按这份副本发提醒，/sync 以前不入队，
// 导致 10-12 迁移后的新增/修改/删除都到不了 CF。按 CF splitFeatureItems 同样的拆法对齐：
// 有变化才 upsert；payload 里没有的删掉。已下线的计划 / 定投规则一律删（purgeRetiredPlanRules）。
export function syncNotifyRules(db, account, payload = {}, now = nowIso()) {
  const client = account.clientId;
  const existing = db.prepare('SELECT rule_id, rule_type, payload, enabled FROM notify_rules WHERE user_id = ? AND client_id = ?')
    .all(account.userId, client);
  const byId = new Map(existing.map((row) => [row.rule_id, row]));
  const keep = new Set();
  const stats = { upserted: 0, deleted: 0 };
  for (const [type, pick] of RULE_FEATURES) {
    const values = pick(payload || {});
    for (const [index, raw] of (Array.isArray(values) ? values : []).entries()) {
      if (!raw || typeof raw !== 'object') continue;
      const { __active, ...value } = raw;
      const id = __active ? 'active' : String(value.id || value.ruleId || value.code || value.symbol || `${type}-${index + 1}`).trim().slice(0, 240);
      if (keep.has(id)) continue;
      keep.add(id);
      const json = JSON.stringify(value);
      const enabled = value.enabled === false ? 0 : 1;
      const prev = byId.get(id);
      if (prev && prev.rule_type === type && prev.payload === json && Number(prev.enabled) === enabled) continue;
      db.prepare(`INSERT INTO notify_rules(user_id, client_id, rule_id, rule_type, payload, enabled, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id, client_id, rule_id) DO UPDATE SET
        rule_type = excluded.rule_type, payload = excluded.payload, enabled = excluded.enabled, updated_at = excluded.updated_at`)
        .run(account.userId, client, id, type, json, enabled, now);
      enqueueEvent(db, 'notify', 'upsert-rule', { user_id: account.userId, client_id: client, rule_id: id, rule_type: type,
        payload: value, enabled, updated_at: now });
      stats.upserted += 1;
    }
  }
  for (const row of existing) {
    if (keep.has(row.rule_id)) continue;
    db.prepare('DELETE FROM notify_rules WHERE user_id = ? AND client_id = ? AND rule_id = ?').run(account.userId, client, row.rule_id);
    enqueueEvent(db, 'notify', 'delete-rule', { user_id: account.userId, client_id: client, rule_id: row.rule_id, updated_at: now });
    stats.deleted += 1;
  }
  stats.deleted += purgeRetiredPlanRules(db, account, now).length;
  return stats;
}

function handleSync(db, account, body) {
  const payload = normalizeNotifyPayload(body);
  const compiled = compileNotifyRules(payload);
  const existing = readUserRecord(db, account, 'client');
  const allowed = new Set(compiled.allRules.map((rule) => rule.ruleId));
  for (const suffix of ['market-alerts:exchange', 'market-alerts:otc', 'holding-alerts']) {
    allowed.add(`${account.clientId}:${suffix}`);
  }
  const state = {
    ...existing.state,
    ruleStates: Object.fromEntries(Object.entries(existing.state?.ruleStates || {}).filter(([id]) => allowed.has(id))),
    recentEvents: Array.isArray(existing.state?.recentEvents) ? existing.state.recentEvents : []
  };
  const meta = { ...existing.meta, ...readUserRecord(db, account, 'client-meta'),
    counts: compiled.summary, lastSyncedAt: payload.syncedAt };
  const now = nowIso();
  withTransaction(db, () => {
    writeUserRecord(db, account, 'client', account.clientId, {
      ...existing, clientId: account.clientId, accountClientId: account.clientId,
      ownerUserId: account.userId, accountUsername: account.username,
      clientLabel: existing.clientLabel || `账号通知 · ${account.username}`, payload, state, meta
    }, now);
    // Status summary reads the split client-meta record, so keep it in sync.
    writeUserRecord(db, account, 'client-meta', account.clientId, meta, now);
    const groups = { exchange: [], otc: [] };
    for (const alert of payload.marketAlerts) {
      groups[['otc', 'qdii'].includes(alert.fundKind) ? 'otc' : 'exchange'].push(alert);
    }
    // The table's (user_id, config_key) key requires venue-scoped account IDs
    // to retain separate JSON arrays with the same market-alerts config key.
    for (const venue of ['exchange', 'otc']) {
      db.prepare(`INSERT INTO notify_configs(user_id, config_key, payload, updated_at)
        VALUES (?, 'market-alerts', ?, ?) ON CONFLICT(user_id, config_key) DO UPDATE SET
        payload = excluded.payload, updated_at = excluded.updated_at`)
        .run(`${account.clientId}:${venue}`, JSON.stringify(groups[venue]), now);
    }
    syncNotifyRules(db, account, payload, now);
  });
  // Skip evaluateVixSignal and the other push tails; the full push engine stays on CF.
  return ok({ ok: true, clientId: account.clientId, accountClientId: account.clientId,
    counts: compiled.summary, lastSyncedAt: payload.syncedAt });
}

function phase4PublicRoute(path, method) {
  const response = (status, body) => ({ status, body, headers: baseHeaders });
  const restricted = (allowed, status, body) => allowed.includes(method)
    ? response(status, body) : response(405, { message: 'Method not allowed' });
  if (path === '/api/wechat/login' || path === '/api/wechat/notification-prefs') {
    return response(410, { error: '微信接口已下线' });
  }
  if (path.startsWith('/api/notify/quant/')) return response(410, { error: '量化研究功能已移除。' });
  if (path.startsWith('/api/notify/admin/')) return response(404, { error: '未找到通知接口。' });
  if (path.startsWith('/api/notify/quick/') || (path.startsWith('/api/notify/bark/') && !/^\/api\/notify\/bark\/(status|enable|disable)$/.test(path))) {
    return restricted(['GET', 'POST'], 404, { error: '未找到通知接口。' });
  }
  if (path === '/api/notify/gotify-account') return restricted(['POST'], 410, { error: 'Gotify 通知能力已移除。' });
  if (path.startsWith('/api/notify/gcm/')) return restricted(['POST'], 410, { error: '旧版 Android GCM/FCM 推送已下线。' });
  if (path === '/api/notify/health') return restricted(['GET'], 200, { ok: true });
  if (path === '/api/notify/evening-digest') {
    if (method !== 'GET') return response(405, { message: 'Method not allowed' });
    const digest = readEveningDigestFile();
    if (!digest) return response(404, { error: 'NOT_READY', message: '盘后日报尚未生成。' });
    return response(200, digest);
  }
  // Full NAV fetching in workers/notify/src/getNav.js is too complex to port here.
  if (path === '/api/notify/switch/test-nav') return restricted(['GET'], 501, { error: 'NOT_IMPLEMENTED', message: '诊断接口暂未迁移' });
  if (path === '/api/notify/run') return restricted(['POST'], 501, { error: 'NOT_IMPLEMENTED', message: '手动检测请走 CF worker' });
  return null;
}

// --- router ---

export async function handleNotifyRoute(db, method, url, body, headers) {
  const path = url.pathname;
  const publicResult = phase4PublicRoute(path, method);
  if (publicResult) return publicResult;
  // CN 没有 WsHub：PC 浏览器通知改为前台轮询 /api/notify/events，告诉客户端直接用轮询，不再重试 WS。
  if (path === '/api/notify/ws/register' || path === '/api/notify/ws/unregister') {
    if (method !== 'POST') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
    try {
      resolveAccount(url, body, headers);
      return ok(path.endsWith('/register') ? { ok: true, mode: 'poll', pollIntervalMs: 30000 } : { ok: true });
    } catch (error) { return fail(error); }
  }
  if (path === '/api/notify/settings' || path === '/api/notify/sync') {
    if (method !== 'POST') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
    try {
      const account = resolveAccount(url, body, headers);
      return path === '/api/notify/settings' ? handleSettings(db, account, body) : handleSync(db, account, body);
    } catch (error) { return fail(error); }
  }
  if (path === '/api/notify/test') {
    if (method !== 'POST') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
    try {
      const account = resolveAccount(url, body, headers);
      const notification = notificationFromTestPayload(body || {});
      const target = normalizeTestTarget(body?.targetChannel || body?.channel || body?.platform);
      const summary = await deliverTestNotification(db, account, notification, target ? [target] : null);
      return { status: 200, body: { ok: true, summary }, headers: baseHeaders };
    } catch (error) { return fail(error); }
  }
  const channelMatch = path.match(/^\/api\/notify\/(?:channels\/)?(bark|serverchan3)\/(status|enable|disable)$/);
  if (channelMatch) {
    const [, channel, action] = channelMatch;
    if (method !== (action === 'status' ? 'GET' : 'POST')) return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
    try {
      const account = resolveAccount(url, body, headers);
      if (action !== 'status') return ok(handleChannelToggle(db, account, channel, action === 'enable'));
      return ok({ ok: true, binding: { scope: 'account', accountClientId: account.clientId },
        [channel === 'bark' ? 'bark' : 'serverChan3']: channel === 'bark'
          ? publicBark(readBark(db, account)) : publicServerChan3(readServerChan3(db, account)) });
    } catch (error) { return fail(error); }
  }
  // --- email verification + channel management (ported from accountEmailRoutes.js) ---
  if (path.startsWith('/api/notify/email/')) {
    try {
      const account = resolveAccount(url, body, headers);
      if (path === '/api/notify/email/status') {
        if (method !== 'GET') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
        return ok(handleEmailStatus(db, account));
      }
      if (method !== 'POST') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
      if (path === '/api/notify/email/send-code') {
        const result = await handleEmailSendCode(db, account, body, headers);
        return ok(result);
      }
      if (path === '/api/notify/email/verify') {
        const result = await handleEmailVerify(db, account, body);
        return ok(result);
      }
      if (path === '/api/notify/email/save') {
        const result = await handleEmailSave(db, account, body);
        return ok(result);
      }
      if (path === '/api/notify/email/use-account') {
        const result = await handleEmailUseAccount(db, account, body);
        return ok(result);
      }
      if (path === '/api/notify/email/enable') {
        const result = await handleEmailToggle(db, account, true);
        return ok(result);
      }
      if (path === '/api/notify/email/disable') {
        const result = await handleEmailToggle(db, account, false);
        return ok(result);
      }
      return { status: 404, body: { error: '未找到通知接口。' }, headers: baseHeaders };
    } catch (error) { return fail(error); }
  }
  if (path !== '/api/notify/status' && path !== '/api/notify/events' && path !== '/api/notify/holdings-rule' && path !== '/api/notify/evening-digest-rule') return null;
  if (path === '/api/notify/holdings-rule' || path === '/api/notify/evening-digest-rule') {
    if (method !== 'GET' && method !== 'POST') return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
  } else if (method !== 'GET') {
    return { status: 405, body: { message: 'Method not allowed' }, headers: baseHeaders };
  }
  try {
    const account = resolveAccount(url, body, headers);
    if (path === '/api/notify/status') {
      return url.searchParams.get('view') === 'details'
        ? handleStatusDetails(db, account)
        : handleStatusSummary(db, account);
    }
    if (path === '/api/notify/events') return handleEvents(db, account);
    if (path === '/api/notify/evening-digest-rule') {
      return method === 'POST'
        ? handleDigestRulePost(db, account, body)
        : handleDigestRuleGet(db, account);
    }
    return method === 'POST'
      ? handleHoldingsRulePost(db, account, body)
      : handleHoldingsRuleGet(db, account);
  } catch (error) {
    return fail(error);
  }
}
