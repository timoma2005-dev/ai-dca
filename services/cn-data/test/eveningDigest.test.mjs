import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { buildEveningDigest, buildDigestNotification, runEveningDigestForAccount, fetchLivePremiums } from '../src/notify/eveningDigest.js';

function historyDir(rows) {
  const dir = mkdtempSync(join(tmpdir(), 'etf-history-'));
  writeFileSync(join(dir, '513100.json'), JSON.stringify({ code: '513100', name: '纳指ETF', rows }));
  return dir;
}

const baseRows = [
  { d: '2026-12-03', close: 2.1, nav: 1.8, sh: 100000000, effShares: 2500000, allow: true, prem: 16.5, dsh: 0 },
  { d: '2026-12-04', close: 2.2, nav: null, sh: 101000000, effShares: 1000000, allow: false, prem: null, dsh: 1000000 }
];

test('buildEveningDigest picks latest rows and falls back to last non-null premium', () => {
  const digest = buildEveningDigest({ historyDir: historyDir(baseRows) });
  assert.equal(digest.date, '2026-12-04');
  assert.equal(digest.premium.length, 1);
  assert.equal(digest.premium[0].prem, 16.5);
  assert.equal(digest.premiumDate, '2026-12-03');
  assert.equal(digest.shareMoves.length, 1);
  assert.equal(digest.shareMoves[0].dsh, 1000000);
  assert.equal(digest.limitChanges.length, 1);
  assert.equal(digest.limitChanges[0].kind, 'suspended');
  assert.equal(digest.suspendedCount, 1);
});

test('buildEveningDigest never treats null premium as 0', () => {
  const rows = [
    { d: '2026-12-03', close: 2, nav: 2, sh: 100, effShares: 0, allow: true, prem: null, dsh: 0 },
    { d: '2026-12-04', close: 2, nav: null, sh: 100, effShares: 0, allow: true, prem: null, dsh: 0 }
  ];
  const digest = buildEveningDigest({ historyDir: historyDir(rows) });
  assert.equal(digest.premium.length, 0);
});

test('buildDigestNotification composes title and opt-out hint', () => {
  const digest = buildEveningDigest({ historyDir: historyDir(baseRows) });
  const n = buildDigestNotification(digest);
  assert.match(n.title, /盘后日报/);
  assert.match(n.title, /16\.5%/);
  assert.match(n.body, /暂停申购/);
  assert.match(n.body, /关闭盘后日报/);
  assert.match(n.url, /tab=shares/);
  assert.match(n.url, /cn\.freebacktrack\.tech/);
});

test('runEveningDigestForAccount delivers by default, respects explicit opt-out and dedups', async (t) => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  const account = { userId: 'usr_test', clientId: 'account:usr_test' };
  const digest = buildEveningDigest({ historyDir: historyDir(baseRows) });

  const first = await runEveningDigestForAccount(db, account, digest);
  assert.equal(first.delivered, true);
  const events = db.prepare("SELECT * FROM notify_user_records WHERE owner_user_id=? AND record_type='event'").all(account.userId);
  assert.equal(events.length, 1);
  assert.match(events[0].payload, /evening-digest/);

  const second = await runEveningDigestForAccount(db, account, digest);
  assert.equal(second.skipped, 'dedup');

  const now = new Date().toISOString();
  db.prepare('INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?)')
    .run(account.userId, 'evening-digest-rule', JSON.stringify({ enabled: false, updatedAt: now }), now);
  const third = await runEveningDigestForAccount(db, { userId: 'usr_other', clientId: 'account:usr_other' }, digest);
  // usr_other has no rule row -> still delivers
  assert.equal(third.delivered, true);
  db.prepare('INSERT INTO notify_configs(user_id, config_key, payload, updated_at) VALUES (?, ?, ?, ?)')
    .run('usr_other', 'evening-digest-rule', JSON.stringify({ enabled: false, updatedAt: now }), now);
  const fourth = await runEveningDigestForAccount(db, { userId: 'usr_other', clientId: 'account:usr_other' }, digest);
  assert.equal(fourth.skipped, 'rule-disabled');
});

