import { hitCallout, type CalloutHitRegion } from './callout-geometry';

type Target = {
  id?: string;
  x: number;
  y: number;
  startMs: number;
  endMs: number;
  hit: CalloutHitRegion;
};

/** The selected callout can be grabbed where shapes overlap. Otherwise use paint order. */
export function calloutAt<T extends Target>(
  items: readonly T[],
  ms: number,
  x: number,
  y: number,
  tolerance: number,
  selected?: string,
) {
  'worklet';
  let top: T | undefined;
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i];
    if (!item.id || ms < item.startMs || ms >= item.endMs || !hitCallout(item.hit, x, y, tolerance))
      continue;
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
