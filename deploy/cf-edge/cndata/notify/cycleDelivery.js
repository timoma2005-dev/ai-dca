import { normalizeBarkDeviceKey, sendBarkNotification } from './barkChannel.js';
import { sendServerChan3Notification } from './serverChan3Channel.js';
import { loadTestDeliverySettings } from './testDelivery.js';
import { emailDailyLimitFor, emailSentToday, recordEmailSent, shanghaiDate } from './emailQuota.js';
const RESEND_FROM = 'notify@freebacktrack.tech'; // mirrors worker's DEFAULT_FROM

function text(value = '', max = 5000) { return String(value ?? '').trim().slice(0, max); }
export function normalizeTestTarget(value = '') {
  const target = text(value, 32).toLowerCase();
  if (target === 'ios') return 'bark';
  if (['android', 'andriod', 'serverchan'].includes(target)) return 'serverchan3';
  if (target === 'ws') return 'pc';
  return ['bark', 'serverchan3', 'email', 'pc'].includes(target) ? target : '';
}

function channelsOfTest(targetChannels) {
  const input = targetChannels ? (Array.isArray(targetChannels) ? targetChannels : [targetChannels]) : ['bark', 'serverchan3', 'email', 'pc'];
  return Array.from(new Set(input.map(normalizeTestTarget).filter(Boolean)));
}

// 多通道邮件发送：resend(免费 100/天) -> brevo(免费 300/天) 自动降级。
// 移植自 workers/notify/src/channels/emailProviders.js（CF 侧还有 cloudflare 通道，
// 但 send_email 绑定只在 workers 运行时可用，CN 主机用不了）。
// 配额感知：某通道返回 429/quota 错误时，当日（UTC，与服务商配额重置口径一致）
// 在进程内熔断该通道，后续邮件直走下一通道；其他错误（5xx/网络）当封降级但不熔断。
const emailProviderExhausted = new Set(); // key: `${provider}:${utcDate}`

function utcDateKey() {
  return new Date().toISOString().slice(0, 10);
}

function isQuotaError(message = '') {
  return /quota|rate.?limit|too many|429/i.test(String(message));
}

function markProviderExhausted(provider) {
  emailProviderExhausted.add(`${provider}:${utcDateKey()}`);
}

function isProviderExhausted(provider) {
  return emailProviderExhausted.has(`${provider}:${utcDateKey()}`);
}

// payload: { fromEmail, to, subject, text, html }
async function sendViaResend(payload) {
  const token = String(process.env.RESEND_TOKEN || '').trim();
  if (!token) throw new Error('cn 主机未配置 RESEND_TOKEN');
  const resp = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      from: payload.fromEmail,
      to: [payload.to],
      subject: payload.subject,
      ...(payload.html ? { html: payload.html } : {}),
      ...(payload.text ? { text: payload.text } : {})
    })
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`resend error ${resp.status}: ${body.slice(0, 200)}`);
  }
  const data = await resp.json().catch(() => ({}));
  return { messageId: data?.id ? String(data.id) : '', provider: 'resend' };
}

async function sendViaBrevo(payload) {
  const apiKey = String(process.env.BREVO_API_KEY || '').trim();
  if (!apiKey) throw new Error('cn 主机未配置 BREVO_API_KEY');
  const resp = await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: {
      'api-key': apiKey,
      Accept: 'application/json',
      'Content-Type': 'application/json'
    },
    body: JSON.stringify({
      sender: { name: payload.fromName || undefined, email: payload.fromEmail },
      to: [{ email: payload.to }],
      subject: payload.subject,
      ...(payload.html ? { htmlContent: payload.html } : {}),
      textContent: payload.text || payload.subject
    })
  });
  if (!resp.ok) {
    const body = await resp.text().catch(() => '');
    throw new Error(`brevo error ${resp.status}: ${body.slice(0, 200)}`);
  }
  const data = await resp.json().catch(() => ({}));
  return { messageId: data?.messageId ? String(data.messageId) : '', provider: 'brevo' };
}

const EMAIL_PROVIDERS = [
  { name: 'resend', configured: () => Boolean(String(process.env.RESEND_TOKEN || '').trim()), send: sendViaResend },
  { name: 'brevo', configured: () => Boolean(String(process.env.BREVO_API_KEY || '').trim()), send: sendViaBrevo },
  // CF 迁移后：Worker 的 send_email 绑定（AuthDO 构造时挂到 globalThis.__aidcaEmail）
  { name: 'cloudflare', configured: () => Boolean(globalThis.__aidcaEmail?.send), send: sendViaCloudflare }
];

export async function sendViaCloudflare(payload) {
  const result = await globalThis.__aidcaEmail.send({
    to: payload.to,
    from: { email: payload.fromEmail, name: '美股策略助手' },
    subject: payload.subject,
    text: payload.text || '',
    ...(payload.html ? { html: payload.html } : {})
  });
  return { messageId: result?.messageId ? String(result.messageId) : '', provider: 'cloudflare' };
}

export async function sendEmailWithFallback(payload) {
  const failures = [];
  for (const provider of EMAIL_PROVIDERS) {
    if (!provider.configured()) continue;
    if (isProviderExhausted(provider.name)) continue;
    try {
      return await provider.send(payload);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      failures.push(`${provider.name}: ${message}`);
      if (isQuotaError(message)) markProviderExhausted(provider.name);
    }
  }
  throw new Error(failures.length ? failures.join(' | ') : '无可用邮件通道');
}

