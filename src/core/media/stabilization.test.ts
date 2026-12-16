import { expect, it } from '@jest/globals';
import type { ReferenceTrackingFrame } from '../../../modules/pulse-callout-detector';
import { cameraCrops, previewPoint } from './stabilization-camera';
import { sceneShake, stabilizationCrops } from './stabilization';

const anchor = { x: 0.35, y: 0.45 };
const track = [
  [0, 0.35, 0.45, 1, true],
  [50, 0.4, 0.4, 0.95, true],
  [100, 0.1, 0.9, 0, false],
] as const;

it('keeps the chosen off-center point in place, holds through loss and uses one crop size', () => {
  const crops = stabilizationCrops(track, anchor, 1);
  for (const i of [0, 1]) {
    expect((track[i][1] - crops[i].x) / crops[i].w).toBeCloseTo(anchor.x);
    expect((track[i][2] - crops[i].y) / crops[i].h).toBeCloseTo(anchor.y);
    expect(crops[i].w).toEqual(crops[0].h);
  }
  expect(crops[2]).toEqual({ ...crops[1], ms: 100, locked: false });
});
it('caps zoom and never exposes an empty edge', () => {
  const crops = stabilizationCrops([[0, 1, 0, 1, true]], anchor, 1);
  expect(crops[0].w).toBeCloseTo(2 / 3);
  expect(crops[0].x + crops[0].w).toBeCloseTo(1);
  expect(crops[0].y).toBe(0);
  expect(stabilizationCrops(track, anchor, 0)[1]).toMatchObject({ x: 0, y: 0, w: 1, h: 1 });
});
it('rejects an independently moving foreground landmark in scene mode', () => {
  const tracks = [0, 0, 0.2].map((dx) => ({
    point: anchor,
    frames: [
      [0, anchor.x, anchor.y, 1, true],
      [50, anchor.x + dx, anchor.y, 1, true],
    ] as [number, number, number, number, boolean][],
  }));
  expect(sceneShake(tracks, anchor)[1]).toEqual([50, anchor.x, anchor.y, 1, true]);
});

it.each([9 / 16, 16 / 9])(
  'returns to the same scene crop after a camera move and its inverse at aspect %f',
  (aspect) => {
    const frames: ReferenceTrackingFrame[] = [
      [0, 0.5, 0.5, 1, true],
      [33, 0.5, 0.5, 1, true],
      [66, 0.5, 0.5, 1, true],
    ];
    const dx = 0.025,
      roll = 0.05,
      scale = 1.04;
    frames[1].motion = { dx, dy: 0, roll, scale };
    // Undo the translation in the rotated, scaled coordinate system.
    frames[2].motion = {
      dx: (-Math.cos(roll) * dx) / scale,
      dy: (Math.sin(roll) * dx * aspect) / scale,
      roll: -roll,
      scale: 1 / scale,
    };
    const [first, middle, last] = cameraCrops(frames, frames, { x: 0.5, y: 0.5 }, 1, aspect, true);
    expect(middle.x).toBeGreaterThan(first.x);
    expect(last.x).toBeCloseTo(first.x, 8);
    expect(last.y).toBeCloseTo(first.y, 8);
    expect(last.angle).toBeCloseTo(first.angle, 8);
  },
);

it('applies the selected fraction of target movement before zoom', () => {
  const strength = 0.5;
  const [first, second] = stabilizationCrops(track, anchor, strength);
  const firstX = (track[0][1] - first.x) / first.w;
  const secondX = (track[1][1] - second.x) / second.w;
  expect(secondX - firstX).toBeCloseTo(((track[1][1] - track[0][1]) * (1 - strength)) / first.w);
});

it.each([true, false])(
  'eases a sudden match after a stationary interval (locked: %s)',
  (locked) => {
    const frames = Array.from(
      { length: 24 },
      (_, i) =>
        [
          (i * 1000) / 30,
          anchor.x,
          anchor.y + (i >= 12 ? 0.04 : 0),
          1,
          i < 6 || i >= 12 || locked,
        ] as const,
    );
    const crops = stabilizationCrops(frames, anchor, 1);
    const step = crops[23].y - crops[0].y;
    expect(step).toBeCloseTo(0.04);
    for (let i = 1; i < crops.length; i++) {
      expect(crops[i].y - crops[i - 1].y).toBeLessThan(step / 4);
    }
  },
);

it('softens a one-frame false lock during a steady pan without delaying the pan', () => {
  const render = (spike: number) =>
    stabilizationCrops(
      Array.from(
        { length: 25 },
        (_, i) =>
          [i * 25, anchor.x + i * 0.003 + (i === 12 ? spike : 0), anchor.y, 1, true] as const,
      ),
      anchor,
      1,
    );
  const clean = render(0);
  const noisy = render(0.08);
  for (let i = 1; i < noisy.length; i++) {
    expect(clean[i].x - clean[i - 1].x).toBeCloseTo(0.003);
    expect(Math.abs(noisy[i].x - noisy[i - 1].x)).toBeLessThan(0.015);
  }
});

it('corrects alternating roll and keeps all four rotated crop corners inside the source', () => {
  const frames: ReferenceTrackingFrame[] = Array.from({ length: 31 }, (_, i) => {
    const frame: ReferenceTrackingFrame = [i * 33, 0.5, 0.5, 1, true];
    frame.motion = { dx: 0, dy: 0, roll: i === 0 ? 0 : i % 2 ? 0.3 : -0.3, scale: 1 };
    return frame;
  });
  const center = { x: 0.5, y: 0.5 };
  for (const aspect of [9 / 16, 16 / 9]) {
    const crops = cameraCrops(frames, frames, center, 1, aspect, false);
    expect(crops[15].angle).toBeGreaterThan(0.05);
    expect(crops[16].angle).toBeLessThan(-0.05);
    for (const crop of crops) {
      expect(crop.w).toBeGreaterThanOrEqual(2 / 3);
      for (const x of [-0.5, 0.5])
        for (const y of [-0.5, 0.5]) {
          const c = Math.cos(crop.angle),
            s = Math.sin(crop.angle);
          const point = {
            x: crop.x + crop.w * (0.5 + c * x - (s * y) / aspect),
            y: crop.y + crop.w * (0.5 + s * x * aspect + c * y),
          };
          for (const value of Object.values(point)) {
            expect(value).toBeGreaterThanOrEqual(-1e-9);
            expect(value).toBeLessThanOrEqual(1 + 1e-9);
          }
          const projected = previewPoint(point, crop, aspect);
          expect(projected.x).toBeCloseTo(x + 0.5);
          expect(projected.y).toBeCloseTo(y + 0.5);
        }
    }
    expect(cameraCrops(frames, frames, center, 0, aspect, false)[15]).toMatchObject({
      angle: 0,
      w: 1,
      x: 0,
      y: 0,
    });
  }
});

it('keeps a fast off-center point fixed even when that requires more than 1.5× zoom', () => {
  const frames: ReferenceTrackingFrame[] = [
    [0, anchor.x, anchor.y, 1, true],
    [33, 0.12, 0.27, 1, true],
    [67, 0.64, 0.75, 1, true],
  ];
  const crops = cameraCrops(frames, frames, anchor, 1, 9 / 16, false);
  expect(1 / crops[0].w).toBeGreaterThan(1.5);
  frames.forEach(([, x, y], i) => {
    const point = previewPoint({ x, y }, crops[i], 9 / 16);
    expect(point.x).toBeCloseTo(anchor.x);
    expect(point.y).toBeCloseTo(anchor.y);
    expect(crops[i].w).toEqual(crops[0].w);
  });
});
