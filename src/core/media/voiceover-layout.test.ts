import { expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';

import { readPictureLayout, savePictureLayout, titleCardLayout } from './voiceover-layout';

const segments = ['a', 'b'].map(
  (id) => ({ id, originalFilename: id + '.mp4', durationMs: 1000 }) as Segment,
);
const slots = { starts: [0, 980], totalMs: 1970 };

it.each(['ios', 'android'])('keeps the last displayed frame of a 250 ms trim on %s', async (os) => {
  let media!: typeof import('./voiceover-layout');
  jest.isolateModules(() => {
    jest.doMock('@/utils/engine-rounding', () => ({ WHOLE_MS_BEFORE_FRAME: os === 'ios' }));
    media = jest.requireActual('./voiceover-layout');
  });
  const editState = JSON.stringify({
    startMs: 0,
    endMs: 250,
    rotation: 0,
    flipped: false,
    crop: null,
    muted: false,
    speed: 1,
  });
  const clips = [{ ...segments[0], editState }, segments[1]];
  const layout = await media.titleCardLayout(clips, null, async () => 1000 / 30);
  expect(layout.starts).toEqual([0, 266]);
  const fromHalf = media.titleCardWindow({ inMs: 250, outMs: 1000, speed: 1 }, 1000, 1000 / 30);
  expect(fromHalf).toEqual({ originMs: 266.667, sourceEndMs: 1000, motionMs: 733 });
  // Native iOS backs off by one frame duration, Android by one frame index.
  const tail = media.titleCardWindow({ inMs: 985, outMs: 990, speed: 1 }, 990, 1000 / 30);
  expect(tail).toEqual(
    os === 'ios'
      ? { originMs: 956.667, sourceEndMs: 990, motionMs: 33 }
      : { originMs: 966.667, sourceEndMs: 990, motionMs: 23 },
  );
  if (os === 'android') {
    // MergePlan truncates both timestamps to µs before applying slow motion.
    expect(
      media.titleCardWindow({ inMs: 33, outMs: 16116, speed: 0.25 }, 20000, 1000 / 29.97).motionMs,
    ).toBe(64331);
  }
});

it('moves measured slots with their clips without reusing the old narration layout', async () => {
  const saved = savePictureLayout(segments, { ...slots, frameMs: [40, 50] });
  const probe = jest.fn(async () => 10);
  const reversed = [...segments].reverse();
  expect(readPictureLayout(reversed, saved)).toBeUndefined();
  expect(await titleCardLayout(reversed, saved, probe)).toEqual({
    starts: [0, 990],
    totalMs: 1970,
    frameMs: [50, 40],
  });
  expect(probe).not.toHaveBeenCalled();
});

it('snaps full-source ends before placing a later title frame and caps them at the media end', async () => {
  const clips = [
    { ...segments[0], durationMs: 510 },
    { ...segments[1], durationMs: 522 },
  ];
  const probe = jest.fn(async (_file: string) => 1000 / 30);
  // The first end snaps down to frame 15. Frame 16 on the second clip exceeds its duration.
  expect(await titleCardLayout(clips, null, probe)).toEqual({
    starts: [0, 500],
    totalMs: 1022,
    frameMs: [1000 / 30, 1000 / 30],
  });
  expect(probe.mock.calls).toEqual([['a.mp4'], ['b.mp4']]);
});

it('snaps transferred trims before applying speed, whole milliseconds and a final hold', async () => {
  const trimmed = {
    ...segments[0],
    originalFilename: 'a.mp4',
    editState: JSON.stringify({
      startMs: 110,
      endMs: 944,
      speed: 2,
      rotation: 0,
      flipped: false,
      crop: null,
      muted: false,
    }),
    holdEndMs: 250,
  };
  const clips = [trimmed, segments[1]];
  const probe = jest.fn(async (_file: string) => 1000 / 30);
  // From frame 3 through 27, 25 frames at 2x take 416 whole ms before the hold.
  expect(await titleCardLayout(clips, undefined, probe)).toMatchObject({
    starts: [0, 666],
    totalMs: 1666,
  });
  expect(probe.mock.calls).toEqual([['a.mp4'], ['b.mp4']]);
  const legacy = savePictureLayout(clips, slots);
  expect(await titleCardLayout(clips, legacy, probe)).toEqual({
    ...slots,
    frameMs: [1000 / 30, 0],
  });
});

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
