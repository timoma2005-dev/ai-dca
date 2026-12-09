import test from 'node:test';
import assert from 'node:assert/strict';
import { foldOpen } from '../src/pages/rotator/fold.js';

const at = (s) => Date.parse(`${s}+08:00`) / 1000;

test('open-dip card is expanded 9:15–11:30 on weekdays', () => {
  assert.equal(foldOpen('open', at('2026-12-09T09:14:00')), false);
  assert.equal(foldOpen('open', at('2026-12-09T10:25:00')), true);
  assert.equal(foldOpen('open', at('2026-12-09T11:30:00')), false);
  assert.equal(foldOpen('open', at('2026-12-12T10:25:00')), false);
});

test('close card is expanded 14:30–15:30', () => {
  assert.equal(foldOpen('close', at('2026-12-09T14:29:00')), false);
  assert.equal(foldOpen('close', at('2026-12-09T15:10:00')), true);
  assert.equal(foldOpen('close', at('2026-12-09T19:00:00')), false);
});

test('weekly card is expanded only Friday 13:00–15:00', () => {
  assert.equal(foldOpen('weekly', at('2026-12-11T14:00:00')), true);
  assert.equal(foldOpen('weekly', at('2026-12-10T14:00:00')), false);
  assert.equal(foldOpen('weekly', at('2026-12-11T15:00:00')), false);
});
