import type { OverlayCallout } from './overlay-timing';

type Point = { x: number; y: number };
export type OverlayRect = Point & { width: number; height: number };
type Outline =
  | { type: 'arrow'; tail: Point; tip: Point; left: Point; right: Point; strokeRadius: number }
  | { type: 'circle'; center: Point; radius: number; strokeRadius: number }
  | { type: 'rectangle'; body: OverlayRect; strokeRadius: number };
type Bubble = {
  type: 'text';
  body: OverlayRect;
  radius: number;
  tip: Point;
  left: Point;
  right: Point;
};
export type CalloutHitRegion = Outline | Bubble;

export function outlineGeometry(
  type: Exclude<OverlayCallout['type'], 'text'>,
  x: number,
  y: number,
  width: number,
  height: number,
  strokeRadius: number,
): Outline {
  'worklet';
  const unit = Math.min(width, height);
  if (type === 'circle') return { type, center: { x, y }, radius: unit * 0.1, strokeRadius };
  if (type === 'rectangle')
    return {
      type,
      body: { x: x - unit * 0.14, y: y - unit * 0.08, width: unit * 0.28, height: unit * 0.16 },
      strokeRadius,
    };
  let tx = width / 2;
  let ty = height / 2;
  if (Math.hypot(x - tx, y - ty) < unit * 0.18) {
    tx = x < width / 2 ? x + unit * 0.18 : x - unit * 0.18;
    ty = y + unit * 0.12;
  }
  const length = Math.hypot(x - tx, y - ty) || 1;
  const dx = (x - tx) / length;
  const dy = (y - ty) / length;
  const tip = { x: x - dx * unit * 0.017, y: y - dy * unit * 0.017 };
  const head = unit * 0.05;
  return {
    type: 'arrow',
    tail: { x: tx, y: ty },
    tip,
    strokeRadius,
    left: { x: tip.x - head * (dx + dy * 0.55), y: tip.y - head * (dy - dx * 0.55) },
    right: { x: tip.x - head * (dx - dy * 0.55), y: tip.y - head * (dy + dx * 0.55) },
  };
}

/** The tail meets the rounded box inside the edge; its tip points to the tapped pixel. */
export function bubbleGeometry(
  tip: Point,
  width: number,
  height: number,
  pad: number,
  w: number,
  h: number,
  scale: number,
): Bubble {
  'worklet';
  const x = Math.max(pad, Math.min(width - pad - w, tip.x - w / 2));
  const above = tip.y > height / 2;
  const y = above ? tip.y - h - pad : tip.y + pad;
  const edge = above ? y + h - 2 : y + 2;
  const center = Math.max(x + pad, Math.min(x + w - pad, tip.x));
  return {
    type: 'text',
    body: { x, y, width: w, height: h },
    radius: pad * scale,
    tip,
    left: { x: center - pad / 2, y: edge },
    right: { x: center + pad / 2, y: edge },
  };
}

export function calloutBounds(hit: CalloutHitRegion): OverlayRect {
  'worklet';
  if (hit.type === 'text') {
    const b = hit.body;
    const x = Math.min(b.x, hit.tip.x, hit.left.x, hit.right.x);
    const y = Math.min(b.y, hit.tip.y, hit.left.y);
    return {
      x,
      y,
      width: Math.max(b.x + b.width, hit.tip.x, hit.left.x, hit.right.x) - x,
      height: Math.max(b.y + b.height, hit.tip.y, hit.left.y) - y,
    };
  }
  let rect: OverlayRect;
  if (hit.type === 'circle') {
    rect = {
      x: hit.center.x - hit.radius,
      y: hit.center.y - hit.radius,
      width: hit.radius * 2,
      height: hit.radius * 2,
    };
  } else if (hit.type === 'rectangle') {
    rect = hit.body;
  } else {
    const x = Math.min(hit.tail.x, hit.tip.x, hit.left.x, hit.right.x);
    const y = Math.min(hit.tail.y, hit.tip.y, hit.left.y, hit.right.y);
    rect = {
      x,
      y,
      width: Math.max(hit.tail.x, hit.tip.x, hit.left.x, hit.right.x) - x,
      height: Math.max(hit.tail.y, hit.tip.y, hit.left.y, hit.right.y) - y,
    };
  }
  const pad = hit.strokeRadius;
  return {
    x: rect.x - pad,
    y: rect.y - pad,
    width: rect.width + 2 * pad,
    height: rect.height + 2 * pad,
  };
}

function nearSegment(a: Point, b: Point, x: number, y: number, reach: number) {
  'worklet';
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const lengthSq = dx * dx + dy * dy;
  const t =
    lengthSq > 0 ? Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSq)) : 0;
  const ex = x - (a.x + t * dx);
  const ey = y - (a.y + t * dy);
  return ex * ex + ey * ey <= reach * reach;
}

function insideBody(body: OverlayRect, radius: number, x: number, y: number, margin: number) {
  'worklet';
  const r = Math.min(radius, body.width / 2, body.height / 2);
  const dx = Math.max(0, body.x + r - x, x - (body.x + body.width - r));
  const dy = Math.max(0, body.y + r - y, y - (body.y + body.height - r));
  return dx * dx + dy * dy <= (r + margin) * (r + margin);
}

/** Coordinates and finger tolerance are in the same logical canvas space as the recorded picture. */
export function hitCallout(
  region: CalloutHitRegion,
  x: number,
  y: number,
  tolerance: number,
): boolean {
  'worklet';
  const margin = Math.max(0, tolerance);
  if (region.type === 'text') {
    if (insideBody(region.body, region.radius, x, y, margin)) return true;
    // The tail base is horizontal. Interpolate its two sides on this scanline.
    const t = (y - region.tip.y) / (region.left.y - region.tip.y);
    if (
      t >= 0 &&
      t <= 1 &&
      x >= region.tip.x + t * (region.left.x - region.tip.x) &&
      x <= region.tip.x + t * (region.right.x - region.tip.x)
    )
      return true;
    return (
      nearSegment(region.tip, region.left, x, y, margin) ||
      nearSegment(region.tip, region.right, x, y, margin) ||
      nearSegment(region.left, region.right, x, y, margin)
    );
  }
  const reach = margin + region.strokeRadius;
  if (region.type === 'rectangle') return insideBody(region.body, 0, x, y, reach);
  if (region.type === 'circle') {
    const dx = x - region.center.x;
    const dy = y - region.center.y;
    return dx * dx + dy * dy <= (region.radius + reach) * (region.radius + reach);
  }
  return (
    nearSegment(region.tail, region.tip, x, y, reach) ||
    nearSegment(region.left, region.tip, x, y, reach) ||
    nearSegment(region.right, region.tip, x, y, reach)
  );
}
