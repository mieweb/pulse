import { describe, expect, it } from '@jest/globals';
import { bubbleGeometry, calloutBounds, hitCallout, outlineGeometry } from './callout-geometry';

describe('direct callout manipulation', () => {
  it('picks the diagonal arrow by its shaft and either head stroke; empty video inside its bounds stays tappable', () => {
    const hit = outlineGeometry('arrow', 800, 200, 1000, 1000, 11);
    if (hit.type !== 'arrow') throw new Error('Expected arrow');
    expect(hit.tail).toEqual({ x: 500, y: 500 });
    expect(hitCallout(hit, 600, 400, 0)).toBe(true);
    expect(hitCallout(hit, hit.left.x, hit.left.y, 0)).toBe(true);
    expect(hitCallout(hit, hit.right.x, hit.right.y, 0)).toBe(true);
    expect(hitCallout(hit, 800, 200, 10)).toBe(true);
    const bounds = calloutBounds(hit);
    expect(hitCallout(hit, bounds.x + 10, bounds.y + 10, 18)).toBe(false);
  });

  it('recomputes the arrow from the canvas center when moved, with a reachable shaft for a central tap', () => {
    const hit = outlineGeometry('arrow', 500, 500, 1000, 1000, 11);
    const moved = outlineGeometry('arrow', 500, 100, 1000, 1000, 11);
    if (hit.type !== 'arrow' || moved.type !== 'arrow') throw new Error('Expected arrows');
    expect(hit.tail).toEqual({ x: 320, y: 620 });
    expect(hitCallout(hit, 410, 560, 0)).toBe(true);
    expect(moved.tail).toEqual({ x: 500, y: 500 });
    expect(hitCallout(moved, 410, 560, 10)).toBe(false);
  });

  it('includes outlined interiors and the finger margin, excluding empty corners beside a circle', () => {
    const circle = outlineGeometry('circle', 500, 400, 1000, 800, 8.8);
    expect(hitCallout(circle, 500, 400, 0)).toBe(true);
    expect(hitCallout(circle, 600, 400, 12)).toBe(true);
    expect(hitCallout(circle, 590, 490, 12)).toBe(false);
    const rect = outlineGeometry('rectangle', 500, 400, 1000, 800, 8.8);
    expect(hitCallout(rect, 500, 400, 0)).toBe(true);
    expect(hitCallout(rect, 630, 400, 12)).toBe(true);
    expect(hitCallout(rect, 640, 400, 12)).toBe(false);
  });

  it('hits a bubble and its slanted tail, including at a clamped edge, and uses the opposite side after crossing the midpoint', () => {
    const bubble = bubbleGeometry({ x: 0, y: 160 }, 1000, 800, 20, 220, 100, 1);
    expect(bubble.body).toEqual({ x: 20, y: 180, width: 220, height: 100 });
    expect(hitCallout(bubble, 120, 230, 0)).toBe(true);
    expect(hitCallout(bubble, 0, 160, 0)).toBe(true);
    expect(hitCallout(bubble, 20, 171, 0)).toBe(true);
    expect(hitCallout(bubble, 220, 162, 8)).toBe(false);
    const moved = bubbleGeometry({ x: 1000, y: 650 }, 1000, 800, 20, 220, 100, 1);
    expect(moved.body).toEqual({ x: 760, y: 530, width: 220, height: 100 });
    expect(calloutBounds(moved)).toEqual({ x: 760, y: 530, width: 240, height: 120 });
    expect(hitCallout(moved, 980, 639, 0)).toBe(true);
    expect(hitCallout(moved, 763, 647, 6)).toBe(false);
  });
});
