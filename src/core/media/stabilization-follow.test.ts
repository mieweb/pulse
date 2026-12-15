import { expect, it } from '@jest/globals';

import { makeFollowTrack } from './callout-follow';
import { previewPoint, sourcePoint } from './stabilization-camera';
import {
  projectedFollowSamples,
  readStabilizationGeometry,
  stabilizationGeometry,
} from './stabilization-follow';

it('stores a bounded crop path and keeps source PTS precise without tracking diagnostics', () => {
  const frames = Array.from({ length: 36_000 }, (_, i) => ({
    ms: 500 + i * (1001 / 30),
    x: 0.125008 + (i % 2) / 8,
    y: 0.250008,
    w: 1 / 8,
    angle: -0.070008 + i / 1_000_000,
  }));
  const raw = JSON.stringify(stabilizationGeometry(frames, 3840, 2160));
  // Leave room for both copies of a maximum-length Follow track in the Undo receipt.
  expect(raw.length + 2 * 672_000).toBeLessThan(2 * 1024 * 1024 - 75_000);
  const path = readStabilizationGeometry(raw)!;
  expect(path.crops.at(-1)?.ms).toEqual(frames.at(-1)?.ms);
  const point = { x: 0.97, y: 0.02 };
  let maxErrorPx = 0;
  for (const [i, crop] of path.crops.entries()) {
    const source = sourcePoint(point, crop, path.aspect);
    const projected = previewPoint(source, frames[i], path.aspect);
    maxErrorPx = Math.max(
      maxErrorPx,
      Math.hypot((projected.x - point.x) * 3840, (projected.y - point.y) * 2160),
    );
  }
  expect(maxErrorPx).toBeLessThan(0.35);
});

it('updates a held Follow target at crop changes and retains offscreen samples for removal', () => {
  const crop = { x: 0.25, y: 0.25, w: 0.5 };
  const recipe = stabilizationGeometry(
    [
      { ...crop, ms: 300 },
      { ...crop, ms: 325 },
      { ...crop, ms: 450.375, x: 0 },
      { ...crop, ms: 500, x: 0.5 },
      { ...crop, ms: 700, x: 0 },
    ],
    900,
    1600,
  );
  const path = readStabilizationGeometry(JSON.stringify(recipe))!;
  expect(path.crops).toHaveLength(4);
  const follow = makeFollowTrack(
    {
      startMs: 100,
      endMs: 700,
      referenceMs: 110,
      referenceX: 0.375,
      referenceY: 0.5,
      video: { width: 900, height: 1600, rotation: 0 },
    },
    [
      [90, 0.375, 0.5, 1, true],
      [500, 0.25, 0.5, 0.9, true],
    ],
  );
  expect(projectedFollowSamples(follow, path)).toEqual([
    [90, 0.25, 0.5, 1, true],
    [450.375, 0.75, 0.5, 1, true],
    [500, -0.5, 0.5, 0.9, true],
  ]);
  expect(projectedFollowSamples(follow, null)).toEqual([
    [90, 0.375, 0.5, 1, true],
    [500, 0.25, 0.5, 0.9, true],
  ]);
});

it('distinguishes older recipes from an unreadable saved path', () => {
  expect(readStabilizationGeometry('{}')).toBeNull();
  const { cropPath } = stabilizationGeometry([{ ms: 0, x: 0, y: 0, w: 1 }], 1920, 1080);
  for (const invalid of [{ version: 2 }, { frames: '####' }, { w: 0 }, { aspect: -1 }]) {
    expect(() =>
      readStabilizationGeometry(JSON.stringify({ cropPath: { ...cropPath, ...invalid } })),
    ).toThrow(/crop path/);
  }
});
