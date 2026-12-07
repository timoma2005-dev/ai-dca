import { normalizeHoldingsDigest, computeWeightedReturn, buildHoldingsNotificationContent, buildHoldingsNotificationContentAll, buildNotificationDetailAction } from './detectionSupport.js';
import { fetchHoldingSnapshots } from './marketClient.js';
import { deliverCycleNotification, saveNotifyEvent } from './cycleDelivery.js';
import { withTransaction } from '../db.js';
import { readTransactionRows } from '../account/transactions.js';

function readConfig(db, account, key) {
  const row = db.prepare('SELECT payload FROM notify_configs WHERE user_id=? AND config_key=?').get(account.userId, key);
  try { return row ? JSON.parse(row.payload) : null; } catch { return null; }
}

// Server-side digest fallback: build {exchange, otc} buckets from the user's
// own transaction ledger when the client-provided digest is empty (e.g. the
// user enabled the push from a device whose local ledger had no positions).
// Returns a normalized digest or null when no position can be determined.
async function buildServerDigest(db, account, todayShanghai, sharedSnapshots = null) {
  let rows = [];
  try {
    rows = readTransactionRows(db, account.userId, { includeDeleted: false, limit: 1000 });
  } catch {
    return null;
  }
  const byCode = new Map();
  for (const row of rows || []) {
    const tx = row && row.data;
    if (!tx || typeof tx !== 'object') continue;
    const code = String(tx.code || '').trim();
    if (!code) continue;
    const shares = Number(tx.shares);
    if (!Number.isFinite(shares) || shares <= 0) continue;
    const type = String(tx.type || 'BUY').toUpperCase();
    const signed = type === 'SELL' ? -shares : shares;
    const kind = String(tx.kind || '').toLowerCase();
    const prev = byCode.get(code) || { code, shares: 0, kind };
    prev.shares += signed;
    if (!prev.kind && kind) prev.kind = kind;
    byCode.set(code, prev);
  }
  const positioned = [...byCode.values()].filter(p => p.shares > 0);
  if (!positioned.length) return null;
  const bucketKindByCode = Object.fromEntries(positioned.map(p => [p.code, p.kind]));
  let snapshots = {};
  try {
    snapshots = await fetchHoldingSnapshots(positioned.map(p => p.code), { bucketKindByCode, todayShanghai, sharedCache: sharedSnapshots });
  } catch {
    return null;
  }
  const items = [];
  for (const p of positioned) {
    const snap = snapshots[p.code];
    if (!snap || snap.ok === false) continue;
    const bucketKind = p.kind === 'exchange' ? 'exchange' : 'otc';
    const currentValue = bucketKind === 'exchange'
      ? Number(snap.currentPrice != null ? snap.currentPrice : (snap.price != null ? snap.price : snap.close))
      : Number(snap.latestNav);
    if (!Number.isFinite(currentValue) || currentValue <= 0) continue;
    items.push({ code: p.code, kind: bucketKind, marketValue: p.shares * currentValue });
  }
  const totalMV = items.reduce((sum, i) => sum + i.marketValue, 0);
  if (!(totalMV > 0)) return null;
  const digest = { version: 1, generatedAt: new Date().toISOString(), exchange: [], otc: [] };
  for (const item of items) {
    const weight = Math.round(item.marketValue / totalMV * 1e6) / 1e6;
    if (!Number.isFinite(weight) || weight <= 0 || weight > 1) continue;
    const entry = { code: item.code, weight, kind: item.kind };
    if (item.kind === 'exchange') digest.exchange.push(entry);
    else digest.otc.push(entry);
  }
  return (digest.exchange.length + digest.otc.length) ? digest : null;
}

