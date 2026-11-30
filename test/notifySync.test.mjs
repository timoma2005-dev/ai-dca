import { test } from 'node:test';
import assert from 'node:assert/strict';

// localStorage 内存 shim —— 在导入业务模块前 install。
function installStorage(seed = {}) {
  const memory = new Map(Object.entries(seed));
  const storage = {
    getItem(k) { return memory.has(k) ? memory.get(k) : null; },
    setItem(k, v) { memory.set(k, String(v)); },
    removeItem(k) { memory.delete(k); },
    clear() { memory.clear(); }
  };
  globalThis.window = {
    localStorage: storage,
    addEventListener() {},
    removeEventListener() {}
  };
  return memory;
}

async function freshImport() {
  // 因为各业务模块都是顶层 import 一次性 evaluate，本测试用 cache-bust 让每个 case 拿到全新实例
  return await import(`../src/app/notifySync.js?cb=${Date.now()}${Math.random()}`);
}

test('buildNotifySyncPayload: 空 localStorage 仍返回 plans/dca/sellPlans/positionDigest/vix/syncedAt 顶层键', async () => {
  installStorage();
  const mod = await freshImport();
  const payload = mod.buildNotifySyncPayload();
  assert.ok(payload && typeof payload === 'object');
  for (const key of ['plans', 'dca', 'dcaList', 'sellPlans', 'positionDigest', 'syncedAt']) {
    assert.ok(Object.prototype.hasOwnProperty.call(payload, key), `payload 缺少 ${key}`);
  }
  assert.ok('vix' in payload, 'payload 缺少 vix');
  assert.deepEqual(payload.sellPlans, []);
  assert.equal(payload.positionDigest, null);
  assert.equal(payload.vix, null);
  assert.equal(payload.dca, null);
  assert.deepEqual(payload.dcaList, []);
  assert.ok(typeof payload.syncedAt === 'string' && payload.syncedAt.length > 0);
});

test('buildNotifySyncPayload: 交易计划 / 定投 / 卖出计划已下线，本机存的也不再上传', async () => {
  installStorage({
    aiDcaDcaStore: JSON.stringify({
      source: 'react-dca-store',
      version: 1,
      activeDcaId: 'dca-spy-monthly',
      plans: [{ id: 'dca-spy-monthly', name: 'SPY 每月定投', symbol: 'SPY', frequency: '每月', executionDay: 8, recurringInvestment: 500, isConfigured: true }]
    }),
    aiDcaSellPlanStore: JSON.stringify([{ id: 'sp-1', name: 'NVDA 减仓', symbol: 'NVDA', holdingCost: 100, holdingShares: 50, gainTriggers: [15], sellRatios: [1] }])
  });
  const mod = await freshImport();
  const payload = mod.buildNotifySyncPayload();
  assert.deepEqual(payload.plans, []);
  assert.equal(payload.dca, null);
  assert.deepEqual(payload.dcaList, []);
  assert.deepEqual(payload.sellPlans, []);
});

test('buildNotifySyncPayload: vix 取自 aiDcaVixState 并加 level/thresholds', async () => {
  installStorage({
    aiDcaVixState: JSON.stringify({ value: 32.5, cachedAt: '2026-05-18T12:00:00.000Z' })
  });
  const mod = await freshImport();
  const payload = mod.buildNotifySyncPayload();
  assert.ok(payload.vix, 'vix 不应为 null');
  assert.equal(payload.vix.value, 32.5);
  assert.equal(payload.vix.level, 'buyIndex');
  assert.equal(payload.vix.cachedAt, '2026-05-18T12:00:00.000Z');
  assert.equal(payload.vix.thresholds.watch, 25);
  assert.equal(payload.vix.thresholds.heavyBuy, 50);
});

test('buildNotifySyncPayload: positionDigest 在无持仓和现金时为 null', async () => {
  installStorage();
  const mod = await freshImport();
  const payload = mod.buildNotifySyncPayload();
  assert.equal(payload.positionDigest, null);
});

test('buildNotifySyncPayload: positionDigest 使用持仓市值和现金设置生成 v2 摘要', async () => {
  installStorage({
    aiDcaFundHoldingsLedger: JSON.stringify({
      source: 'react-fund-holdings-ledger',
      version: 2,
      transactions: [{
        id: 'buy-513100',
        code: '513100',
        name: '纳指ETF',
        kind: 'exchange',
        type: 'BUY',
        date: '2026-05-20',
        price: 100,
        shares: 70
      }],
      snapshotsByCode: {
        513100: {
          code: '513100',
          name: '纳指ETF',
          latestNav: 100,
          latestNavDate: '2026-05-29',
          previousNav: 99,
          previousNavDate: '2026-05-28'
        }
      },
      switchChains: []
    }),
    aiDcaAccountAllocationSettings: JSON.stringify({
      source: 'react-account-allocation-settings',
      version: 1,
      cashAmount: 3000,
      targetInvestmentPct: 70,
      targetCashPct: 30,
      rebalanceThresholdPct: 5,
      notifyEnabled: true
    })
  });
  const mod = await freshImport();
  const payload = mod.buildNotifySyncPayload();
  assert.equal(payload.positionDigest.version, 2);
  assert.equal(payload.positionDigest.investmentValue, 7000);
  assert.equal(payload.positionDigest.cashValue, 3000);
  assert.equal(payload.positionDigest.investmentPct, 70);
  assert.equal(payload.positionDigest.cashPct, 30);
  assert.equal(payload.positionDigest.rebalanceNeeded, false);
});

test('mergeNotifyStatusIntoClientConfig: 刷新后用云端 Server酱³ 状态恢复 UID', async () => {
  const memory = installStorage({
    aiDcaNotifyClientConfig: JSON.stringify({
      barkDeviceKey: '',
      serverChan3Uid: '',
      serverChan3SendKey: '',
      notifyClientId: 'web:client-1',
      notifyClientLabel: 'Web 控制台',
      notifyClientSecret: 'secret-1'
    })
  });
  const mod = await freshImport();

  const merged = mod.mergeNotifyStatusIntoClientConfig({
    configured: {
      serverChan3: true
    },
    setup: {
      clientId: 'web:client-1',
      clientLabel: 'Web 控制台',
      serverChan3: {
        uid: 'uid-123',
        sendKeyMasked: 'sendke...abcd',
        configured: true
      }
    }
  });

  assert.equal(merged.serverChan3Uid, 'uid-123');
  assert.equal(merged.serverChan3SendKey, '');

  const stored = JSON.parse(memory.get('aiDcaNotifyClientConfig'));
  assert.equal(stored.serverChan3Uid, 'uid-123');
  assert.equal(stored.serverChan3SendKey, '');
  assert.equal(stored.notifyClientId, 'web:client-1');
  assert.equal(stored.notifyClientSecret, 'secret-1');
});
