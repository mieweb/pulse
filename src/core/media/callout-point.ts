import type { ClipCrop } from '@/utils/segment-window';

type VideoFormat = { width: number; height: number; rotation: number };
type PictureEdit = { rotation: number; flipped: boolean; crop?: ClipCrop | null };

/** Geometry of the upright video after edit rotation, crop and aspect fit. */
function pictureGeometry(canvasAspect: number, video: VideoFormat, edit: PictureEdit) {
  if (
    ![canvasAspect, video.width, video.height, video.rotation, edit.rotation].every(Number.isFinite)
  )
    return null;
  if (canvasAspect <= 0 || video.width <= 0 || video.height <= 0) return null;
  const turns = (((edit.rotation / 90) % 4) + 4) % 4;
  if (!Number.isInteger(turns)) return null;
  const swapped = (video.rotation / 90 + turns) % 2 !== 0;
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
  return {
    turns,
    width,
    height,
    left,
    top,
    w,
    h,
    fitW: Math.min(1, aspect / canvasAspect),
    fitH: Math.min(1, canvasAspect / aspect),
  };
}

/** Undo aspect fit, crop, mirror and clockwise edit rotation to locate a tapped source pixel. */
export function calloutSourcePoint(
  x: number,
  y: number,
  canvasAspect: number,
  video: VideoFormat,
  edit: PictureEdit,
): { x: number; y: number } | null {
  const g = pictureGeometry(canvasAspect, video, edit);
  if (!g || !Number.isFinite(x) || !Number.isFinite(y)) return null;
  const u = (x - (1 - g.fitW) / 2) / g.fitW;
  const v = (y - (1 - g.fitH) / 2) / g.fitH;
  if (u < 0 || u > 1 || v < 0 || v > 1) return null;
  const croppedX = (g.left + u * g.w) / g.width;
  const dx = edit.flipped ? 1 - croppedX : croppedX;
  const dy = (g.top + v * g.h) / g.height;
  switch (g.turns) {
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

/** Prepare the inverse once per track. A tracked pixel outside the edited crop cannot be seen. */
export function calloutCanvasProjection(
  canvasAspect: number,
  video: VideoFormat,
  edit: PictureEdit,
) {
  const g = pictureGeometry(canvasAspect, video, edit);
  if (!g) return null;
  return (x: number, y: number) => {
    let dx = x,
      dy = y;
    switch (g.turns) {
      case 1:
        dx = 1 - y;
        dy = x;
        break;
      case 2:
        dx = 1 - x;
        dy = 1 - y;
        break;
      case 3:
        dx = y;
        dy = 1 - x;
        break;
    }
    if (edit.flipped) dx = 1 - dx;
    const u = (dx * g.width - g.left) / g.w;
    const v = (dy * g.height - g.top) / g.h;
    return {
      x: (1 - g.fitW) / 2 + u * g.fitW,
      y: (1 - g.fitH) / 2 + v * g.fitH,
      visible: u >= 0 && u <= 1 && v >= 0 && v <= 1,
    };
  };
}
