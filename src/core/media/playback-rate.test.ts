import { expect, it } from '@jest/globals';

import {
  normalizePlaybackRate,
  parsePlaybackRate,
  PLAYBACK_RATES,
  playbackRateNumber,
} from './playback-rate';

it('offers the complete ascending set of playback speeds', () => {
  expect(PLAYBACK_RATES).toEqual([0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]);
});

it('accepts every supported custom value as prefilled in the current locale', () => {
  for (let n = 50; n <= 300; n++) {
    expect(parsePlaybackRate(playbackRateNumber(n / 100))).toBe(n / 100);
  }
});

it.each<[string, number]>([
  ['.5', 0.5],
  [' 1,23 ', 1.23],
  ['١٫٧٥', 1.75],
  ['2.50', 2.5],
  ['3', 3],
])('parses a decimal keyboard rate %s', (input, value) => {
  expect(parsePlaybackRate(input)).toBe(value);
});

it.each(['', '.', '0.49', '3.1', '-2', '2.001', '1e0', '2x', '2,5.2'])('rejects %s', (input) => {
  expect(parsePlaybackRate(input)).toBeNull();
});

it('normalizes float values received from a native player to hundredths', () => {
  expect(normalizePlaybackRate(Math.fround(1.37))).toBe(1.37);
  expect(normalizePlaybackRate(Number.NaN)).toBeNull();
  expect(normalizePlaybackRate(Infinity)).toBeNull();
});
