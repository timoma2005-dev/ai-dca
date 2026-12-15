import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, closeDb } from '../src/db.js';
import { ensureMembershipSchema, recordActivity, resetActivityCache, shanghaiDay } from '../src/membership.js';

test('shanghaiDay uses Beijing natural day', () => {
  assert.equal(shanghaiDay(new Date('2026-12-14T15:59:59Z')), '2026-12-14');
  assert.equal(shanghaiDay(new Date('2026-12-14T16:00:00Z')), '2026-12-15');
});

test('recordActivity writes one row per user per day and never grants roles', () => {
  const db = openDb(':memory:');
  try {
    ensureMembershipSchema(db);
    resetActivityCache();
    db.prepare('INSERT INTO users (id, username, password_hash, password_salt, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run('u1', 'u1', 'x', '', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    const now = new Date('2026-12-15T02:00:00Z');
    assert.equal(recordActivity(db, 'u1', { now }), true);
    assert.equal(recordActivity(db, 'u1', { now }), false);
    resetActivityCache();
    assert.equal(recordActivity(db, 'u1', { now }), false);
    for (let i = 1; i < 30; i += 1) {
      resetActivityCache();
      recordActivity(db, 'u1', { now: new Date(now.getTime() - i * 86400000) });
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_activity_days').get().n, 30);
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_roles').get().n, 0);
    assert.equal(recordActivity(db, '', { now }), false);
  } finally { closeDb(db); }
});
