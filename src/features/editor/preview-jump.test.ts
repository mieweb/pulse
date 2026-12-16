import { describe, expect, it } from '@jest/globals';

import {
  JUMP_HALF_HEIGHT,
  JUMP_ROW_HEIGHT,
  jumpAt,
  jumpCenter,
  jumpFeedback,
  jumpTarget,
  type Jump,
} from './preview-jump';

const forward: Jump = { direction: 1, step: 10 };
const back: Jump = { direction: -1, step: 10 };
const first = jumpFeedback(forward, 10_000, 340, 0, null);
const layout = { starts: [0, 14_000, 26_000, 43_000], totalMs: 60_000 };

describe('full-screen jump regions', () => {
  it('uses a ten-second first tap anywhere on either side, keeping the center for Play', () => {
    for (const y of [20, 292, 340, 388, 530]) {
      expect(jumpAt(10, y, 375, null)).toEqual(back);
      expect(jumpAt(187, y, 375, null)).toBeNull();
      expect(jumpAt(333, y, 375, null)).toEqual(forward);
    }
  });

  it('reveals beat, ten and five on both sides without changing the center', () => {
    for (const direction of [-1, 1]) {
      const x = direction > 0 ? 305 : 70;
      expect(jumpAt(x, 292, 375, first)).toEqual({ direction, step: 'beat' });
      expect(jumpAt(x, 340, 375, first)).toEqual({ direction, step: 10 });
      expect(jumpAt(x, 388, 375, first)).toEqual({ direction, step: 5 });
      expect(jumpAt(x, 435, 375, first)).toEqual({ direction, step: 10 });
      expect(jumpAt(187, 388, 375, first)).toBeNull();
    }
  });

  it('keeps blank space outside the arrow columns on ten even on wide screens', () => {
    expect(jumpAt(5, 292, 375, first)).toEqual(back);
    expect(jumpAt(870, 388, 1200, first)).toEqual(forward);
    expect(jumpAt(1000, 388, 1200, first)).toEqual({ direction: 1, step: 5 });
  });

  it('keeps repeat taps on ten at every height while clearing the cutout and scrubber', () => {
    expect(JUMP_ROW_HEIGHT).toBeGreaterThanOrEqual(44);
    for (let y = 0; y < 560; y++) {
      const center = jumpCenter(y, 55, 550);
      expect(center - JUMP_HALF_HEIGHT).toBeGreaterThanOrEqual(55);
      expect(center + JUMP_HALF_HEIGHT).toBeLessThanOrEqual(550);
      expect(jumpAt(290, y, 375, { ...first, y: center })).toEqual(forward);
    }
  });
});

describe('jump feedback', () => {
  it('renews the one-second window on each tap and sums five and ten together', () => {
    const two = jumpFeedback(forward, 10_000, 340, 980, first);
    expect(two.amount).toBe(20);
    const three = jumpFeedback(forward, 10_000, 340, 1950, two);
    expect(three.amount).toBe(30);
    const plusFive = jumpFeedback({ direction: 1, step: 5 }, 5000, 340, 2000, three);
    expect(plusFive.amount).toBe(35);
    expect(jumpFeedback(forward, 10_000, 340, 3000, plusFive).amount).toBe(10);
  });

  it('only adds the distance left at an endpoint and skips stationary beat taps', () => {
    const last = jumpFeedback(forward, 1250, 340, 250, first);
    expect(last.amount).toBe(11.25);
    expect(jumpFeedback(forward, 0, 340, 400, last).amount).toBe(11.25);
    expect(jumpFeedback({ direction: 1, step: 'beat' }, 0, 340, 500, last).amount).toBe(0);
  });

  it('starts a fresh total when direction or unit changes', () => {
    const reverse = jumpFeedback(back, 10_000, 340, 200, first);
    expect(reverse).toMatchObject({ amount: 10, direction: -1 });
    expect(jumpFeedback(back, 10_000, 340, 250, reverse).amount).toBe(20);
    const beat: Jump = { direction: -1, step: 'beat' };
    const oneBeat = jumpFeedback(beat, 14_000, 340, 400, reverse);
    expect(oneBeat.amount).toBe(1);
    expect(jumpFeedback(beat, 14_000, 340, 600, oneBeat).amount).toBe(2);
    expect(jumpFeedback(back, 10_000, 340, 700, oneBeat).amount).toBe(10);
  });
});

describe('jump targets on the edited timeline', () => {
  it('seeks exact seconds even beside a cut and clamps to both ends', () => {
    expect(jumpTarget(forward, 3999, layout)).toBe(13_999);
    expect(jumpTarget({ direction: -1, step: 5 }, 20_500, layout)).toBe(15_500);
    expect(jumpTarget(back, 4000, layout)).toBe(0);
    expect(jumpTarget(forward, 59_000, layout)).toBe(60_000);
  });

  it('jumps to adjacent beat starts from within beats, at cuts, and at the end', () => {
    const next = (ms: number) => jumpTarget({ direction: 1, step: 'beat' }, ms, layout);
    const previous = (ms: number) => jumpTarget({ direction: -1, step: 'beat' }, ms, layout);
    expect(next(10_000)).toBe(14_000);
    expect(next(14_000)).toBe(26_000);
    expect(previous(31_000)).toBe(14_000);
    expect(previous(26_000)).toBe(14_000);
    expect(previous(0)).toBe(0);
    expect(next(45_000)).toBe(60_000);
    expect(previous(60_000)).toBe(43_000);
  });
});
