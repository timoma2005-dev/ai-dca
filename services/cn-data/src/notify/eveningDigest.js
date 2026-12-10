// 盘后日报（交易日 14:30 发，收盘前还来得及操作）：实时溢价排名、今日限购变化、昨日份额异动，
// 通过已配置的通知渠道推送给用户，并写入 DIGEST_PATH 供公开 API /api/notify/evening-digest 读取。
// 当日行由 etf-history 12:30 构建（当日 PCF 限购 + 上一交易日份额）；溢价取 market-collector 实时 IOPV 口径，拿不到才回落净值口径。
// 默认开启：只有用户在通知页显式关闭（evening-digest-rule.enabled === false）才跳过。
import { readFileSync, writeFileSync, readdirSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { deliverCycleNotification, saveNotifyEvent } from './cycleDelivery.js';
import { buildNotificationDetailAction } from './detectionSupport.js';
import { withTransaction } from '../db.js';

const HISTORY_DIR = process.env.ETF_HISTORY_DIR || '/var/lib/ai-dca-etf-history';
const DIGEST_PATH = process.env.EVENING_DIGEST_PATH || '/var/lib/ai-dca-cn-data/evening-digest.json';
const RULE_KEY = 'evening-digest-rule';
const COLLECTOR_URL = process.env.MARKET_COLLECTOR_URL || 'http://127.0.0.1:18080';

// 实时溢价（market-collector /fund-metrics，IOPV 口径）。只收当日、质量 ok、未停牌的。
export async function fetchLivePremiums(codes, todayShanghai, { fetchImpl = fetch } = {}) {
  const list = (codes || []).filter((c) => /^\d{6}$/.test(String(c))).slice(0, 30);
  if (!list.length) return {};
  try {
    const res = await fetchImpl(`${COLLECTOR_URL}/fund-metrics?codes=${list.join(',')}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) return {};
    const payload = await res.json();
    const out = {};
    for (const item of payload?.items || []) {
      const prem = Number(item?.premiumPercent);
      if (item?.premiumPercent == null || !Number.isFinite(prem) || item?.quality?.status !== 'ok' || item?.suspended) continue;
      if (todayShanghai && !String(item.asOf || '').startsWith(todayShanghai)) continue;
      out[String(item.code)] = { prem, asOf: String(item.asOf || ''), name: String(item.name || '').slice(0, 40) };
    }
    return out;
  } catch { return {}; }
}

function readConfig(db, account, key) {
  const row = db.prepare('SELECT payload FROM notify_configs WHERE user_id=? AND config_key=?').get(account.userId, key);
  try { return row ? JSON.parse(row.payload) : null; } catch { return null; }
}

function fmtShares(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n === 0) return '0';
  const abs = Math.abs(n);
  const sign = n > 0 ? '+' : '-';
  if (abs >= 1e8) return `${sign}${(abs / 1e8).toFixed(2)}亿份`;
  if (abs >= 1e4) return `${sign}${(abs / 1e4).toFixed(0)}万份`;
  return `${sign}${abs}份`;
}

function fmtLimit(value) {
  const n = Number(value);
  if (!Number.isFinite(n) || n <= 0) return '不限';
  if (n >= 1e8) return `${(n / 1e8).toFixed(1)}亿`;
  if (n >= 1e4) return `${(n / 1e4).toFixed(0)}万`;
  return String(n);
}

function fmtPct(value, digits = 1) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '--';
  return `${n.toFixed(digits)}%`;
}

function dateLabel(dateKey = '') {
  const m = String(dateKey).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return m ? `${Number(m[2])}-${Number(m[3])}` : String(dateKey || '');
}

export function loadFundHistories(historyDir = HISTORY_DIR) {
  const funds = [];
  try {
    for (const file of readdirSync(historyDir)) {
      if (!/^\d{6}\.json$/.test(file)) continue;
      try {
        const data = JSON.parse(readFileSync(path.join(historyDir, file), 'utf8'));
        if (data && Array.isArray(data.rows) && data.rows.length) {
          funds.push({ code: data.code || file.slice(0, 6), name: data.name || data.code || file.slice(0, 6), rows: data.rows });
        }
      } catch { /* 单只损坏不影响整体。 */ }
    }
  } catch { return []; }
  return funds;
}

// 从基金历史构建盘后日报。数据口径：
//   限购用最新一行（当日 PCF）；份额：最新一行是今天（盘中，份额未公布）就用上一行，否则用最新一行；
//   溢价优先用 live（实时 IOPV），没有再用最近一行 prem 非空（QDII 净值 T+1，通常前一日）。
export function buildEveningDigest({ historyDir = HISTORY_DIR, todayShanghai = '', live = null } = {}) {
  const funds = loadFundHistories(historyDir);
  if (!funds.length) return null;
  const entries = [];
  for (const fund of funds) {
    const rows = fund.rows;
    const latest = rows[rows.length - 1];
    const prev = rows.length > 1 ? rows[rows.length - 2] : null;
    if (!latest?.d) continue;
    const premRow = [...rows].reverse().find((row) => row?.prem != null && Number.isFinite(Number(row.prem))) || null;
    const shareRow = todayShanghai && latest.d === todayShanghai ? prev : latest;
    entries.push({ code: fund.code, name: live?.[fund.code]?.name || fund.name, latest, prev, premRow, shareRow, live: live?.[fund.code] || null });
  }
  if (!entries.length) return null;
  const date = entries.map((e) => e.latest.d).sort().pop();

  // 溢价排名：有实时就按实时（最高 3、最低 3），否则按最近可计算的净值口径取最高 3。
  const liveEntries = entries.filter((e) => e.live);
  const premiumLive = liveEntries.length >= 2;
  const premPool = premiumLive
    ? liveEntries.map((e) => ({ code: e.code, name: e.name, prem: e.live.prem, premDate: e.live.asOf.slice(0, 10) }))
    : entries.filter((e) => e.premRow && Number(e.premRow.prem) > 0)
      .map((e) => ({ code: e.code, name: e.name, prem: Number(e.premRow.prem), premDate: e.premRow.d }));
  const premium = [...premPool].sort((a, b) => b.prem - a.prem).slice(0, 3);
  const premiumLow = premiumLive ? [...premPool].sort((a, b) => a.prem - b.prem).slice(0, 3) : [];
  const premiumAt = premiumLive ? liveEntries.map((e) => e.live.asOf).sort().pop() : '';

  // 份额异动：按变动幅度（相对前一日总份额）排序，取前 3。
  const shareMoves = entries
    .filter((e) => e.shareRow && Number(e.shareRow.dsh))
    .map((e) => {
      const dsh = Number(e.shareRow.dsh);
      const base = Number(e.shareRow.sh) - dsh;
      const pct = base > 0 ? (dsh / base) * 100 : 0;
      return { code: e.code, name: e.name, dsh, pct, shares: Number(e.shareRow.sh) || 0, d: e.shareRow.d };
    })
    .sort((a, b) => Math.abs(b.pct) - Math.abs(a.pct))
    .slice(0, 3);

  // 限购变化：allow 开关切换或 effShares 变化。
  const limitChanges = [];
  for (const e of entries) {
    if (!e.prev) continue;
    const curAllow = e.latest.allow !== false;
    const prevAllow = e.prev.allow !== false;
    const curLimit = Number(e.latest.effShares) || 0;
    const prevLimit = Number(e.prev.effShares) || 0;
    if (curAllow !== prevAllow) {
      limitChanges.push({ code: e.code, name: e.name, kind: curAllow ? 'resumed' : 'suspended', from: prevLimit, to: curLimit });
    } else if (curLimit !== prevLimit) {
      limitChanges.push({ code: e.code, name: e.name, kind: curLimit < prevLimit ? 'tightened' : 'loosened', from: prevLimit, to: curLimit });
    }
  }

  const suspended = entries.filter((e) => e.latest.allow === false).map((e) => ({ code: e.code, name: e.name }));
  const digest = {
    version: 1,
    date,
    generatedAt: new Date().toISOString(),
    fundCount: entries.length,
    premium,
    premiumDate: premium[0]?.premDate || '',
    premiumLive,
    premiumAt,
    premiumLow,
    shareMoves,
    shareDate: shareMoves.map((m) => m.d).sort().pop() || '',
    limitChanges,
    suspendedCount: suspended.length,
    suspended: suspended.slice(0, 6)
  };
  return digest;
}

export function writeEveningDigestFile(digest, digestPath = DIGEST_PATH) {
  mkdirSync(path.dirname(digestPath), { recursive: true });
  writeFileSync(digestPath, JSON.stringify(digest));
  return digestPath;
}

export function readEveningDigestFile(digestPath = DIGEST_PATH) {
  try { return JSON.parse(readFileSync(digestPath, 'utf8')); } catch { return null; }
}

function describeLimitChange(item) {
  if (item.kind === 'suspended') return `${item.name} 暂停申购`;
  if (item.kind === 'resumed') return `${item.name} 恢复申购（上限 ${fmtLimit(item.to)}）`;
  if (item.kind === 'tightened') return `${item.name} 限购收紧 ${fmtLimit(item.from)}→${fmtLimit(item.to)}`;
  return `${item.name} 限购放宽 ${fmtLimit(item.from)}→${fmtLimit(item.to)}`;
}

export function buildDigestNotification(digest) {
  const label = dateLabel(digest.date);
  const lines = [];
  const mdLines = [];
  const topPrem = digest.premium[0];
  const at = digest.premiumLive ? String(digest.premiumAt || '').slice(11, 16) : '';
  const title = topPrem
    ? `[盘后日报] ${label}${at ? ` ${at}` : ''} 溢价最高 ${fmtPct(topPrem.prem)}`
    : `[盘后日报] ${label} 数据更新`;
  const premList = (list) => list.map((p) => `${p.name} ${fmtPct(p.prem)}`).join('、');
  if (digest.premiumLive) {
    lines.push(`实时溢价最高：${premList(digest.premium)}；最低：${premList(digest.premiumLow || [])}（${at}）`);
    mdLines.push(`**实时溢价（${at}）**`, ...digest.premium.map((p) => `- 最高 ${p.name} **${fmtPct(p.prem)}**`), ...(digest.premiumLow || []).map((p) => `- 最低 ${p.name} **${fmtPct(p.prem)}**`));
  } else if (digest.premium.length) {
    lines.push(`溢价 Top：${premList(digest.premium)}${digest.premiumDate && digest.premiumDate !== digest.date ? `（${dateLabel(digest.premiumDate)}净值口径）` : ''}`);
    mdLines.push('**溢价 Top**', ...digest.premium.map((p) => `- ${p.name} **${fmtPct(p.prem)}**`));
  }
  if (digest.shareMoves.length) {
    const shareLabel = digest.shareDate && digest.shareDate !== digest.date ? `${dateLabel(digest.shareDate)} 份额异动` : '份额异动';
    lines.push(`${shareLabel}：${digest.shareMoves.map((s) => `${s.name} ${fmtShares(s.dsh)}`).join('、')}`);
    mdLines.push('', `**${shareLabel}**`, ...digest.shareMoves.map((s) => `- ${s.name} ${fmtShares(s.dsh)}（${s.pct >= 0 ? '+' : ''}${s.pct.toFixed(1)}%）`));
  }
  if (digest.limitChanges.length) {
    lines.push(`限购变化：${digest.limitChanges.map(describeLimitChange).join('；')}`);
    mdLines.push('', '**限购变化**', ...digest.limitChanges.map((c) => `- ${describeLimitChange(c)}`));
  }
  if (digest.suspendedCount) {
    lines.push(`当前 ${digest.suspendedCount} 只暂停申购`);
    mdLines.push('', `当前 **${digest.suspendedCount}** 只暂停申购`);
  }
  lines.push('点击查看明细，可在通知页关闭盘后日报。');
  mdLines.push('', '点击查看明细。可在通知页关闭盘后日报。');
  const action = buildNotificationDetailAction('shares', '', { trigger: 'evening-digest', date: digest.date });
  return {
    title,
    summary: lines[0] || title,
    body: lines.join(' '),
    body_md: mdLines.join('\n'),
    ...action
  };
}

// 对单个账号投递盘后日报。默认开启，显式关闭才跳过；按日期去重。
export async function runEveningDigestForAccount(db, account, digest, { reason = 'evening-digest' } = {}) {
  const rule = readConfig(db, account, RULE_KEY);
  if (rule && rule.enabled === false) return { skipped: 'rule-disabled' };
  const dedupKey = `digest-dedup:${digest.date}`;
  const dedup = readConfig(db, account, dedupKey);
  if (dedup && dedup.status === 'sent') return { skipped: 'dedup' };
  const content = buildDigestNotification(digest);
  const eventId = `evening-digest-${digest.date}`;
  const notification = {
    ...content,
    eventId,
    eventType: 'evening-digest',
    ruleId: 'evening-digest',
    symbol: '盘后日报',
    strategyName: '盘后日报',
    triggerCondition: digest.date,
    purchaseAmount: ''
  };
  const delivery = await deliverCycleNotification(db, account, notification);
  console.log('[evening-digest] user=' + account.userId + ' delivery=' + delivery.results.map((r) => r.channel + ':' + r.status).join(','));
  const now = new Date().toISOString();
  withTransaction(db, () => {
    db.prepare('INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?) ON CONFLICT(user_id, config_key) DO UPDATE SET payload=excluded.payload, updated_at=excluded.updated_at')
      .run(account.userId, dedupKey, JSON.stringify({ status: 'sent', sentAt: now, date: digest.date }), now);
    saveNotifyEvent(db, account, { ...notification, id: eventId, status: delivery.status, channels: delivery.results, createdAt: now, reason });
  });
  return { delivered: true, eventId, results: delivery.results };
}
