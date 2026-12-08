import { expect, it } from '@jest/globals';
import {
  followLockEndMs,
  followSamples,
  makeFollowTrack,
  sliceFollowTrack,
  validFollowTrack,
  type FollowSample,
} from './callout-follow';
import { calloutReviewEnd, copyCallouts, readCalloutData, type CalloutData } from './callout';

const meta = {
  startMs: 100,
  endMs: 800,
  referenceMs: 123,
  referenceX: 0.3,
  referenceY: 0.4,
  video: { width: 320, height: 240, rotation: 0 },
};
const samples: FollowSample[] = [
  [0, 0.3, 0.4, 1, true],
  [143.55, 0.3, 0.4, 1, true],
  [255.51, 0.4, 0.4, 0.93, true],
  [412, 0.8, 0.2, 0.3, false],
  [633, 0.9, 0.3, 0.18, false],
];
const staticData = { id: '1', type: 'arrow', x: 0.15, y: 0.85, startMs: 0, endMs: 500 };

it('round trips fractional PTS, confidence and the last reliable point through project JSON', () => {
  const track = makeFollowTrack(meta, samples);
  const expected = [
    samples[0],
    samples[2],
    [412, 0.4, 0.4, 0.3, false],
    [633, 0.4, 0.4, 0.18, false],
  ];
  expect(followSamples(track)).toEqual(expected);
  const [reopened] = readCalloutData(JSON.stringify([{ ...staticData, follow: track }]));
  expect(followSamples(reopened.follow!)).toEqual(expected);
  expect(validFollowTrack(track)).toBe(true);
  expect(readCalloutData(JSON.stringify([staticData]))).toEqual([staticData]);
});

it('ends at the first PTS of the final loss within the half-open range, including a held in-point', () => {
  const track = makeFollowTrack(meta, [
    [80, 0.3, 0.4, 1, true],
    [180.125, 0.3, 0.4, 0, false],
    [240, 0.3, 0.4, 0.2, false],
    [420, 0.4, 0.4, 1, true],
    [560.375, 0.4, 0.4, 0.2, false],
    [690, 0.4, 0.4, 0.1, false],
  ]);
  expect(followLockEndMs(track, 100, 800)).toBe(560.375);
  expect(followLockEndMs(track, 100, 420)).toBe(180.125);
  expect(followLockEndMs(track, 100, 420.001)).toBe(420.001);
  expect(followLockEndMs(track, 200, 410)).toBe(200);
  expect(followLockEndMs(track, 210, 500)).toBe(500);
  expect(followLockEndMs(track, 430, 500)).toBe(500);
});

it('clips the saved analysis independently of the mark and omits duplicate repair chips after a split', () => {
  const track = makeFollowTrack(meta, samples);
  const mark: CalloutData = {
    ...staticData,
    type: 'arrow',
    startMs: 100,
    endMs: 412,
    endMode: 'automatic',
    follow: track,
  };
  const cut = (c: CalloutData, startMs: number, endMs: number) =>
    readCalloutData(
      copyCallouts({ id: 'source', callouts: JSON.stringify([c]) }, null, { startMs, endMs }),
    );
  expect(calloutReviewEnd(mark)).toBe(800);
  expect(cut(mark, 250, 700)[0]).toMatchObject({
    startMs: 250,
    endMs: 412,
    follow: { startMs: 250, endMs: 700 },
  });
  expect(cut(mark, 412, 800)).toEqual([]);
  const older = { ...mark, endMs: 800, endMode: undefined };
  const row = { id: 'source', callouts: JSON.stringify([older]) };
  const copied = readCalloutData(copyCallouts(row, () => 'copy'));
  expect(copied[0]).toMatchObject({
    id: 'copy',
    endMs: 412,
    endMode: 'automatic',
    follow: { endMs: 800 },
  });
  expect(readCalloutData(row.callouts)[0]).toEqual(older);
  const lost = { ...mark, endMs: 800, follow: makeFollowTrack(meta, [[80, 0.3, 0.4, 0, false]]) };
  expect(cut(lost, 0, 500)[0]).toMatchObject({ startMs: 100, endMs: 500 });
  expect(cut(lost, 500, 800)).toEqual([]);
  // An untraceable custom end (older rows) survives a cut inside its lost tail.
  const manual = { ...mark, endMs: 730, endMode: undefined };
  expect(calloutReviewEnd(manual)).toBe(730);
  expect(cut(manual, 500, 800)[0]).toMatchObject({
    startMs: 500,
    endMs: 730,
    endMode: 'manual',
    follow: { endMs: 800 },
  });
});

it('retains the first loss PTS and the held confidence across nested serialized slices', () => {
  const track = makeFollowTrack(meta, [
    [80, 0.3, 0.4, 1, true],
    [125.5, 0.3, 0.4, 0.3, false],
    [200.25, 0.3, 0.4, 0.2, false],
    [360, 0.3, 0.4, 0.1, false],
    [440, 0.3, 0.4, 0.05, false],
    [600, 0.7, 0.2, 0.9, true],
  ]);
  const sliced = [250, 400, 500].reduce(
    (f, start) => sliceFollowTrack(JSON.parse(JSON.stringify(f)), start, 750),
    track,
  );
  expect(followSamples(sliced)).toEqual([
    [125.5, 0.3, 0.4, 0.3, false],
    [440, 0.3, 0.4, 0.05, false],
    [600, 0.7, 0.2, 0.9, true],
  ]);
  expect(sliced).toEqual(sliceFollowTrack(track, 500, 750));
  expect(followSamples(sliceFollowTrack(sliced, 600, 750))).toEqual([[600, 0.7, 0.2, 0.9, true]]);
});

it('rejects malformed native results and corrupted saved tracks', () => {
  const invalid: FollowSample[][] = [
    [],
    [samples[1], samples[0]],
    [[0, -0.1, 0.4, 1, true]],
    [[0, 0.3, 0.4, 1.1, false]],
  ];
  for (const rows of invalid) expect(() => makeFollowTrack(meta, rows)).toThrow();
  const track = makeFollowTrack(meta, samples);
  expect(validFollowTrack({ ...track, video: { ...meta.video, rotation: null } })).toBe(false);
  for (const serialized of [
    '',
    '####',
    track.samples.slice(4),
    [],
    track.samples.replace(/^./, '!'),
  ]) {
    expect(() =>
      readCalloutData(
        JSON.stringify([{ ...staticData, follow: { ...track, samples: serialized } }]),
      ),
    ).toThrow();
  }
});

it('bounds a maximum-length continuously moving path in saved history', () => {
  const frames = Array.from({ length: 36_000 }, (_, i): FollowSample => [
    (i * 1001) / 30,
    (i % 320) / 320,
    0.3,
    0.999,
    true,
  ]);
  const track = makeFollowTrack({ ...meta, startMs: 0, endMs: 1_202_000 }, frames);
  expect(track.samples.length).toBe(672_000);
  expect(followSamples(JSON.parse(JSON.stringify(track)))).toHaveLength(frames.length);
  expect(() => makeFollowTrack(meta, [...frames, frames[0]])).toThrow();
});
