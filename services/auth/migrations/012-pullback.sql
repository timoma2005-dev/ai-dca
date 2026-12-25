-- 回调助手（adminPullback）：美股回调看板，先仅超级管理员可见可访问。
-- 前端 ?tab=adminPullback iframe 嵌入 /api/pullback/embed；后端 /opt/ai-dca-pullback/api.py（127.0.0.1:18093）。
-- nginx auth_request /_rbac/pullback → /api/sync/auth/check?perm=api:pullback。
INSERT OR IGNORE INTO menus (key, label, tab, icon, group_name, sort, parent_key, subtitle, enabled, created_at, updated_at) VALUES
  ('adminPullback', '回调助手', 'adminPullback', 'TrendingDown', 'admin', 137, NULL, '美股回调看板：恐贪、波动、估值与分批加仓', 1, strftime('%Y-%m-%dT%H:%M:%fZ','now'), strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO permissions (code, kind, menu_key, description, created_at) VALUES
  ('menu:adminPullback:view',   'menu_view',   'adminPullback', '回调助手（可见）',   strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('menu:adminPullback:access', 'menu_access', 'adminPullback', '回调助手（可访问）', strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ('api:pullback',              'api',         NULL,            '回调助手 /api/pullback/*（看板数据；仅超级管理员）', strftime('%Y-%m-%dT%H:%M:%fZ','now'));
INSERT OR IGNORE INTO role_permissions (role_code, perm_code) VALUES
  ('superadmin', 'menu:adminPullback:view'), ('superadmin', 'menu:adminPullback:access'), ('superadmin', 'api:pullback');
