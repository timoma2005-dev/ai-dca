import { shortName } from './rotatorCharts.js';

// 10:30 开盘回落（只提示，不下单）：服务器算 NQ00Y 前一 A 股交易日 15:00 → 今天 10:25 的涨跌，跌 0~3% 触发。
// 触发后 10:30 开盘卖出 10:30 才开盘的那几只，P0 = 第一笔成交价，挂 P0×0.992 买回，11:25 没成交就撤单市价买回。
export const OPEN_DIP_REFRESH_MS = 20000;

const pct = (v) => (v === null || v === undefined ? '—' : `${v > 0 ? '+' : ''}${v.toFixed(2)}%`);
const STOP = { up: 'NQ 上涨', crash: 'NQ 跌超 3%' };

export function openDipView(od) {
  if (!od) return null;
  const name = (r) => shortName(r.name, r.code);
  const all = od.funds || [];
  const mine = all.filter((r) => r.held);
  const rows = mine.length ? mine : all;
  const names = rows.map(name).join('、');
  const pre = od.phase === 'pre';
  const sig = pre ? od.preview : od.signal;
  const nq = pre ? od.nq_now_pct : od.nq_sig_pct;
  const v = {
    rows, mine: mine.length > 0, nq, nqLabel: pre ? `现在 ${od.nq_now?.t?.slice(11) || '—'}` : '10:25', from: od.prev_day, tone: 'wait', tag: '—', lines: []
  };
  const say = (tone, tag, ...lines) => Object.assign(v, { tone, tag, lines: lines.filter(Boolean) });
  const nx = od.next;
  if (nx) {
    Object.assign(v, { rows: [], nq: nx.pct, nqLabel: `现在 ${nx.now?.t?.slice(11) || '—'}`, from: nx.from_day });
    const from = nx.from_day?.slice(5);
    if (!nx.base) return say('stop', '没数据', `没拿到 ${from} 15:00 的 NQ，下个交易日不做。`);
    if (nx.pct === null || nx.pct === undefined) return say('wait', '下个交易日', `${from} 15:00 以后 NQ 还没有新价格，下个交易日 10:25 定。`);
    return say('wait', '下个交易日', `照现在${nx.preview === 'trigger' ? '会触发' : `不触发（${STOP[nx.preview]}）`}，下个交易日 10:25 定。`);
  }
  const notMine = !mine.length && all.length ? '你持有的基金不在今天 10:30 开盘的名单里。' : '';

  if (od.phase === 'closed' || od.trading === false) return say('stop', '不开市', '今天 A 股不开市，不做。');
  if (!od.nq_base) return say('stop', '没数据', `没拿到 ${od.prev_day || '前一交易日'} 15:00 的 NQ，今天不做。`);
  if (pre) {
    if (sig === 'trigger') return say('wait', '可能触发', `照现在会触发，10:25 定。`, rows.length ? `会卖：${names}（10:29 前挂好卖单）。` : '', notMine);
    return say('wait', '10:25 定', `照现在不触发（${STOP[sig] || '等 NQ'}）。`);
  }
  if (!sig) return say('stop', '没数据', '10:25 没拿到 NQ，今天不做。');
  if (sig !== 'trigger') return say('stop', '今天不做', `今天不做：${STOP[sig]} ${pct(nq)}。`);
  if (!rows.length) return say('stop', '没有标的', '今天没有 10:30 才开盘的纳指 ETF，不做。');
  if (od.phase === 'sell') {
    return say('go', '触发', `10:29 前挂好 ${names} 的卖单（对手价或市价），10:30 开盘全卖。`, '卖单成交后马上按 P0 × 0.992 挂买单；11:25 没成交就撤单、按市价买回。', notMine);
  }
  const miss = rows.filter((r) => !r.hit);
  const missNames = miss.map(name).join('、');
  if (od.phase === 'buy') {
    return say('go', '已触发', '卖单成交后按下面的买回价挂单。11:25 还没成交就撤单、按市价买回。', notMine);
  }
  if (od.phase === 'fallback') {
    return miss.length
      ? say('alert', '市价买回', `11:25 了：${missNames} 没打到买回价，撤单、按市价买回。`, notMine)
      : say('go', '都打到了', '买回价都打到了，确认买单已成交。', notMine);
  }
  return say('done', '已结束', miss.length ? `${missNames} 没打到买回价，应在 11:25 市价买回。` : '买回价都打到了。', notMine);
}
