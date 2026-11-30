import test from 'node:test';
import assert from 'node:assert/strict';

import { compileNotifyRules } from '../src/rules.js';

function basePayload() {
  return {
    plans: [
      {
        id: 'plan-1',
        symbol: '159655',
        name: '电池ETF计划',
        totalBudget: 10000,
        isConfigured: true,
      },
    ],
    dcaList: [
      {
        id: 'dca-1',
        symbol: '159655',
        name: '电池ETF定投',
        frequency: '每月',
        executionDay: 10,
        isConfigured: true,
      },
    ],
  };
}

test('交易计划 / 定投已下线：无论 notify 开关如何都不再编译', () => {
  for (const enabled of [undefined, true, false]) {
    const payload = basePayload();
    if (enabled !== undefined) {
      payload.plans[0].notify = { enabled };
      payload.dcaList[0].notify = { enabled };
    }
    const compiled = compileNotifyRules(payload);
    assert.equal(compiled.planRules.length, 0);
    assert.equal(compiled.dcaRules.length, 0);
  }
});
