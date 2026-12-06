import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { buildEveningDigest, buildDigestNotification, runEveningDigestForAccount } from '../src/notify/eveningDigest.js';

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
