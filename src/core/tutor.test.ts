import { expect, it } from '@jest/globals';
import type { Segment } from '@/db/schema';
import { beatWarning, evaluateCut, tutorFormat, hookRangeError } from './tutor';

function beat(durationMs: number, isHook = false): Segment {
  return { durationMs, isHook } as Segment;
}

it.each([
  [4999, null],
  [5000, 'review'],
  [5001, 'review'],
  [9999, 'review'],
  [10000, 'review'],
  [10001, 'long'],
])('rates a %i ms take independently of the project timer', (ms, expected) => {
  expect(beatWarning(ms)).toBe(expected);
});

it('gives instructional steps more room without changing hook eligibility', () => {
  expect(beatWarning(7999, 'how-to')).toBeNull();
  expect(beatWarning(8000, 'how-to')).toBe('review');
  expect(beatWarning(15000, 'how-to')).toBe('review');
  expect(beatWarning(15001, 'how-to')).toBe('long');
  expect(tutorFormat('missing')).toBe('general');
  expect(tutorFormat('pull-request')).toBe('pull-request');
});

it('gates only cuts over twenty seconds without a designated first playable beat', () => {
  for (const ms of [19999, 20000, 20001]) {
    expect(evaluateCut([beat(ms)]).needsHook).toBe(ms > 20000);
  }
  expect(evaluateCut([beat(6000), beat(3000, true), beat(12000)]).needsHook).toBe(true);
  expect(evaluateCut([beat(0), beat(10000, true), beat(14000)]).needsHook).toBe(false);
  expect(evaluateCut([beat(0, true), beat(21000)])).toMatchObject({
    openingHook: null,
    needsHook: true,
  });
  expect(evaluateCut([beat(4000), beat(40000)]).needsHook).toBe(true);
});

it('accepts a long opening beat intact while limiting picker excerpts to ten seconds', () => {
  const hook = beat(24000, true);
  expect(evaluateCut([beat(0), hook])).toMatchObject({ openingHook: hook, needsHook: false });
  expect(hookRangeError(hook)).toBeNull();
  expect(hookRangeError(hook, { startMs: 0, endMs: hook.durationMs })).toMatch(/10 seconds/);
});

it('ignores arithmetic noise at ten and twenty seconds but counts real fractional milliseconds', () => {
  const hook = beat(10000.000000000002, true);
  expect(beatWarning(hook.durationMs)).toBe('review');
  expect(hookRangeError(hook, { startMs: 0, endMs: hook.durationMs })).toBeNull();
  expect(evaluateCut([hook, beat(14000)]).openingHook).toBe(hook);
  expect(evaluateCut([beat(20000.000000000004)]).needsHook).toBe(false);
  expect(evaluateCut([beat(20000.001)]).needsHook).toBe(true);
  expect(evaluateCut([beat(10000.001, true), beat(14000)]).needsHook).toBe(false);
  expect(hookRangeError(beat(11000), { startMs: 0, endMs: 10000.001 })).toMatch(/10 seconds/);
});

it('uses the exported window, speed and final hold, even when editedDurationMs is stale', () => {
  const trimmed = {
    ...beat(48000),
    editedDurationMs: 32000,
    editState: JSON.stringify({
      startMs: 1000,
      endMs: 35000,
      speed: 2,
      rotation: 0,
      flipped: false,
      muted: false,
      crop: null,
    }),
  };
  expect(evaluateCut([beat(3000), trimmed])).toMatchObject({ durationMs: 20000, needsHook: false });
  expect(evaluateCut([beat(3000), { ...trimmed, holdEndMs: 1 }])).toMatchObject({
    durationMs: 20001,
    needsHook: true,
  });
});

it('refuses an excerpt that would leave an unplayable fragment at either edge', () => {
  const clip = beat(10001);
  expect(hookRangeError(clip, { startMs: 0, endMs: 10000 })).toMatch(/Adjust Start/);
  expect(hookRangeError(clip, { startMs: 1, endMs: 10001 })).toMatch(/Adjust Start/);
  expect(hookRangeError(clip, { startMs: 0, endMs: 9500 })).toBeNull();
});

it('keeps a held ending attached to its last picture in both the picker and the writer', () => {
  const still = { ...beat(4000), holdEndMs: 1000 };
  expect(hookRangeError(still, { startMs: 3000, endMs: 4500 })).toMatch(/frozen/);
  expect(hookRangeError(still, { startMs: 3000, endMs: 5000 })).toBeNull();
  expect(hookRangeError(still, { startMs: 4000, endMs: 5000 })).toMatch(/frozen/);
});
