import { describe, expect, it } from '@jest/globals';

import {
  boundPreviewTransform,
  PREVIEW_FIT,
  resizePreview,
  zoomPreview,
} from './preview-zoom-geometry';

const stage = { width: 400, height: 400 };

describe('editor playback inspection', () => {
  it('keeps the detail under a moving pinch even when it starts already panned and zoomed', () => {
    const start = { scale: 2, x: 40, y: -20 };
    // The same point in the picture lies 20 dp left and 10 dp below its center at 1×.
    const from = { x: 200, y: 200 };
    const to = { x: 230, y: 190 };
    expect(zoomPreview(start, 3, from, to, stage, stage)).toEqual({ scale: 3, x: 90, y: -40 });
  });

  it('uses the actual scale at the zoom limit when preserving the focal point', () => {
    const focus = { x: 240, y: 180 };
    expect(zoomPreview(PREVIEW_FIT, 10, focus, focus, stage, stage)).toEqual({
      scale: 4,
      x: -120,
      y: 60,
    });
  });

  it('stops a pan at a picture edge and centers a dimension that still fits', () => {
    const pan = { scale: 2, x: 900, y: -800 };
    expect(boundPreviewTransform(pan, stage, { width: 400, height: 160 })).toEqual({
      scale: 2,
      x: 200,
      y: 0,
    });
    expect(boundPreviewTransform(pan, stage, { width: 160, height: 400 })).toEqual({
      scale: 2,
      x: 0,
      y: -200,
    });
  });

  it('keeps the inspected detail centered across a full-screen round trip', () => {
    const small = { width: 180, height: 320 };
    const large = { width: 360, height: 640 };
    const start = { scale: 3, x: 50, y: -100 };
    const expanded = resizePreview(start, small, large, large);
    expect(expanded).toEqual({ scale: 3, x: 100, y: -200 });
    expect(resizePreview(expanded, large, { width: 360, height: 320 }, small)).toEqual(start);
  });

  it('clamps panning when the full-screen viewport has more space above the picture', () => {
    const wide = { width: 360, height: 200 };
    expect(
      resizePreview({ scale: 2, x: 30, y: 80 }, wide, { width: 360, height: 640 }, wide),
    ).toEqual({
      scale: 2,
      x: 30,
      y: 0,
    });
  });

  it('re-centers both axes when pinching back to fit', () => {
    const start = { scale: 4, x: 180, y: -80 };
    const focus = { x: 140, y: 370 };
    expect(zoomPreview(start, 0.3, focus, focus, stage, { width: 400, height: 200 })).toEqual(
      PREVIEW_FIT,
    );
  });
});
