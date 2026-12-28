// 支付宝红包码弹窗：每台设备每天最多弹一次（按本地日期记在 localStorage）。
export const ALIPAY_RED_PACKET_KEY = 'aiDcaAlipayRedPacket_v1';
export const ALIPAY_RED_PACKET_DELAY_MS = 30 * 1000;

function storageOf(storage) {
  if (storage) return storage;
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

export function localDayKey(now = Date.now()) {
  const date = new Date(now);
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

export function canShowAlipayRedPacket({ storage, now = Date.now() } = {}) {
  try {
    const saved = JSON.parse(storageOf(storage)?.getItem(ALIPAY_RED_PACKET_KEY) || 'null');
    return saved?.day !== localDayKey(now);
  } catch {
    return true;
  }
}

export function markAlipayRedPacketShown(reason = 'show', { storage, now = Date.now() } = {}) {
  const day = localDayKey(now);
  try { storageOf(storage)?.setItem(ALIPAY_RED_PACKET_KEY, JSON.stringify({ day, reason })); } catch { /* 存不了就只在本次会话内不再弹 */ }
  return day;
}
