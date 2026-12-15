-- 2026-12-15：全部功能对登录用户开放，VIP / SVIP 不再是功能门槛。
-- - 原 vip / svip 的菜单与接口权限下放到 user；管理员、超级管理员专属权限不变。
-- - svip 改名「支持者」：只是打赏徽章，不附带功能。手动授予且仍有效的一律改为永久；
--   活跃自动升级（system:activity）与邀请奖励（referral）发的 svip 不是打赏，收回。
-- - vip 角色停用，已发放的全部收回（功能不受影响）。
-- - 新增 tip_claims：用户打赏后申请徽章，管理员核对到账后发放。
INSERT OR IGNORE INTO role_permissions (role_code, perm_code)
  SELECT 'user', perm_code FROM role_permissions WHERE role_code IN ('vip', 'svip');
DELETE FROM role_permissions WHERE role_code IN ('vip', 'svip');

UPDATE roles SET name = '支持者', description = '打赏支持者徽章（永久，不附带额外功能）', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE code = 'svip';
UPDATE roles SET description = '已停用：2026-12-15 起全部功能对登录用户开放', updated_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE code = 'vip';

DELETE FROM user_roles WHERE role_code = 'vip';
DELETE FROM user_roles WHERE role_code = 'svip' AND granted_by IN ('system:activity', 'referral');
UPDATE user_roles SET expires_at = NULL
  WHERE role_code = 'svip' AND expires_at IS NOT NULL AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ','now');

CREATE TABLE IF NOT EXISTS tip_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT NOT NULL,
  payer_name TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL,
  handled_at TEXT,
  handled_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS tip_claims_status ON tip_claims (status, created_at);
CREATE INDEX IF NOT EXISTS tip_claims_user ON tip_claims (user_id, created_at);

INSERT INTO sync_state (key, value) VALUES ('rbac_version', '1')
  ON CONFLICT(key) DO UPDATE SET value = CAST(CAST(value AS INTEGER) + 1 AS TEXT);
