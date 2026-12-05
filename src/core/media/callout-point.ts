import type { ClipCrop } from '@/utils/segment-window';

/** Undo the editor's aspect fit, crop, mirror and clockwise edit rotation. The detector takes
 * normalized coordinates in the original upright picture and applies the file's orientation. */
export function calloutSourcePoint(
  x: number,
  y: number,
  canvasAspect: number,
  video: { width: number; height: number; rotation: number },
  edit: { rotation: number; flipped: boolean; crop?: ClipCrop | null },
): { x: number; y: number } | null {
  if (
    ![x, y, canvasAspect, video.width, video.height, video.rotation, edit.rotation].every(
      Number.isFinite,
    )
  )
    return null;
  if (canvasAspect <= 0 || video.width <= 0 || video.height <= 0) return null;
  const quarterTurns = (((edit.rotation / 90) % 4) + 4) % 4;
  if (!Number.isInteger(quarterTurns)) return null;
  const swapped = (video.rotation / 90 + quarterTurns) % 2 !== 0;
  const width = swapped ? video.height : video.width;
  const height = swapped ? video.width : video.height;
  // MergeGeometry rounds the source crop out to whole pixels before fitting.
  const crop = edit.crop ?? { x: 0, y: 0, w: 1, h: 1 };
  const left = Math.floor(crop.x * width);
  const top = Math.floor(crop.y * height);
  const w = Math.min(width, Math.ceil((crop.x + crop.w) * width)) - left;
  const h = Math.min(height, Math.ceil((crop.y + crop.h) * height)) - top;
  if (w <= 0 || h <= 0) return null;
  const aspect = w / h;
  const fitW = Math.min(1, aspect / canvasAspect);
  const fitH = Math.min(1, canvasAspect / aspect);
  const u = (x - (1 - fitW) / 2) / fitW;
  const v = (y - (1 - fitH) / 2) / fitH;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  const croppedX = (left + u * w) / width;
  const dx = edit.flipped ? 1 - croppedX : croppedX;
  const dy = (top + v * h) / height;
  switch (quarterTurns) {
    case 1:
      return { x: dy, y: 1 - dx };
    case 2:
      return { x: 1 - dx, y: 1 - dy };
    case 3:
      return { x: 1 - dy, y: dx };
    default:
      return { x: dx, y: dy };
  }
}
