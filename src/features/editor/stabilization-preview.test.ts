import { expect, it } from '@jest/globals';
import {
  stabilizationGeometry,
  readStabilizationGeometry,
} from '@/core/media/stabilization-follow';
import {
  confidenceBins,
  savedTrackingWindow,
  stabilizationWindow,
  UNMEASURED,
} from './stabilization-confidence';
import {
  referencePoint,
  renderedCrops,
  savedRenderCrops,
  stabilizationPreview,
} from './stabilization-preview';

const edit = {
  uri: 'old-render',
  startMs: 5000,
  endMs: 7000,
  speed: 2,
  muted: true,
  holdEndMs: 500,
  rotation: 90,
  flipped: true,
  crop: { x: 0.25, y: 0.25, w: 0.5, h: 0.5 },
};
const source = { uri: 'original', window: stabilizationWindow(edit, 12000, 6000), fps: 30 };
const canvas = { width: 1080, height: 1920 };

it('supplies both native preview panes with the current beat edits, and only plays audio once', () => {
  for (const muted of [true, false]) {
    const beat = { ...edit, muted };
    const preview = stabilizationPreview(beat, source, 'new-render', canvas, canvas);
    expect(preview.original).toEqual([{ ...beat, uri: 'original', muted: true }]);
    expect(preview.stabilized).toEqual([{ ...beat, uri: 'new-render' }]);
  }
});

it('maps playback through trim, speed and the final hold while keeping the original tracking clock', () => {
  const preview = stabilizationPreview(edit, source, 'new-render', canvas, canvas);
  expect(preview.durationMs).toBe(1500);
  expect(preview.sourceMs(0)).toBe(5000);
  expect(preview.sourceMs(500)).toBe(6000);
  expect(preview.sourceMs(1250)).toBeCloseTo(6999.999);
  expect(
    confidenceBins(
      [
        [5000, 0, 0, 0.9, true],
        [6000, 0, 0, 0.7, true],
        [7000, 0, 0, 0, false],
      ],
      edit,
      3,
    ),
  ).toEqual([0.9, 0.7, 0.7]);
});

it('projects the measured point through stabilization, then edit rotation, flip, crop and fit', () => {
  const preview = stabilizationPreview(edit, source, 'new-render', canvas, canvas);
  const crop = { x: 0.2, y: 0.2, w: 0.5 };
  const marker = preview.marker({ x: 0.45, y: 0.375 }, crop);
  expect(marker?.x).toBeCloseTo(0.2);
  expect(marker?.y).toBeCloseTo(0.5);
  expect(preview.marker({ x: 0.45, y: 0.21 }, crop)).toBeNull();
});

it('retains the original measurement interval and reference when the current trim changes', () => {
  const recipe = {
    algorithm: { version: 8 },
    fullSource: true,
    sourceEdit: edit,
    referenceMs: 5250,
  };
  const measured = savedTrackingWindow(recipe, 12000);
  expect(measured).toEqual({ startMs: 5000, endMs: 7000, referenceMs: 5250 });
  const trimmed = stabilizationWindow({ startMs: 6000, endMs: 9000 }, 12000, 5250);
  expect(trimmed.referenceMs).toBe(6000);
  const frames = [
    [4990, 0, 0, 0.9, true],
    [6000, 0, 0, 0.8, true],
  ] as const;
  expect(confidenceBins(frames, trimmed, 3, measured)).toEqual([0.8, UNMEASURED, UNMEASURED]);
  expect(confidenceBins(frames, { startMs: 4000, endMs: 8000 }, 4, measured)).toEqual([
    UNMEASURED,
    0.9,
    0.8,
    UNMEASURED,
  ]);
  expect(savedTrackingWindow({ ...recipe, algorithm: { version: 7 } }, 12000)).toEqual({
    startMs: 0,
    endMs: 12000,
    referenceMs: 5250,
  });
});

it('requires a fresh target when a trim or split changes the source reference picture', () => {
  const saved = { x: 0.3, y: 0.8 };
  const picked = { x: 0.45, y: 0.5 };
  expect(referencePoint(null, saved, false)).toEqual(saved);
  expect(referencePoint(null, saved, true)).toBeNull();
  expect(referencePoint(picked, saved, true)).toEqual(picked);
  expect(referencePoint(null, undefined, false)).toEqual({ x: 0.5, y: 0.5 });
});

it('only shows markers on a saved render with known framing', () => {
  const frames = [[5000, 0.5, 0.5, 1, true]] as const;
  const original = [{ ms: 5000, x: 0, y: 0, w: 1, h: 1, locked: true }];
  expect(savedRenderCrops(frames, '{}')).toBeNull();
  expect(savedRenderCrops(frames, '{"cropPath":{}}')).toBeNull();
  expect(savedRenderCrops(frames, '{}', original)).toEqual(original);
  const recipe = JSON.stringify(stabilizationGeometry([{ ...original[0], w: 0.75 }], 1080, 1920));
  expect(savedRenderCrops(frames, recipe, original)?.[0].w).toBe(0.75);
});

it('uses the rendered crop path for recalculated measurements, holding repeated transforms', () => {
  const crops = [5000, 5100, 5200].map((ms, i) => ({ ms, x: i < 2 ? 0.1 : 0.2, y: 0, w: 0.5 }));
  const geometry = readStabilizationGeometry(
    JSON.stringify(stabilizationGeometry(crops, 1080, 1920)),
  )!;
  const frames = crops.map(({ ms }) => [ms, 0.5, 0.5, 1, true] as const);
  expect(renderedCrops(frames, geometry).map(({ ms, x }) => [ms, x])).toEqual([
    [5000, 0.1],
    [5100, 0.1],
    [5200, 0.2],
  ]);
});
