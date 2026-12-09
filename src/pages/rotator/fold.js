// 日内轮动卡片按北京时间自动展开：开盘回落 9:15–11:30，收盘调仓 14:30–15:30，周五换车 周五 13:00–15:00；其它时间收成一行。
const WINDOWS = {
  open: { from: 9 * 60 + 15, to: 11 * 60 + 30 },
  close: { from: 14 * 60 + 30, to: 15 * 60 + 30 },
  weekly: { from: 13 * 60, to: 15 * 60, friday: true }
};

export function foldOpen(key, ts) {
  const w = WINDOWS[key];
  if (!w) return true;
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Shanghai', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23'
  }).formatToParts(new Date(ts * 1000));
  const get = (t) => parts.find((p) => p.type === t)?.value || '';
  const day = get('weekday');
  if (day === 'Sat' || day === 'Sun' || (w.friday && day !== 'Fri')) return false;
  const m = Number(get('hour')) * 60 + Number(get('minute'));
  return m >= w.from && m < w.to;
}
