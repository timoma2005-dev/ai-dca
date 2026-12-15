import test from 'node:test';
import assert from 'node:assert/strict';
import { TIP_NUDGE_CLICK_SNOOZE_MS, TIP_NUDGE_DISMISS_SNOOZE_MS, TIP_NUDGE_KEY, canShowTipNudge, snoozeTipNudge } from '../src/app/tipNudge.js';

function fakeStorage() {
  const map = new Map();
  return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, String(v)) };
}

test('tip nudge: shown by default, snoozed 14 days after dismiss and 60 days after click', () => {
  const storage = fakeStorage();
  const now = Date.parse('2026-12-15T04:00:00Z');
  assert.equal(canShowTipNudge({ storage, now }), true);
  snoozeTipNudge('dismiss', { storage, now });
  assert.equal(canShowTipNudge({ storage, now: now + TIP_NUDGE_DISMISS_SNOOZE_MS - 1 }), false);
  assert.equal(canShowTipNudge({ storage, now: now + TIP_NUDGE_DISMISS_SNOOZE_MS }), true);
  snoozeTipNudge('click', { storage, now });
  assert.equal(canShowTipNudge({ storage, now: now + TIP_NUDGE_DISMISS_SNOOZE_MS }), false);
  assert.equal(canShowTipNudge({ storage, now: now + TIP_NUDGE_CLICK_SNOOZE_MS }), true);
});

test('tip nudge: broken storage value does not block the nudge', () => {
  const storage = fakeStorage();
  storage.setItem(TIP_NUDGE_KEY, '{oops');
  assert.equal(canShowTipNudge({ storage }), true);
});
