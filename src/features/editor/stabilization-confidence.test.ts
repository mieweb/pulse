import { expect, it } from '@jest/globals';
import { sceneShake, stabilizationCrops } from '@/core/media/stabilization';
import { confidenceBins, frameIndexAt, stabilizationWindow } from './stabilization-confidence';

it('shows a brief loss in its timeline column and holds a sample until the next picture', () => {
  const frames = [
    [0, 0, 0, 0.8, true],
    [210, 0, 0, 0.1, false],
    [215, 0, 0, 0.7, true],
  ] as const;
  expect(confidenceBins(frames, { startMs: 0, endMs: 400 }, 4)).toEqual([0.8, 0.8, -1, 0.7]);
  expect(frameIndexAt(frames, 214)).toBe(1);
  expect(frameIndexAt(frames, 215)).toBe(2);
});

it('tracks only a two-second split in a long recording and keeps the held picture on the source clock', () => {
  const clip = { startMs: 1_500_010, endMs: 1_502_010, speed: 2 };
  const window = stabilizationWindow(clip, 3_600_000, 1_501_000);
  expect(window).toEqual({ startMs: 1_500_010, endMs: 1_502_010, referenceMs: 1_501_000 });
  const frames = [
    [1_500_000, 0.4, 0.6, 0.8, true],
    [1_501_010, 0.4, 0.6, 0.7, true],
  ] as const;
  expect(stabilizationCrops(frames, { x: 0.4, y: 0.6 }, 1).map((crop) => crop.ms)).toEqual([
    1_500_000, 1_501_010,
  ]);
  expect(confidenceBins(frames, window, 4)).toEqual([0.8, 0.8, 0.7, 0.7]);
  // A saved, whole-recording track still shows just the selected beat's confidence.
  const stamp = [[0, 0, 0, 0, false], ...frames, [clip.endMs, 0, 0, 0, false]] as const;
  expect(confidenceBins(stamp, window, 4)).toEqual([0.8, 0.8, 0.7, 0.7]);
});

it('keeps saved references inside the current trim and the probed video duration', () => {
  const clip = { startMs: 5_000, endMs: 9_000 };
  expect(stabilizationWindow(clip, 8_000, 1_000)).toEqual({
    startMs: 5_000,
    endMs: 8_000,
    referenceMs: 5_000,
  });
  expect(stabilizationWindow(clip, 10_000, 9_500).referenceMs).toBe(8_999);
  expect(() => stabilizationWindow(clip, 4_000, 0)).toThrow(/outside the video/);
});

it('counts lost scene landmarks as zero confidence and requires two locks', () => {
  const point = { x: 0.5, y: 0.5 };
  const tracks = [0.7, 0.8, 0].map((c) => ({ point, frames: [[0, 0.5, 0.5, c, c > 0] as const] }));
  expect(sceneShake(tracks, point)[0].slice(3)).toEqual([0.5, true]);
  expect(sceneShake(tracks.slice(1), point)[0].slice(3)).toEqual([0, false]);
});