function normalizeBarkConfig(value = {}) {
  const input = typeof value === 'string' ? { deviceKey: value } : value || {};
  const deviceKey = normalizeBarkDeviceKey(input.deviceKey ?? input.barkDeviceKey ?? '');
  return { deviceKey, enabled: Boolean(deviceKey && input.enabled !== false) };
}

function normalizeServerChan3Config(value = {}) {
  const input = value || {};
  const uid = String(input.uid || '').trim();
  const sendKey = String(input.sendKey || '').trim();
  return { uid, sendKey, enabled: Boolean(uid && sendKey && input.enabled !== false) };
}

function normalizeEmailConfig(value = {}) {
  const input = value && typeof value === 'object' ? value : {};
  const address = String(input.address || '').trim();
  const verified = Boolean(address && input.verified);
  return {
    address,
    verified,
    enabled: Boolean(verified && input.enabled)
  };
}

async function deliverTestEmail(notification, settings) {
  const config = normalizeEmailConfig(settings.email);
  if (!config.address || !config.verified) {
    return { channel: 'email', status: 'skipped', detail: '未配置收件邮箱' };
  }
  if (!config.enabled) {
    return { channel: 'email', status: 'skipped', detail: '邮箱通知已关闭' };
  }
  if (!EMAIL_PROVIDERS.some((p) => p.configured())) {
    return { channel: 'email', status: 'skipped', detail: 'cn 主机未配置邮件通道（RESEND_TOKEN/BREVO_API_KEY）' };
  }
  const { messageId, provider } = await sendEmailWithFallback({
    fromEmail: RESEND_FROM,
    to: config.address,
    subject: notification.title,
    text: notification.body
  });
  return { channel: 'email', status: 'delivered', detail: `via ${provider} ${messageId}` };
}

async function deliverTestChannel(notification, channel, settings) {
  try {
    if (channel === 'bark') {
      const config = normalizeBarkConfig(settings.bark ?? settings.barkDeviceKey);
      if (!config.deviceKey) return { channel, status: 'skipped', detail: '未配置 Bark' };
      if (!config.enabled) return { channel, status: 'skipped', detail: 'Bark 通知已关闭' };
      return await sendBarkNotification({
        ...notification,
        url: notification.url || notification.detailUrl || '',
        deviceKey: config.deviceKey
      });
    }
    if (channel === 'serverchan3') {
      const config = normalizeServerChan3Config(settings.serverChan3);
      if (!(config.uid && config.sendKey)) return { channel, status: 'skipped', detail: '未配置 Server酱' };
      if (!config.enabled) return { channel, status: 'skipped', detail: 'Server酱通知已关闭' };
      return await sendServerChan3Notification({
        ...notification,
        uid: text(config.uid, 240),
        sendKey: text(config.sendKey, 512)
      });
    }
    if (channel === 'email') {
      return await deliverTestEmail(notification, settings);
    }
    if (channel === 'pc') {
      return { channel: 'pc', status: 'queued', detail: '已写入事件，等待 PC 浏览器拉取' };
    }
    return { channel, status: 'skipped', detail: `未知通道 ${channel}` };
  } catch (error) {
    return { channel, status: 'failed', detail: error instanceof Error ? error.message : String(error) };
  }
}

export function saveNotifyEvent(db, account, event) {
  const now = new Date().toISOString();
  db.prepare(`INSERT INTO notify_user_records (owner_user_id, record_type, record_id, payload, revision, created_at, updated_at)
    VALUES (?, 'event', ?, ?, 1, ?, ?)
    ON CONFLICT(owner_user_id, record_type, record_id) DO UPDATE SET payload=excluded.payload, revision=notify_user_records.revision+1, updated_at=excluded.updated_at`)
    .run(account.userId, `${account.clientId}::${event.id}`, JSON.stringify({
      clientId: account.clientId, createdAt: event.createdAt, value: event
    }), now, now);
}


// 测试可注入 auth 库；默认读取共享 auth SQLite。
export const emailQuotaDeps = { openAuthDb: undefined };

export async function deliverCycleNotification(db, account, notification, {targetChannels = null} = {}) {
  const settings = loadTestDeliverySettings(db, account);
  const results = [];
  let emailLimit = null;
  const quotaDate = shanghaiDate();
  for (const channel of channelsOfTest(targetChannels)) {
    if (channel === 'email' && account?.userId) {
      emailLimit ??= emailDailyLimitFor(account.userId, { openDb: emailQuotaDeps.openAuthDb });
      if (emailSentToday(db, account.userId, quotaDate) >= emailLimit) {
        results.push({ channel, status: 'skipped', detail: `今日邮件通知已达上限（${emailLimit} 条）`, dailyLimitReached: true, configKey: `${channel}-client:${account.clientId}`, configType: `${channel}-client`, configId: account.clientId });
        continue;
      }
    }
    const result = await deliverTestChannel(notification, channel, settings);
    if (channel === 'email' && account?.userId && result.status === 'delivered') recordEmailSent(db, account.userId, quotaDate);
    results.push({...result, configKey: `${channel}-client:${account.clientId}`, configType: `${channel}-client`, configId: account.clientId});
  }
  const status = results.some(r => r.status === 'delivered' || r.status === 'queued') ? 'delivered' : results.some(r => r.status !== 'skipped') ? 'failed' : 'skipped';
  return {status, results};
}
