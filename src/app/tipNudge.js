// 打赏轻提示：同一页面可见停留满一段时间后，底部滑出一条小横幅；点了才开打赏弹窗。
// 关闭 / 点击后一段时间内不再出现（记在 localStorage，按设备）。
export const TIP_NUDGE_KEY = 'aiDcaTipNudge_v1';
export const TIP_NUDGE_DWELL_MS = 5 * 60 * 1000;
export const TIP_NUDGE_DISMISS_SNOOZE_MS = 14 * 24 * 60 * 60 * 1000;
export const TIP_NUDGE_CLICK_SNOOZE_MS = 60 * 24 * 60 * 60 * 1000;

function storageOf(storage) {
  if (storage) return storage;
  try { return typeof window !== 'undefined' ? window.localStorage : null; } catch { return null; }
}

export function tipNudgeSnoozedUntil(storage) {
  try {
    const until = Number(JSON.parse(storageOf(storage)?.getItem(TIP_NUDGE_KEY) || 'null')?.until);
    return Number.isFinite(until) ? until : 0;
  } catch {
    return 0;
  }
}

export function canShowTipNudge({ storage, now = Date.now() } = {}) {
  return now >= tipNudgeSnoozedUntil(storage);
}

export function snoozeTipNudge(reason = 'dismiss', { storage, now = Date.now() } = {}) {
  const until = now + (reason === 'click' ? TIP_NUDGE_CLICK_SNOOZE_MS : TIP_NUDGE_DISMISS_SNOOZE_MS);
  try { storageOf(storage)?.setItem(TIP_NUDGE_KEY, JSON.stringify({ until, reason })); } catch { /* 存不了就只在本次会话内不再弹 */ }
  return until;
}
