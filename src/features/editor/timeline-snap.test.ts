import { describe, expect, it } from '@jest/globals';

import {
  beatBreakOffsets,
  clipRowScrubPosition,
  playheadSnapTargets,
  snapPlayhead,
} from './timeline-geometry';

const part = (startMs: number, trimStartMs: number, trimEndMs: number, playbackRate = 1) => ({
  startMs,
  trimStartMs,
  trimEndMs,
  playbackRate,
});

describe('full-screen beat breaks', () => {
  it('marks edited cuts on the same scale as scrubbing, including when Snap is off', () => {
    const layout = { starts: [0, 14_000, 26_000, 43_000], totalMs: 60_000 };
    const offsets = beatBreakOffsets(layout, 309);
    expect(offsets).toHaveLength(3);
    offsets.forEach((x, i) => {
      const scale = 309 / layout.totalMs;
      expect(snapPlayhead(x / scale, scale, [])).toBeCloseTo(layout.starts[i + 1]);
    });
    expect(beatBreakOffsets(layout, 600)).toEqual([140, 260, 430]);
  });

  it('omits the endpoints and handles a single beat or unmeasured rail', () => {
    expect(beatBreakOffsets({ starts: [0], totalMs: 1000 }, 300)).toEqual([]);
    expect(beatBreakOffsets({ starts: [], totalMs: 0 }, 300)).toEqual([]);
    expect(beatBreakOffsets({ starts: [0, 500], totalMs: 1000 }, 0)).toEqual([]);
    expect(beatBreakOffsets({ starts: [0, 499.5, 1000], totalMs: 1000 }, 500)).toEqual([249.75]);
  });
});

describe('playhead snap targets', () => {
  it('uses measured cuts and the audible edges of every surviving take piece', () => {
    const layout = { starts: [0, 1993.5, 3500], totalMs: 5100 };
    expect(
      playheadSnapTargets(layout, [
        { ...part(100, 0, 6000), parts: [part(800, 1200, 1325, 1.25), part(1993.5, 3900, 4100)] },
        part(850, 0, 250), // another take overlaps the first piece
        { ...part(600, 0, 500), parts: [] }, // removed picture
        part(5000, 500, 1500), // its tail extends past picture end
        part(4000, 125, 125), // no audible duration
      ]),
    ).toEqual([0, 800, 850, 900, 1100, 1993.5, 2193.5, 3500, 5000, 5100]);
    expect(playheadSnapTargets({ starts: [], totalMs: 0 }, [part(100, 0, 200)])).toEqual([]);
  });

  it('picks the nearer edge, breaks ties toward the earlier edge, and lets the finger pass', () => {
    const targets = [0, 1000, 1100, 2000];
    const drag = (raw: number) => snapPlayhead(raw, 0.1, targets);
    expect([919, 920, 1005, 1050, 1051, 1180, 1181].map(drag)).toEqual([
      919, 1000, 1000, 1000, 1100, 1100, 1181,
    ]);
    expect(snapPlayhead(1005, 0.1, [])).toBe(1005);
  });

  it('uses the live scale but limits attraction to 250 ms in an overview', () => {
    expect(snapPlayhead(1040, 0.1, [1000])).toBe(1000);
    expect(snapPlayhead(1040, 0.3, [1000])).toBe(1040);
    expect(snapPlayhead(1250, 0.002, [1000])).toBe(1000);
    expect(snapPlayhead(1251, 0.002, [1000])).toBe(1251);
  });

  it('uses each thumbnail’s own scale and keeps its drawing aligned with the snapped seek', () => {
    const starts = [0, 1000, 3000];
    const targets = [0, 1000, 2000, 3000, 23000];
    const pos = (x: number, edges = targets) => clipRowScrubPosition(starts, 23000, 100, x, edges);
    expect(pos(92)).toEqual({ ms: 1000, shiftDp: -8 });
    expect(pos(108).ms).toBe(1000); // same 8 points on the longer beat
    expect(pos(108).shiftDp).toBeCloseTo(8);
    expect(pos(155)).toEqual({ ms: 2000, shiftDp: 5 }); // take edge inside the tile
    expect(pos(159).ms).toBeCloseTo(2180);
    expect(pos(155, []).ms).toBe(2100);
    expect(pos(202).ms).toBeCloseTo(3400); // only 2 points into a 20-second tile
    expect(pos(-5)).toEqual({ ms: 0, shiftDp: 0 });
    expect(pos(310)).toEqual({ ms: 23000, shiftDp: 0 });
  });
});
