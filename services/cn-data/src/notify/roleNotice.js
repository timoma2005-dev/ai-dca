// 支持者徽章站内信：auth 服务发放支持者徽章（角色代码仍是 svip）后调用 POST /internal/role-notice（仅本机回环，nginx 不转发 /internal）。
// 已配置 Bark / Server酱 / 邮箱的用户同时推送；未配置的只写入事件，出现在网站右上角「通知记录」里。
// kind = 'open-all'：2026-12-15 全部功能开放时发给原手动 SVIP 的一次性说明（services/auth/scripts/role-notice-broadcast.mjs）。
import { deliverNotification } from './testDelivery.js';

export const ROLE_NOTICE_PATH = '/internal/role-notice';
const SITE = 'https://cn.freebacktrack.tech/home.html';
const SUPPORTER_ROLE = 'svip';

function text(value = '', max = 200) { return String(value ?? '').trim().slice(0, max); }

export function buildRoleNotice({ userId = '', username = '', role = '', kind = '', noticeId = '' } = {}) {
  const code = text(role, 16).toLowerCase();
  if (code !== SUPPORTER_ROLE || !text(userId, 96)) return null;
  const openAll = text(kind, 16) === 'open-all';
  const who = text(username, 48);
  const hello = who ? `${who}，` : '';
  const lines = openAll
    ? [
      `${hello}从今天起，全部功能对所有登录用户开放，不再有 VIP / SVIP 和活跃天数要求。`,
      '',
      '你之前的 SVIP 已换成永久的「支持者」徽章，显示在头像和昵称旁。功能和以前一样，都能用。',
      '',
      '谢谢你在早期的支持。',
      SITE
    ]
    : [
      `${hello}已核对到你的打赏，「支持者」徽章已点亮，永久有效，显示在头像和昵称旁。`,
      '',
      '谢谢你的支持，这些会用在服务器和数据开销上。',
      SITE
    ];
  const title = openAll ? '全部功能已开放，你的 SVIP 升级为「支持者」徽章' : '💎 支持者徽章已点亮';
  const suffix = text(noticeId, 64) || (openAll ? 'open-all' : 'granted');
  return {
    eventId: `role-notice-${code}-${text(userId, 96)}-${suffix}`.replace(/[^a-zA-Z0-9:_.-]+/g, '-'),
    eventType: 'account-notice',
    ruleId: `role-notice-${code}`,
    title,
    summary: openAll ? '全部功能已开放，SVIP 换成永久支持者徽章' : '支持者徽章已点亮，永久有效',
    body: lines.join('\n'),
    body_md: lines.map((l) => (l ? `${l}  ` : '')).join('\n'),
    symbol: '',
    strategyName: '账号消息',
    triggerCondition: openAll ? '全部功能开放' : '支持者徽章',
    detailUrl: SITE,
    url: SITE
  };
}

function isLoopback(req) {
  const addr = String(req?.socket?.remoteAddress || '');
  if (req?.headers?.['x-forwarded-for'] || req?.headers?.['x-real-ip']) return false;
  return addr === '127.0.0.1' || addr === '::1' || addr === '::ffff:127.0.0.1';
}

export async function handleRoleNoticeRoute(db, req, body = {}) {
  if (!isLoopback(req)) return { status: 404, body: { message: 'Not found' } };
  const notification = buildRoleNotice(body);
  if (!notification) return { status: 400, body: { message: 'role must be svip and userId required' } };
  const userId = text(body.userId, 96);
  const account = { userId, username: text(body.username, 48), clientId: `account:${userId}` };
  const exists = db.prepare(`SELECT 1 FROM notify_user_records WHERE owner_user_id = ? AND record_type = 'event' AND record_id = ?`)
    .get(userId, `${account.clientId}::${notification.eventId}`);
  if (exists) return { status: 200, body: { ok: true, skipped: 'duplicate', eventId: notification.eventId } };
  const channels = body.inboxOnly ? ['pc'] : null;
  const result = await deliverNotification(db, account, notification, { targetChannels: channels, reason: 'role-notice' });
  const event = result.events[0] || {};
  return { status: 200, body: { ok: true, eventId: notification.eventId, status: event.status, channels: (event.channels || []).map((c) => ({ channel: c.channel, status: c.status })) } };
}
