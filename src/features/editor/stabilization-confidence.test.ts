import { expect, it } from '@jest/globals';
import { sceneShake } from '@/core/media/stabilization';
import { confidenceBins, frameIndexAt } from './stabilization-confidence';

it('shows a brief loss in its timeline column and holds a sample until the next picture', () => {
  const frames = [
    [0, 0, 0, 0.8, true],
    [210, 0, 0, 0.1, false],
    [215, 0, 0, 0.7, true],
  ] as const;
  expect(confidenceBins(frames, 400, 4)).toEqual([0.8, 0.8, -1, 0.7]);
  expect(frameIndexAt(frames, 214)).toBe(1);
  expect(frameIndexAt(frames, 215)).toBe(2);
});

it('counts lost scene landmarks as zero confidence and requires two locks', () => {
  const point = { x: 0.5, y: 0.5 };
  const tracks = [0.7, 0.8, 0].map((c) => ({ point, frames: [[0, 0.5, 0.5, c, c > 0] as const] }));
  expect(sceneShake(tracks, point)[0].slice(3)).toEqual([0.5, true]);
  expect(sceneShake(tracks.slice(1), point)[0].slice(3)).toEqual([0, false]);
});