export async function runHoldingsSummary(db, account, kind, todayShanghai, {reason = 'holdings-scheduled', allowPartial = false, sharedSnapshots = null} = {}) {
  if (!['exchange', 'all'].includes(kind)) return {skipped:'invalid-kind'};
  const stored = readConfig(db, account, 'holdings-rule');
  // 默认开启：从未配置的用户按开启处理（服务端可自行汇总持仓）；只有显式关闭才跳过。
  if (stored && stored.enabled === false) return {skipped:'rule-disabled'};
  const dedupKey = 'holdings-dedup:' + kind + ':' + todayShanghai;
  if (readConfig(db, account, dedupKey) && readConfig(db, account, dedupKey).status === 'sent') return {skipped:'dedup'};
  let digest = normalizeHoldingsDigest(stored?.digest);
  let bucket = kind === 'exchange' ? digest.exchange : [...digest.exchange, ...digest.otc];
  let digestSource = 'client';
  if (!bucket.length) {
    const serverDigest = await buildServerDigest(db, account, todayShanghai, sharedSnapshots);
    if (serverDigest) {
      digest = serverDigest;
      bucket = kind === 'exchange' ? digest.exchange : [...digest.exchange, ...digest.otc];
      digestSource = 'server';
    }
  }
  if (!bucket.length) return {skipped:'empty-digest'};
  console.log('[holdings-summary] user=' + account.userId + ' kind=' + kind + ' digest=' + digestSource + ' codes=' + bucket.length);
  const bucketKindByCode = Object.fromEntries(bucket.map(entry => [entry.code, entry.kind]));
  const snapshots = await fetchHoldingSnapshots(bucket.map(entry => entry.code), {bucketKindByCode, todayShanghai, sharedCache: sharedSnapshots});
  let partial = false;
  let content;
  if (kind === 'exchange') {
    const computed = await computeWeightedReturn(bucket, snapshots, todayShanghai, 'exchange');
    if (!computed.ready) return {skipped:'not-ready'};
    content = buildHoldingsNotificationContent('exchange', computed.returnRate, computed.contributors, todayShanghai);
  } else {
    const exchange = await computeWeightedReturn(digest.exchange, snapshots, todayShanghai, 'exchange');
    const otc = await computeWeightedReturn(digest.otc, snapshots, todayShanghai, 'otc');
    const completeReady = (!digest.exchange.length || exchange.ready) && (!digest.otc.length || otc.ready);
    if (!completeReady && !allowPartial) return {skipped:'not-ready'};
    partial = !completeReady;
    const eligible = [...exchange.contributors, ...otc.contributors];
    const weight = eligible.reduce((sum, item) => sum + item.weight, 0);
    if (!(weight > 0)) return {skipped:'not-ready'};
    const rate = eligible.reduce((sum, item) => sum + item.weight / weight * item.ratio, 0);
    const contributors = eligible.map(item => ({...item, contribution:item.weight / weight * item.ratio})).sort((a,b) => Math.abs(b.ratio)-Math.abs(a.ratio));
    content = buildHoldingsNotificationContentAll(rate, contributors, todayShanghai);
    if (partial) {
      content.title = content.title.replace('[持仓总览]', '[持仓总览·部分]');
      content.summary += '（部分标的净值未更新）';
      content.body += ' 部分标的净值尚未更新，本次按已更新持仓计算。';
      content.body_md += '\n\n部分标的净值尚未更新，本次按已更新持仓计算。';
    }
  }
  // 部分汇总独立去重，晚间净值就绪后仍可推送完整汇总。
  const activeDedupKey = partial ? ('holdings-dedup:' + kind + '-partial:' + todayShanghai) : dedupKey;
  const activeDedup = readConfig(db, account, activeDedupKey);
  if (activeDedup && activeDedup.status === 'sent') return {skipped:'dedup'};
  const eventId = 'holdings-' + kind + (partial ? '-partial' : '') + '-' + todayShanghai;
  const action = buildNotificationDetailAction('holdings', '', {trigger:'daily-return', scope:kind, date:todayShanghai});
  const notification = {...content, ...action, eventId, eventType:'holdings-daily-return', ruleId:'holdings-daily-' + kind, symbol:kind === 'exchange' ? '场内总仓' : '持仓总览', strategyName:'持仓当日收益', triggerCondition:todayShanghai + ' ' + kind, purchaseAmount:''};
  const delivery = await deliverCycleNotification(db, account, notification);
  const confirmed = delivery.results.some(r => (r.status === 'delivered' && ['bark','serverchan3','email','ws'].includes(r.channel)) || (r.channel === 'pc' && r.status === 'queued'));
  console.log('[holdings-summary] user=' + account.userId + ' kind=' + kind + ' delivery=' + delivery.results.map(r => r.channel + ':' + r.status + (r.status === 'failed' && r.detail ? '(' + String(r.detail).slice(0, 120) + ')' : '')).join(','));
  if (!confirmed) return {skipped:'no-confirmed-delivery'};
  const now = new Date().toISOString();
  withTransaction(db, () => {
    db.prepare('INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, config_key) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at')
      .run(account.userId, activeDedupKey, JSON.stringify({status:'sent', sentAt:now, kind, date:todayShanghai}), now);
    saveNotifyEvent(db, account, {...notification, id:eventId, status:delivery.status, channels:delivery.results, createdAt:now, reason});
  });
  return {delivered:true, eventId, kind, partial, digestSource, results:delivery.results};
}
