import test from 'node:test';
import assert from 'node:assert/strict';
import { openDipView } from '../src/pages/rotator/openDip.js';

const base = { day: '2026-12-09', prev_day: '2026-12-08', trading: true, nq_base: { t: '2026-12-08 15:00', p: 26703.98 }, nq_now: { t: '2026-12-09 10:20', p: 26640 } };
const fund = (code, name, extra = {}) => ({ code, name, held: false, ...extra });

test('pre-10:25 previews the trigger and lists held 10:30 funds', () => {
  const v = openDipView({ ...base, phase: 'pre', preview: 'trigger', signal: null, nq_now_pct: -0.24, funds: [fund('159632', '纳指ETF华安', { held: true, halted: true }), fund('513100', '纳指ETF国泰', { halted: true })] });
  assert.equal(v.tag, '可能触发');
  assert.equal(v.nq, -0.24);
  assert.equal(v.rows.length, 1);
  assert.match(v.lines.join(), /10:25 定/);
});

test('NQ up or crash after 10:25 means no trade', () => {
  assert.equal(openDipView({ ...base, phase: 'sell', signal: 'up', nq_sig_pct: 0.3, funds: [] }).tag, '今天不做');
  const v = openDipView({ ...base, phase: 'buy', signal: 'crash', nq_sig_pct: -3.2, funds: [] });
  assert.equal(v.tone, 'stop');
  assert.match(v.lines[0], /跌超 3%/);
});

test('missing NQ baseline or closed market stops', () => {
  assert.equal(openDipView({ ...base, nq_base: null, phase: 'sell', funds: [] }).tag, '没数据');
  assert.equal(openDipView({ ...base, phase: 'closed', trading: false, funds: [] }).tag, '不开市');
});

test('trigger at 10:27 says to queue the sell before 10:29', () => {
  const v = openDipView({ ...base, phase: 'sell', signal: 'trigger', nq_sig_pct: -0.48, funds: [fund('159632', '纳指ETF华安', { held: true, halted: true })] });
  assert.equal(v.tone, 'go');
  assert.match(v.lines[0], /10:29 前挂好 华安/);
});

test('11:25 fallback names the held funds that missed the buyback price', () => {
  const v = openDipView({ ...base, phase: 'fallback', signal: 'trigger', nq_sig_pct: -0.48, funds: [
    fund('159632', '纳指ETF华安', { held: true, p0: 2.348, target: 2.329, low: 2.324, hit: true, hit_at: '10:50' }),
    fund('159941', '纳指ETF广发', { held: true, p0: 1.56, target: 1.548, low: 1.55, hit: false })
  ] });
  assert.equal(v.tone, 'alert');
  assert.match(v.lines[0], /广发 没打到/);
  assert.doesNotMatch(v.lines[0], /华安/);
});

test('without held 10:30 funds it shows the whole list and says so', () => {
  const v = openDipView({ ...base, phase: 'sell', signal: 'trigger', nq_sig_pct: -0.48, funds: [fund('513100', '纳指ETF国泰', { halted: true })] });
  assert.equal(v.rows.length, 1);
  assert.match(v.lines.join(), /不在今天 10:30 开盘的名单/);
});
