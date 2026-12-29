import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { openDb, closeDb } from '../src/db.js';
import { registerUser, verifySession, sha256Hex, renewSessionIfNeeded, resetSessionRenewCache, SESSION_RENEW_WITHIN_SECONDS } from '../src/auth.js';

const CLIENT_HASH = 'b'.repeat(64);
const DAY = 86400 * 1000;

describe('auth: sliding session renewal', () => {
  let db;
  beforeEach(() => { db = openDb(':memory:'); resetSessionRenewCache(); });
  afterEach(() => closeDb(db));

  function setup() {
    const reg = registerUser(db, { username: 'renewer', clientPasswordHash: CLIENT_HASH });
    const user = { id: reg.userId, username: reg.username };
    return { user, token: reg.accessToken };
  }

  it('does nothing while plenty of time remains', () => {
    const { user, token } = setup();
    assert.equal(renewSessionIfNeeded(db, user, token), null);
  });

  it('issues one new session near expiry, keeps the old one untouched and enqueues user.login with the new session', () => {
    const { user, token } = setup();
    const oldHash = sha256Hex(token);
    const oldExpiry = db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(oldHash).expires_at;
    const now = Date.parse(oldExpiry) - (SESSION_RENEW_WITHIN_SECONDS * 1000 - DAY);
    const outboxBefore = db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE event_type = 'user.login'").get().n;
    const renewed = renewSessionIfNeeded(db, user, token, { now });
    assert.ok(renewed?.accessToken && renewed.accessToken !== token);
    assert.equal(verifySession(db, renewed.accessToken)?.id, user.id);
    assert.equal(db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(oldHash).expires_at, oldExpiry, 'old session expiry unchanged');
    const events = db.prepare("SELECT payload FROM sync_outbox WHERE event_type = 'user.login'").all();
    assert.equal(events.length, outboxBefore + 1);
    assert.equal(JSON.parse(events.at(-1).payload).session.token_hash, sha256Hex(renewed.accessToken));
    assert.deepEqual(renewSessionIfNeeded(db, user, token, { now }), renewed, 'concurrent calls reuse the same renewal');
    assert.equal(db.prepare("SELECT COUNT(*) n FROM sync_outbox WHERE event_type = 'user.login'").get().n, outboxBefore + 1);
  });

  it('never renews an expired token or another user\'s token', () => {
    const { user, token } = setup();
    const exp = Date.parse(db.prepare('SELECT expires_at FROM sessions WHERE token_hash = ?').get(sha256Hex(token)).expires_at);
    assert.equal(renewSessionIfNeeded(db, user, token, { now: exp + 1000 }), null);
    assert.equal(renewSessionIfNeeded(db, { id: 'usr_other', username: 'x' }, token, { now: exp - DAY }), null);
  });
});
