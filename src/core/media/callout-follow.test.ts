import { expect, it } from '@jest/globals';
import {
  followSamples,
  makeFollowTrack,
  validFollowTrack,
  type FollowSample,
} from './callout-follow';
import { readCalloutData } from './callout';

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
