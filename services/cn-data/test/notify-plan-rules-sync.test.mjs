import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { purgeRetiredPlanRules, syncNotifyRules } from '../src/notify/routes.js';
import { compileNotifyRules } from '../src/notify/rules.js';

function setup() {
  const db = new DatabaseSync(':memory:');
  db.exec(`CREATE TABLE notify_rules(user_id TEXT, client_id TEXT, rule_id TEXT, rule_type TEXT, payload TEXT, enabled INTEGER, updated_at TEXT, PRIMARY KEY(user_id,client_id,rule_id));
  CREATE TABLE sync_outbox(event_id TEXT, target TEXT, event_type TEXT, payload TEXT, next_attempt_at TEXT, created_at TEXT, status TEXT DEFAULT 'pending', claimed_at TEXT);
  CREATE TABLE account_resources(user_id TEXT, resource TEXT, deleted INTEGER);
  CREATE TABLE account_resource_records(user_id TEXT, resource TEXT, record_id TEXT, record_kind TEXT, deleted INTEGER)`);
  return db;
}

const outboxDeletes = (db) => db.prepare('SELECT event_type, payload FROM sync_outbox').all()
  .map((r) => `${r.event_type}:${JSON.parse(r.payload).user_id}:${JSON.parse(r.payload).rule_id}`).sort();

test('purgeRetiredPlanRules drops plan / dca rules for one user, keeps other rule types and users', () => {
  const db = setup();
  for (const [user, id, type] of [['u1', 'p', 'plans'], ['u1', 'active', 'dca'], ['u1', 'd1', 'dca-list'], ['u1', 'm1', 'market-alerts'], ['u2', 'p2', 'plans']]) {
    db.prepare("INSERT INTO notify_rules VALUES(?,?,?,?,'{}',1,'x')").run(user, `account:${user}`, id, type);
  }
  assert.deepEqual(purgeRetiredPlanRules(db, { userId: 'u1' }).sort(), ['active', 'd1', 'p']);
  assert.deepEqual(db.prepare('SELECT rule_id FROM notify_rules ORDER BY rule_id').all().map((r) => r.rule_id), ['m1', 'p2']);
  assert.deepEqual(outboxDeletes(db), ['delete-rule:u1:active', 'delete-rule:u1:d1', 'delete-rule:u1:p']);
});

test('purgeRetiredPlanRules without account clears every user', () => {
  const db = setup();
  db.prepare("INSERT INTO notify_rules VALUES('u1','account:u1','p','plans','{}',1,'x')").run();
  db.prepare("INSERT INTO notify_rules VALUES('u2','account:u2','d','dca-list','{}',1,'x')").run();
  assert.deepEqual(purgeRetiredPlanRules(db).sort(), ['d', 'p']);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM notify_rules').get().n, 0);
});

test('syncNotifyRules ignores plan / dca payload and removes existing ones', () => {
  const db = setup();
  db.prepare("INSERT INTO account_resources VALUES('u1','plans/store',0)").run();
  db.prepare("INSERT INTO account_resource_records VALUES('u1','plans/store','pLive','item',0)").run();
  db.prepare("INSERT INTO notify_rules VALUES('u1','account:u1','pLive','plans','{}',1,'x')").run();
  db.prepare("INSERT INTO notify_rules VALUES('u1','account:u1','oldAlert','market-alerts','{}',1,'x')").run();
  const acc = { userId: 'u1', clientId: 'account:u1' };
  const payload = { plans: [{ id: 'p1' }], dca: { id: 'd1' }, dcaList: [{ id: 'd1' }], marketAlerts: [{ id: 'm1', enabled: false }], holdingAlerts: [] };
  const stats = syncNotifyRules(db, acc, payload);
  assert.deepEqual(stats, { upserted: 1, deleted: 2 });
  assert.deepEqual(db.prepare('SELECT rule_id, rule_type, enabled FROM notify_rules ORDER BY rule_id').all().map((r) => `${r.rule_id}:${r.rule_type}:${r.enabled}`),
    ['m1:market-alerts:0']);
  assert.deepEqual(syncNotifyRules(db, acc, payload), { upserted: 0, deleted: 0 });
});

test('compileNotifyRules no longer produces plan or dca rules', () => {
  const compiled = compileNotifyRules({
    plans: [{ id: 'p1', symbol: 'QQQ', name: 'QQQ', basePrice: 100, triggerDrops: [5], layerWeights: [1] }],
    dca: { id: 'd1', symbol: 'SPY', frequency: '每月', executionDay: 8 },
    dcaList: [{ id: 'd1', symbol: 'SPY', frequency: '每月', executionDay: 8 }]
  });
  assert.deepEqual(compiled.planRules, []);
  assert.deepEqual(compiled.dcaRules, []);
  assert.ok(!compiled.allRules.some((r) => r.type === 'plan-monitor' || r.type === 'dca-schedule'));
});
