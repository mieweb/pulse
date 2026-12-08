import {
  bubbleGeometry,
  hitCallout,
  outlineGeometry,
  type CalloutHitRegion,
} from './callout-geometry';
import { sampleAt, type OverlayPosition } from './overlay-timing';

type Target = {
  id?: string;
  x: number;
  y: number;
  startMs: number;
  endMs: number;
  hit: CalloutHitRegion;
  motion?: readonly OverlayPosition[];
  bubble?: { pad: number; scale: number };
};

/** The selected callout can be grabbed where shapes overlap. Otherwise use paint order. */
export function calloutAt<T extends Target>(
  items: readonly T[],
  ms: number,
  x: number,
  y: number,
  tolerance: number,
  selected?: string,
  canvasWidth = 0,
  canvasHeight = 0,
) {
  'worklet';
  let top: T | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item.id || ms < item.startMs || ms >= item.endMs) continue;
    const position = item.motion && sampleAt(item.motion, ms);
    if (position && !position.visible) continue;
    let hit = item.hit;
    if (position) {
      const px = position.x * canvasWidth;
      const py = position.y * canvasHeight;
      if (hit.type === 'text' && item.bubble) {
        hit = bubbleGeometry(
          { x: px, y: py },
          canvasWidth,
          canvasHeight,
          item.bubble.pad,
          hit.body.width,
          hit.body.height,
          item.bubble.scale,
        );
      } else if (hit.type !== 'text') {
        hit = outlineGeometry(hit.type, px, py, canvasWidth, canvasHeight, hit.strokeRadius);
      }
    }
    if (!hitCallout(hit, x, y, tolerance)) continue;
    if (item.id === selected) return item;
    if (!top) top = item;
    if (!selected) break;
  }
  return top;
}

/** Preserve the finger's grab offset even when dragging by an arrow shaft or a bubble's text. */
export function movedTarget(
  origin: { x: number; y: number },
  dx: number,
  dy: number,
  width: number,
  height: number,
) {
  'worklet';
  return {
    x: Math.max(0, Math.min(1, origin.x + dx / width)),
    y: Math.max(0, Math.min(1, origin.y + dy / height)),
  };
}
