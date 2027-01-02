import { expect, it } from '@jest/globals';

import type { Segment } from '@/db/schema';

import { readPictureLayout, savePictureLayout } from './voiceover-layout';

const segments = ['a', 'b'].map((id) => ({ id, durationMs: 1000 }) as Segment);
const slots = { starts: [0, 980], totalMs: 1970 };

it('keeps source frame durations with the measured cut and accepts earlier layouts without them', () => {
  const legacy = savePictureLayout(segments, slots);
  expect(JSON.parse(legacy)).not.toHaveProperty('frameMs');
  expect(readPictureLayout(segments, legacy)).toStrictEqual(slots);
  const layout = { ...slots, frameMs: [1000 / 30, 1000 / 24] };
  const saved = savePictureLayout(segments, layout);
  expect(readPictureLayout(segments, saved)).toStrictEqual(layout);
  expect(readPictureLayout([...segments].reverse(), saved)).toBeUndefined();
});

it('ignores missing or invalid source frame durations without losing measured slot boundaries', () => {
  const legacy = savePictureLayout(segments, slots);
  for (const frameMs of [[20], [20, 30, 40], [NaN, 35], [20, Infinity], [0, 35], [20, -1]]) {
    expect(savePictureLayout(segments, { ...slots, frameMs })).toBe(legacy);
  }
  for (const frameMs of ['bad', [20], [20, 30, 40], [0, 35], [20, -1], ['40', 20], [20, null]]) {
    const bad = JSON.stringify({ ...JSON.parse(legacy), frameMs });
    expect(readPictureLayout(segments, bad)).toStrictEqual(slots);
  }
});
