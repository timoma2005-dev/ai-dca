#!/usr/bin/env node
// 2026-12-15 全部功能开放：给当前有效的支持者（原手动 SVIP，角色代码 svip）发一次站内信说明。
// 需在 migration 011 生效之后执行（此时库里的 svip 只剩手动授予的）。
// 默认只预览：node services/auth/scripts/role-notice-broadcast.mjs
// 正式发送：  ... --send [--notice-id open-all-20261215] [--user 用户名] [--inbox-only]
import { DatabaseSync } from 'node:sqlite';
import { roleNoticeUrl } from '../src/roleNotice.js';

const args = process.argv.slice(2);
const opt = (name, fallback = '') => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : fallback; };
const send = args.includes('--send');
const inboxOnly = args.includes('--inbox-only');
const noticeId = opt('--notice-id', 'open-all-20261215');
const onlyUser = opt('--user', '').toLowerCase();
const db = new DatabaseSync(process.env.AUTH_DB_PATH || '/var/lib/ai-dca-auth/auth.sqlite', { readOnly: true });
const now = new Date().toISOString();
let list = db.prepare(`SELECT r.user_id, u.username FROM user_roles r JOIN users u ON u.id = r.user_id
  WHERE r.role_code = 'svip' AND (r.expires_at IS NULL OR r.expires_at > ?)`).all(now);
if (onlyUser) list = list.filter((r) => String(r.username).toLowerCase() === onlyUser);
console.log(JSON.stringify({ mode: send ? 'send' : 'dry-run', noticeId, inboxOnly, users: list.length, usernames: list.map((r) => r.username) }));
if (!send) process.exit(0);
const stats = {};
for (const r of list) {
  const res = await fetch(roleNoticeUrl(), {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ userId: r.user_id, username: r.username, role: 'svip', kind: 'open-all', noticeId, inboxOnly })
  }).then((x) => x.json()).catch((e) => ({ message: String(e?.message || e) }));
  const key = res.skipped || res.status || res.message || 'unknown';
  stats[key] = (stats[key] || 0) + 1;
  for (const c of res.channels || []) if (c.channel !== 'pc' && c.status === 'delivered') stats[`push:${c.channel}`] = (stats[`push:${c.channel}`] || 0) + 1;
}
console.log(JSON.stringify(stats));
