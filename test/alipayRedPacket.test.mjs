import test from 'node:test';
import assert from 'node:assert/strict';
import { canShowAlipayRedPacket, markAlipayRedPacketShown, localDayKey } from '../src/app/alipayRedPacket.js';

function memoryStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

test('red packet popup shows at most once per local day', () => {
  const storage = memoryStorage();
  const day1 = new Date(2026, 11, 28, 10).getTime();
  assert.equal(canShowAlipayRedPacket({ storage, now: day1 }), true);
  markAlipayRedPacketShown('show', { storage, now: day1 });
  assert.equal(canShowAlipayRedPacket({ storage, now: day1 + 3600e3 }), false);
  assert.equal(canShowAlipayRedPacket({ storage, now: new Date(2026, 11, 29, 0, 1).getTime() }), true);
  assert.equal(localDayKey(day1), '2026-12-28');
});

test('broken storage still allows showing', () => {
  const storage = { getItem: () => '{bad', setItem: () => { throw new Error('x'); } };
  assert.equal(canShowAlipayRedPacket({ storage }), true);
  assert.doesNotThrow(() => markAlipayRedPacketShown('show', { storage }));
});
