import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { openDb, closeDb } from '../src/db.js';
import { createApp } from '../src/server.js';

const CLIENT_HASH = 'c'.repeat(64);

describe('tip claims: supporter badge after manual verification', () => {
  let db;
  let server;
  let base;

  beforeEach(async () => {
    db = openDb(':memory:');
    server = createServer(createApp(db));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${server.address().port}`;
  });

  afterEach(async () => {
    await new Promise((resolve) => server.close(resolve));
    closeDb(db);
  });

  async function call(path, { method = 'GET', body, token } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(`${base}${path}`, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: res.status, json: await res.json() };
  }

  async function register(username, role = '') {
    const user = (await call('/api/sync/auth/register', { method: 'POST', body: { username, passwordHash: CLIENT_HASH } })).json;
    if (role) db.prepare('INSERT INTO user_roles (user_id, role_code, granted_by, created_at) VALUES (?, ?, ?, ?)').run(user.userId, role, 'test', new Date().toISOString());
    return user;
  }

  it('requires login and a payer name', async () => {
    assert.equal((await call('/api/sync/auth/tip-claim')).status, 401);
    assert.equal((await call('/api/sync/auth/tip-claim', { method: 'POST', body: { payerName: 'x' } })).status, 401);
    const user = await register('tipper');
    assert.equal((await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: '  ' } })).status, 400);
    assert.deepEqual((await call('/api/sync/auth/tip-claim', { token: user.accessToken })).json, { ok: true, supporter: false, claim: null });
  });

  it('submit → admin approve grants a permanent supporter badge; resubmits reuse the pending claim', async () => {
    const user = await register('tipper');
    const admin = await register('boss', 'admin');
    await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: '老王', note: '12-15 下午' } });
    const again = await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: '老王 2' } });
    assert.equal(again.json.claim.status, 'pending');
    assert.equal(again.json.claim.payerName, '老王 2');
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tip_claims').get().n, 1);

    assert.equal((await call('/api/sync/auth/admin/tip-claims', { token: user.accessToken })).status, 403);
    const list = await call('/api/sync/auth/admin/tip-claims', { token: admin.accessToken });
    assert.equal(list.json.pending, 1);
    assert.equal(list.json.claims[0].username, 'tipper');
    const id = list.json.claims[0].id;
    assert.equal((await call(`/api/sync/auth/admin/tip-claims/${id}`, { method: 'POST', token: user.accessToken, body: { action: 'approve' } })).status, 403);
    assert.equal((await call(`/api/sync/auth/admin/tip-claims/${id}`, { method: 'POST', token: admin.accessToken, body: { action: 'nope' } })).status, 400);
    const done = await call(`/api/sync/auth/admin/tip-claims/${id}`, { method: 'POST', token: admin.accessToken, body: { action: 'approve' } });
    assert.equal(done.json.claim.status, 'approved');
    assert.equal((await call(`/api/sync/auth/admin/tip-claims/${id}`, { method: 'POST', token: admin.accessToken, body: { action: 'reject' } })).status, 409);

    const me = await call('/api/sync/auth/me', { token: user.accessToken });
    assert.deepEqual(me.json.topRole, { code: 'svip', name: '支持者' });
    assert.equal(me.json.roles.find((r) => r.code === 'svip').expiresAt, null);
    const mine = await call('/api/sync/auth/tip-claim', { token: user.accessToken });
    assert.equal(mine.json.supporter, true);
    // 已是支持者再提交不再建单。
    await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: '老王' } });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tip_claims').get().n, 1);
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'role.grant' AND target_id = ?").get(user.userId).n, 1);
  });

  it('reject leaves the user without a badge and lets them apply again', async () => {
    const user = await register('tipper');
    const admin = await register('boss', 'admin');
    await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: 'a' } });
    const id = (await call('/api/sync/auth/admin/tip-claims', { token: admin.accessToken })).json.claims[0].id;
    await call(`/api/sync/auth/admin/tip-claims/${id}`, { method: 'POST', token: admin.accessToken, body: { action: 'reject' } });
    const mine = await call('/api/sync/auth/tip-claim', { token: user.accessToken });
    assert.deepEqual([mine.json.supporter, mine.json.claim.status], [false, 'rejected']);
    await call('/api/sync/auth/tip-claim', { method: 'POST', token: user.accessToken, body: { payerName: 'b' } });
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM tip_claims').get().n, 2);
  });
});

describe('migration 011 on a production-shaped database', () => {
  it('moves vip/svip perms to user, keeps manual svip as permanent supporters, drops the rest', () => {
    const db = new DatabaseSync(':memory:');
    const dir = new URL('../migrations/', import.meta.url);
    for (const file of ['001-init.sql', '002-rbac.sql']) db.exec(readFileSync(new URL(file, dir), 'utf8'));
    const now = Date.now();
    const iso = (offset) => new Date(now + offset * 86400000).toISOString();
    db.exec("INSERT OR IGNORE INTO role_permissions (role_code, perm_code) VALUES ('vip', 'menu:shares:access')");
    db.prepare("INSERT INTO sync_state (key, value) VALUES ('rbac_version', '41') ON CONFLICT(key) DO UPDATE SET value = '41'").run();
    const add = db.prepare('INSERT INTO user_roles (user_id, role_code, expires_at, granted_by, created_at) VALUES (?, ?, ?, ?, ?)');
    const users = db.prepare('INSERT INTO users (id, username, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)');
    for (const id of ['perm', 'timed', 'dead', 'auto', 'ref', 'promo']) users.run(id, id, 'h', iso(-90), iso(-90));
    add.run('perm', 'svip', null, 'lovexl', iso(-30));
    add.run('timed', 'svip', iso(200), 'lovexl', iso(-30));
    add.run('dead', 'svip', iso(-5), 'lovexl', iso(-30));
    add.run('auto', 'svip', null, 'system:activity', iso(-3));
    add.run('auto', 'vip', null, 'system:activity', iso(-3));
    add.run('ref', 'svip', iso(3), 'referral', iso(-3));
    add.run('promo', 'vip', iso(2), 'promo:2026-11', iso(-20));
    db.exec(readFileSync(new URL('011-open-all.sql', dir), 'utf8'));
    const rows = db.prepare('SELECT user_id, role_code, expires_at FROM user_roles WHERE role_code IN (\'vip\', \'svip\') ORDER BY user_id').all().map((r) => [r.user_id, r.role_code, r.expires_at]);
    assert.deepEqual(rows, [['dead', 'svip', iso(-5)], ['perm', 'svip', null], ['timed', 'svip', null]]);
    const userPerms = new Set(db.prepare("SELECT perm_code FROM role_permissions WHERE role_code = 'user'").all().map((r) => r.perm_code));
    for (const perm of ['menu:shares:access', 'menu:adminRadar:access', 'menu:adminAuction:access', 'api:nasdaq-radar']) assert.ok(userPerms.has(perm), perm);
    assert.ok(!userPerms.has('api:rbac-admin'));
    assert.equal(db.prepare("SELECT value FROM sync_state WHERE key = 'rbac_version'").get().value, '42');
    db.close();
  });
});
