// 活跃日记录：登录状态下访问网站（/me、/menus、/check 带有效会话）的北京时间自然日，每天最多记一次。
// 2026-12-15 起全部功能对登录用户开放，不再按活跃天数升降级；user_activity_days 只用于活跃统计（MAU / WAU）。
const SH_OFFSET_MS = 8 * 60 * 60 * 1000;

export function shanghaiDay(input = new Date()) {
  const ms = input instanceof Date ? input.getTime() : Date.parse(String(input));
  return new Date(ms + SH_OFFSET_MS).toISOString().slice(0, 10);
}

export function ensureMembershipSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS user_activity_days (
    user_id TEXT NOT NULL,
    day TEXT NOT NULL,
    PRIMARY KEY (user_id, day)
  )`);
}

// 同一进程内每个用户每天只写一次活跃日。
const recorded = new Map();

/** 记一次活跃；任何失败都不影响请求本身。 */
export function recordActivity(db, userId, { now = new Date() } = {}) {
  if (!userId) return false;
  const day = shanghaiDay(now);
  if (recorded.get(userId) === day) return false;
  try {
    const res = db.prepare('INSERT OR IGNORE INTO user_activity_days (user_id, day) VALUES (?, ?)').run(userId, day);
    recorded.set(userId, day);
    return Number(res?.changes || 0) > 0;
  } catch (err) {
    console.error('[membership] record failed', err?.message || err);
    return false;
  }
}

export function resetActivityCache() {
  recorded.clear();
}