test('14:30 digest: today row -> yesterday shares, today limits, live premium high/low', () => {
  const rows = [
    { d: '2026-12-03', close: 2.1, nav: 1.8, sh: 100000000, effShares: 2500000, allow: true, prem: 16.5, dsh: 0 },
    { d: '2026-12-04', close: 2.2, nav: 1.81, sh: 101000000, effShares: 2500000, allow: true, prem: 17, dsh: 1000000 },
    { d: '2026-12-05', close: 2.2, nav: null, sh: null, effShares: 1000000, allow: true, prem: null, dsh: null }
  ];
  const dir = historyDir(rows);
  writeFileSync(join(dir, '159696.json'), JSON.stringify({ code: '159696', name: '纳指ETF易方达', rows: rows.map((r) => ({ ...r, dsh: r.dsh && 5000000 })) }));
  const live = { '513100': { prem: 17.4, asOf: '2026-12-05T14:30:02+08:00' }, '159696': { prem: 18.2, asOf: '2026-12-05T14:30:03+08:00' } };
  const digest = buildEveningDigest({ historyDir: dir, todayShanghai: '2026-12-05', live });
  assert.equal(digest.date, '2026-12-05');
  assert.equal(digest.premiumLive, true);
  assert.deepEqual(digest.premium.map((p) => p.code), ['159696', '513100']);
  assert.deepEqual(digest.premiumLow.map((p) => p.code), ['513100', '159696']);
  assert.equal(digest.shareDate, '2026-12-04');
  assert.equal(digest.shareMoves[0].code, '159696');
  assert.equal(digest.limitChanges.length, 2);
  assert.equal(digest.limitChanges[0].kind, 'tightened');
  const n = buildDigestNotification(digest);
  assert.match(n.title, /12-5 14:30 溢价最高 18\.2%/);
  assert.match(n.body, /实时溢价最高：纳指ETF易方达 18\.2%、纳指ETF 17\.4%；最低：纳指ETF 17\.4%/);
  assert.match(n.body, /12-4 份额异动/);
  assert.match(n.body, /限购收紧 250万→100万/);
});

test('without live premium falls back to NAV premium', () => {
  const digest = buildEveningDigest({ historyDir: historyDir(baseRows), todayShanghai: '2026-12-04', live: {} });
  assert.equal(digest.premiumLive, false);
  assert.equal(digest.premium[0].prem, 16.5);
  assert.match(buildDigestNotification(digest).body, /净值口径/);
});

test('fetchLivePremiums keeps only today, ok quality, not suspended', async () => {
  const items = [
    { code: '513100', premiumPercent: 17.4, asOf: '2026-12-05T14:30:00+08:00', quality: { status: 'ok' } },
    { code: '513390', premiumPercent: 14.8, asOf: '2026-12-04T15:00:00+08:00', quality: { status: 'ok' } },
    { code: '159696', premiumPercent: 18.2, asOf: '2026-12-05T14:30:00+08:00', quality: { status: 'stale' } },
    { code: '159501', premiumPercent: 17.8, asOf: '2026-12-05T14:30:00+08:00', quality: { status: 'ok' }, suspended: true },
    { code: '159941', premiumPercent: null, asOf: '2026-12-05T14:30:00+08:00', quality: { status: 'ok' } }
  ];
  const fetchImpl = async () => ({ ok: true, json: async () => ({ items }) });
  const live = await fetchLivePremiums(['513100', '513390', '159696', '159501', '159941'], '2026-12-05', { fetchImpl });
  assert.deepEqual(Object.keys(live), ['513100']);
  assert.deepEqual(await fetchLivePremiums(['513100'], '2026-12-05', { fetchImpl: async () => { throw new Error('down'); } }), {});
});
