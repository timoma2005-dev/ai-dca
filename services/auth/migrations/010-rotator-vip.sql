-- 2026-12-07：日内轮动（adminRotator）从 SVIP 下放到 VIP 及以上。
-- 轮动是盘后留存的核心功能，SVIP 墙无支付转化（全站无支付），只挡活跃。
-- 雷达 / 竞价看板仍保持 SVIP 独占，作为邀请奖励的钩子。
INSERT OR IGNORE INTO role_permissions (role_code, perm_code) VALUES
  ('vip', 'menu:adminRotator:access'),
  ('vip', 'api:rotator');
UPDATE permissions SET description = '日内轮动看板 /api/rotator/*（读状态、设置持仓与阈值；VIP 及以上）' WHERE code = 'api:rotator';
