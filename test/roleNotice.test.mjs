import test from 'node:test';
import assert from 'node:assert/strict';
import { buildRoleNotice } from '../services/cn-data/src/notify/roleNotice.js';
import { shouldSendRoleNotice, roleNoticeUrl } from '../services/auth/src/roleNotice.js';

test('supporter notice after a verified tip', () => {
  const n = buildRoleNotice({ userId: 'usr_1', username: 'amy', role: 'svip' });
  assert.equal(n.title, '💎 支持者徽章已点亮');
  assert.match(n.body, /amy，已核对到你的打赏/);
  assert.match(n.body, /永久有效/);
  assert.doesNotMatch(n.body, /SVIP/);
  assert.equal(n.eventType, 'account-notice');
  assert.equal(n.eventId, 'role-notice-svip-usr_1-granted');
});

test('open-all notice for former manual SVIP', () => {
  const n = buildRoleNotice({ userId: 'usr_2', role: 'svip', kind: 'open-all', noticeId: 'open-all-20261215' });
  assert.equal(n.title, '全部功能已开放，你的 SVIP 升级为「支持者」徽章');
  assert.match(n.body, /全部功能对所有登录用户开放/);
  assert.match(n.body, /永久的「支持者」徽章/);
  assert.equal(n.eventId, 'role-notice-svip-usr_2-open-all-20261215');
});

test('only the supporter role sends a notice', () => {
  assert.equal(buildRoleNotice({ userId: 'u', role: 'admin' }), null);
  assert.equal(buildRoleNotice({ userId: 'u', role: 'vip' }), null);
  assert.equal(buildRoleNotice({ userId: '', role: 'svip' }), null);
  assert.equal(shouldSendRoleNotice('svip', {}), true);
  assert.equal(shouldSendRoleNotice('vip', {}), false);
  assert.equal(shouldSendRoleNotice('admin', {}), false);
  assert.equal(shouldSendRoleNotice('svip', { AUTH_ROLE_NOTICE: '0' }), false);
  assert.equal(roleNoticeUrl({}), 'http://127.0.0.1:8081/internal/role-notice');
});
