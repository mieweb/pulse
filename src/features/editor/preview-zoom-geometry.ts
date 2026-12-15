import { clamp } from './timeline-geometry';

/** Screen-space offset of the picture's center from the viewport's center, in dp. */
export type PreviewTransform = { scale: number; x: number; y: number };
type Size = { width: number; height: number };
type Point = { x: number; y: number };

export const PREVIEW_FIT: PreviewTransform = { scale: 1, x: 0, y: 0 };
export const MAX_PREVIEW_SCALE = 4;

function boundOffset(offset: number, scaledLength: number, viewportLength: number) {
  'worklet';
  const limit = (scaledLength - viewportLength) / 2;
  return limit > 0 ? clamp(offset, -limit, limit) : 0;
}

/** Keep a fitted dimension centered and stop a magnified dimension at its picture edge. */
export function boundPreviewTransform(
  transform: PreviewTransform,
  viewport: Size,
  picture: Size,
): PreviewTransform {
  'worklet';
  const scale = clamp(transform.scale, 1, MAX_PREVIEW_SCALE);
  return {
    scale,
    x: boundOffset(transform.x, picture.width * scale, viewport.width),
    y: boundOffset(transform.y, picture.height * scale, viewport.height),
  };
}

/** Keep the same point of the picture centered when entering or leaving full screen. */
export function resizePreview(
  transform: PreviewTransform,
  previous: Size,
  viewport: Size,
  picture: Size,
): PreviewTransform {
  if (!previous.width || !previous.height) return PREVIEW_FIT;
  return boundPreviewTransform(
    {
      scale: transform.scale,
      x: (transform.x * picture.width) / previous.width,
      y: (transform.y * picture.height) / previous.height,
    },
    viewport,
    picture,
  );
}

/** Scale the detail under the initial focal point and carry it to the current focal point.
 * Both points are relative to the stationary viewport's top left. */
export function zoomPreview(
  start: PreviewTransform,
  scale: number,
  from: Point,
  to: Point,
  viewport: Size,
  picture: Size,
): PreviewTransform {
  'worklet';
  const nextScale = clamp(scale, 1, MAX_PREVIEW_SCALE);
  const ratio = nextScale / start.scale;
  const cx = viewport.width / 2;
  const cy = viewport.height / 2;
  return boundPreviewTransform(
    {
      scale: nextScale,
      x: to.x - cx - (from.x - cx - start.x) * ratio,
      y: to.y - cy - (from.y - cy - start.y) * ratio,
    },
    viewport,
    picture,
  );
}
