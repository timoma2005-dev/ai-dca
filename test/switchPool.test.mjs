import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeSwitchPool, switchRulePool } from '../src/pages/switch/switchPool.js';

test('switch pool: rules touching an S&P 500 ETF go to sp500, others to ndx', () => {
  assert.equal(switchRulePool({ benchmarkCodes: ['513100'], enabledCodes: ['159632'] }), 'ndx');
  assert.equal(switchRulePool({ benchmarkCodes: ['513500'], enabledCodes: ['513650'] }), 'sp500');
  assert.equal(switchRulePool({ premiumClass: { sz159612: 'H', '159655': 'L' } }), 'sp500');
  assert.equal(switchRulePool({}), 'ndx');
  assert.equal(normalizeSwitchPool('SP500'), 'sp500');
  assert.equal(normalizeSwitchPool('x'), 'ndx');
});
