// Ported from workers/notify/src/channels/bark.js
// Bark push notification channel (pure functions + fetch, no worker env)

export function normalizeBarkDeviceKey(input = '') {
  const value = String(input || '').trim();
  if (!value) return '';

  try {
    const url = new URL(value);
    if (String(url.hostname || '').toLowerCase() === 'api.day.app') {
      return decodeURIComponent(url.pathname.split('/').filter(Boolean)[0] || '').trim();
    }
  } catch {
    // Not a full URL; fall through to regex extraction.
  }

  const match = value.match(/api\.day\.app\/([^\s/?#]+)/i);
  if (match) {
    return decodeURIComponent(match[1] || '').trim();
  }

  return value;
}

function parseBarkPayload(rawText = '') {
  const raw = String(rawText || '').trim();
  if (!raw) return null;

  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function buildBarkFailureMessage(response, payload = null, rawText = '') {
  const code = Number(payload?.code);
  const message = String(payload?.message || rawText || '').trim();

  if (/failed to get .*device token/i.test(message)) {
    return 'Bark 推送失败：Device Key 不存在或未在 Bark 服务端注册';
  }

  if (message) {
    return `Bark 推送失败：${message}`;
  }

  if (Number.isFinite(code) && code !== 200) {
    return `Bark 推送失败：Bark 返回 code ${code}`;
  }

  return `Bark 推送失败：状态 ${response.status}`;
}

const BARK_MAX_ATTEMPTS = 4;
const BARK_RETRY_DELAYS_MS = [2000, 4000, 8000];

function barkSleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

// 2026-12-10：Bark 此前完全没有重试，批量推送时与 Server酱 同步间歇失败。
// 网络错误与 HTTP 5xx/429 可重试；4xx 与 HTTP 200 但 payload 报错（key 无效等）不重试。
function isRetryableBarkError(error) {
  const status = Number(error && error.httpStatus) || 0;
  if (status === 429 || status >= 500) return true;
  if (status) return false;
  const cause = error && error.cause;
  const code = cause && cause.code ? String(cause.code) : '';
  if (['ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'EAI_AGAIN', 'ECONNREFUSED', 'EPIPE', 'UND_ERR_CONNECT_TIMEOUT', 'UND_ERR_SOCKET'].includes(code)) return true;
  return /^fetch failed$/i.test(String((error && error.message) || '').trim());
}

export async function sendBarkNotification({ deviceKey = '', title, body, url = '' } = {}) {
  const normalizedDeviceKey = normalizeBarkDeviceKey(deviceKey);
  if (!normalizedDeviceKey) {
    return {
      channel: 'bark',
      status: 'skipped',
      detail: '未配置 Bark 设备密钥'
    };
  }

  const payload = {
    device_key: normalizedDeviceKey,
    title: String(title || ''),
    body: String(body || ''),
    group: '交易计划提醒'
  };
  if (url) {
    payload.url = String(url);
  }

  let lastError = null;
  for (let attempt = 1; attempt <= BARK_MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetch('https://api.day.app/push', {
        method: 'POST',
        headers: {
          'content-type': 'application/json'
        },
        body: JSON.stringify(payload)
      });
      const rawText = await response.text();
      const responsePayload = parseBarkPayload(rawText);
      const barkCode = Number(responsePayload?.code);

      if (!response.ok || (responsePayload && Number.isFinite(barkCode) && barkCode !== 200)) {
        const error = new Error(buildBarkFailureMessage(response, responsePayload, rawText));
        // HTTP 200 但 payload 业务报错（key 无效等）时状态码为 200，isRetryable 判 false 不重试；
        // 5xx/429 进重试。
        error.httpStatus = response.status;
        throw error;
      }

      return {
        channel: 'bark',
        status: 'delivered',
        detail: (attempt > 1 ? `[重试${attempt}次后成功] ` : '') + '已发送到 Bark'
      };
    } catch (error) {
      lastError = error;
      if (!isRetryableBarkError(error) || attempt >= BARK_MAX_ATTEMPTS) break;
      const delay = BARK_RETRY_DELAYS_MS[attempt - 1] || 3000;
      console.log(`[bark] 第${attempt}次推送失败(${error.message})，${delay}ms后重试`);
      await barkSleep(delay);
    }
  }
  throw lastError;
}
