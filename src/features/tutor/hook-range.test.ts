import { expect, it } from '@jest/globals';
import { adjustHookRange, initialHookRange } from './hook-range';

it('offers the whole opening through ten seconds, and five seconds for a longer beat', () => {
  expect(initialHookRange(4000)).toEqual({ startMs: 0, endMs: 4000 });
  expect(initialHookRange(10000)).toEqual({ startMs: 0, endMs: 10000 });
  expect(initialHookRange(10000.000000000002)).toEqual({ startMs: 0, endMs: 10000.000000000002 });
  expect(initialHookRange(10001)).toEqual({ startMs: 0, endMs: 5000 });
});

it('moves a window and adjusts its length without revealing unused footage', () => {
  const duration = 17770.5;
  const middle = adjustHookRange(initialHookRange(duration), duration, 'start', 5000);
  expect(middle).toEqual({ startMs: 5000, endMs: 10000 });
  const longest = adjustHookRange(middle, duration, 'length', 7000);
  expect(longest).toEqual({ startMs: 5000, endMs: 15000 });
  const last = adjustHookRange(longest, duration, 'start', 5000);
  expect(last).toEqual({ startMs: 7770.5, endMs: 17770.5 });
  expect(adjustHookRange(last, duration, 'start', -10000)).toEqual({ startMs: 0, endMs: 10000 });
  expect(adjustHookRange(middle, duration, 'length', -7000)).toEqual({
    startMs: 5000,
    endMs: 5500,
  });
});

it('defaults to a valid selection when most of the beat is a hold', () => {
  expect(initialHookRange(15000, 12000)).toEqual({ startMs: 0, endMs: 2900 });
});
