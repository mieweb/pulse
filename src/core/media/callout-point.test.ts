import { describe, expect, it } from '@jest/globals';
import { calloutSourcePoint } from './callout-point';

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
