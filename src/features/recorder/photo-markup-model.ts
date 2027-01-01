/** Fractions of the upright photo, independent of the editor bounds and keyboard. */
export type PhotoPoint = { x: number; y: number };
export type PhotoMark =
  | { tool: 'pen' | 'highlighter' | 'arrow' | 'circle'; color: string; points: PhotoPoint[] }
  | { tool: 'text'; color: string; at: PhotoPoint; text: string };

const clamp = (v: number, low: number, high: number) => Math.max(low, Math.min(high, v));

export function photoPoint(x: number, y: number): PhotoPoint {
  return { x: clamp(x, 0, 1), y: clamp(y, 0, 1) };
}

/** A dragged shape follows the last point. A stroke keeps the entire path. */
export function extendMark(points: PhotoPoint[], tool: PhotoMark['tool'], point: PhotoPoint) {
  const last = points.at(-1);
  if (last && last.x === point.x && last.y === point.y) return points;
  if (last && (tool === 'arrow' || tool === 'circle')) return [points[0], point];
  return [...points, point];
}

/** A tap places an arrow pointing at the tap. A drag gives it an explicit tail and tip. */
export function arrowPoints(start: PhotoPoint, end: PhotoPoint, width: number, height: number) {
  const unit = Math.min(width, height);
  const tip = { x: end.x * width, y: end.y * height };
  let x = start.x * width;
  let y = start.y * height;
  let length = Math.hypot(tip.x - x, tip.y - y);
  if (length < unit * 0.025) {
    x = tip.x + (end.x < 0.5 ? 1 : -1) * unit * 0.18;
    y = tip.y + (end.y > 0.5 ? -1 : 1) * unit * 0.18;
    length = Math.hypot(tip.x - x, tip.y - y);
  }
  const head = Math.min(unit * 0.055, length * 0.4);
  const dx = ((tip.x - x) * head) / length;
  const dy = ((tip.y - y) * head) / length;
  return {
    tail: { x, y },
    tip,
    left: { x: tip.x - dx - dy * 0.6, y: tip.y - dy + dx * 0.6 },
    right: { x: tip.x - dx + dy * 0.6, y: tip.y - dy - dx * 0.6 },
  };
}

/** Maximize legibility of both the selected swatch and the shadow behind the lettering. */
export function contrastingInk(hex: string) {
  const [r, g, b] = [1, 3, 5].map((index) => {
    const value = parseInt(hex.slice(index, index + 2), 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return r * 0.2126 + g * 0.7152 + b * 0.0722 > 0.179 ? '#000000' : '#ffffff';
}

/** Scale long, wrapped text as a unit. Clamp its visible bounds, not its paragraph layout box. */
export function labelPlacement(
  at: PhotoPoint,
  width: number,
  height: number,
  lineWidth: number,
  textHeight: number,
) {
  const pad = Math.min(width, height) * 0.025;
  const scale = Math.min(1, (width - 2 * pad) / lineWidth, (height * 0.34) / textHeight);
  const halfWidth = (lineWidth * scale) / 2;
  const halfHeight = (textHeight * scale) / 2;
  return {
    x: clamp(at.x * width, pad + halfWidth, width - pad - halfWidth),
    y: clamp(at.y * height, pad + halfHeight, height - pad - halfHeight),
    scale,
  };
}
