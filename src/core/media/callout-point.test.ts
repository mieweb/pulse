import { describe, expect, it } from '@jest/globals';
import { calloutCanvasProjection, calloutSourcePoint } from './callout-point';

const video = { width: 800, height: 400, rotation: 0 };
const plain = { rotation: 0, flipped: false };

describe('callout reference point', () => {
  it('rejects taps in the bars and locates points in the fitted picture', () => {
    expect(calloutSourcePoint(0.5, 0.1, 1, video, plain)).toBeNull();
    expect(calloutSourcePoint(0.25, 0.625, 1, video, plain)).toEqual({ x: 0.25, y: 0.75 });
  });

  it('accounts for file orientation before fitting', () => {
    expect(calloutSourcePoint(0.375, 0.5, 1, { ...video, rotation: 90 }, plain)).toEqual({
      x: 0.25,
      y: 0.5,
    });
  });

  it('inverts crop, flip and edit rotation in the same order as the compositor', () => {
    const edit = { rotation: 90, flipped: true, crop: { x: 0, y: 0.25, w: 0.5, h: 0.5 } };
    expect(calloutSourcePoint(0.5, 0.5, 0.5, video, edit)).toEqual({ x: 0.5, y: 0.25 });
  });
});

it('projects the same source pixel back into asymmetric crops after each edit rotation and flip', () => {
  const v = { width: 801, height: 481, rotation: 90 };
  const crop = { x: 0.07, y: 0.14, w: 0.76, h: 0.66 };
  for (const rotation of [0, 90, 180, 270]) {
    for (const flipped of [false, true]) {
      const edit = { rotation, flipped, crop };
      const project = calloutCanvasProjection(9 / 16, v, edit)!;
      const source = calloutSourcePoint(0.54, 0.55, 9 / 16, v, edit)!;
      const canvas = project(source.x, source.y);
      expect(canvas.visible).toBe(true);
      expect(canvas.x).toBeCloseTo(0.54, 10);
      expect(canvas.y).toBeCloseTo(0.55, 10);
      expect(project(0, 0).visible).toBe(false);
    }
  }
});
