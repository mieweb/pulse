import { describe, expect, it, jest } from '@jest/globals';

import { engineLayout } from '@/test-support/engine-layout';

import { canSplitAtPlayhead, canSplitClip, clipSplitAnchor } from './clip-split';

describe('standalone clip splitting at the playhead', () => {
  const a = { id: 'a', sourceKey: 'a.mp4#trim', edit: { startMs: 1000, endMs: 5000, speed: 2 } };
  const b = { id: 'b', sourceKey: 'b.mp4', edit: { startMs: 0, endMs: 1000, speed: 1 } };
  const clips = [a, b];
  const layout = { starts: [0, 2000], totalMs: 3000 };

  it('captures a trimmed, sped-up source point and allocates only the right half', () => {
    const freshId = jest.fn(() => 'right');
    expect(clipSplitAnchor(clips, layout, 750, freshId)).toEqual({
      before: 'a',
      next: 'b',
      split: { sourceMs: 2500, sourceKey: a.sourceKey, rightId: 'right', offsetMs: 750 },
    });
    expect(freshId).toHaveBeenCalledTimes(1);
    expect(canSplitClip(a.edit, 0, layout.totalMs, 750)).toBe(true);
  });

  it.each([-1, 0, 2000, 2999, 3000, 4000, NaN, Infinity])(
    'makes no split or id at a boundary/end/invalid position: %s',
    (timeMs) => {
      const freshId = jest.fn(() => 'right');
      expect(clipSplitAnchor(clips, layout, timeMs, freshId)).toBeNull();
      expect(freshId).not.toHaveBeenCalled();
    },
  );

  it('enables only inside the selected clip, including an existing split half', () => {
    expect(canSplitClip(a.edit, 0, layout.totalMs, 0)).toBe(false);
    expect(canSplitClip(a.edit, 0, layout.totalMs, 2000)).toBe(false);
    expect(canSplitClip(a.edit, 0, layout.totalMs, 2200)).toBe(false);
    expect(canSplitClip(b.edit, 2000, layout.totalMs, 2200)).toBe(true);
    expect(canSplitClip(b.edit, 2000, layout.totalMs, 2999)).toBe(false);
    expect(canSplitClip(b.edit, 2000, layout.totalMs, NaN)).toBe(false);
    expect(clipSplitAnchor(clips, layout, 2200, () => 'right')).toMatchObject({
      before: 'b',
      split: { sourceMs: 200 },
    });
    const half = { ...a, edit: { startMs: 2500, endMs: 5000, speed: 2 } };
    expect(canSplitClip(half.edit, 750, 3000, 750)).toBe(false);
    expect(canSplitClip(half.edit, 750, 3000, 1000)).toBe(true);
  });

  it('follows the playhead across clips without a selection or Edit mode', () => {
    const edits = clips.map((clip) => clip.edit);
    for (const ms of [0, 1999, 2000, 2999, 3000, NaN]) {
      expect(canSplitAtPlayhead(edits, layout.starts, layout.totalMs, ms)).toBe(false);
    }
    for (const ms of [750, 1998, 2200]) {
      expect(canSplitAtPlayhead(edits, layout.starts, layout.totalMs, ms)).toBe(true);
    }
    expect(canSplitAtPlayhead([], [], 0, 0)).toBe(false);
  });

  it.each([
    [1.25, 750.123],
    [1.1, 750],
  ])('does not split again at a rounded boundary at speed %s and playhead %s', (speed, timeMs) => {
    const original = {
      id: 'fractional',
      sourceKey: 'fractional-key',
      edit: { startMs: 500, endMs: 3500, speed },
    };
    const totalMs = (original.edit.endMs - original.edit.startMs) / speed;
    const first = clipSplitAnchor([original], { starts: [0], totalMs }, timeMs, () => 'r');
    const sourceMs = first!.split!.sourceMs;
    const boundary = (sourceMs - original.edit.startMs) / original.edit.speed;
    expect(boundary).toBeLessThan(timeMs);
    const halves = [
      { ...original, edit: { ...original.edit, endMs: sourceMs } },
      { ...original, id: 'r', edit: { ...original.edit, startMs: sourceMs } },
    ];
    const layout = { starts: [0, boundary], totalMs };
    const freshId = jest.fn(() => 'tiny');
    for (const at of [timeMs, boundary - 1e-10, boundary + 1e-10]) {
      expect(
        canSplitAtPlayhead(
          halves.map((clip) => clip.edit),
          layout.starts,
          totalMs,
          at,
        ),
      ).toBe(false);
      expect(clipSplitAnchor(halves, layout, at, freshId)).toBeNull();
    }
    expect(freshId).not.toHaveBeenCalled();
    expect(clipSplitAnchor(halves, layout, timeMs + 2, freshId)?.split).toBeDefined();
  });
});

describe('repeat Split at the same playhead against the preview layout', () => {
  type Clip = {
    id: string;
    sourceKey: string;
    edit: { startMs: number; endMs: number; speed: number };
  };
  let n = 0;
  const fresh = () => `half-${++n}`;
  /** Commit the anchor as the storage does: the clip's window is cut at `sourceMs`. */
  const commit = (clips: Clip[], anchor: ReturnType<typeof clipSplitAnchor>) => {
    const i = clips.findIndex((c) => c.id === anchor!.before);
    const c = clips[i];
    const { sourceMs, rightId } = anchor!.split!;
    return [
      ...clips.slice(0, i),
      { ...c, edit: { ...c.edit, endMs: sourceMs } },
      { ...c, id: rightId, edit: { ...c.edit, startMs: sourceMs } },
      ...clips.slice(i + 1),
    ];
  };
  const frameMsOf = (fps: number) => (clips: Clip[]) => clips.map(() => 1000 / fps);

  it('reproduces the S24 report: no fragment after splitting at 0:08.51 (30 fps, 1×)', () => {
    const clips: Clip[] = [
      { id: 'a', sourceKey: 'a', edit: { startMs: 0, endMs: 20_000, speed: 1 } },
      { id: 'b', sourceKey: 'b', edit: { startMs: 0, endMs: 21_900, speed: 1 } },
    ];
    const frames = frameMsOf(30);
    const timeMs = 8510;
    const first = clipSplitAnchor(
      clips,
      engineLayout(
        clips.map((c) => c.edit),
        30,
      ),
      timeMs,
      fresh,
      frames(clips),
    );
    expect(first?.split?.sourceMs).toBe(8510);
    const halves = commit(clips, first);
    const layout = engineLayout(
      halves.map((c) => c.edit),
      30,
    );
    // The engine cuts at frame 255 (8500 ms): the playhead is 10 ms into the right half.
    expect(layout.starts[1]).toBe(8500);
    const edits = halves.map((c) => c.edit);
    for (let tap = 0; tap < 3; tap++) {
      expect(canSplitAtPlayhead(edits, layout.starts, layout.totalMs, timeMs, frames(halves))).toBe(
        false,
      );
      expect(clipSplitAnchor(halves, layout, timeMs, fresh, frames(halves))).toBeNull();
    }
  });

  it.each([
    [1.25, 750.123],
    [1.1, 750],
  ])('reported fractional case: speed %s at %s ms after a 500 ms trim', (speed, timeMs) => {
    for (const whole of [Math.floor, Math.round]) {
      const clips: Clip[] = [
        { id: 'f', sourceKey: 'f', edit: { startMs: 500, endMs: 3500, speed } },
        { id: 'g', sourceKey: 'g', edit: { startMs: 0, endMs: 1000, speed: 1 } },
      ];
      const frames = frameMsOf(30);
      const before = engineLayout(
        clips.map((c) => c.edit),
        30,
        whole,
      );
      const halves = commit(clips, clipSplitAnchor(clips, before, timeMs, fresh, frames(clips)));
      const layout = engineLayout(
        halves.map((c) => c.edit),
        30,
        whole,
      );
      const edits = halves.map((c) => c.edit);
      expect(canSplitAtPlayhead(edits, layout.starts, layout.totalMs, timeMs, frames(halves))).toBe(
        false,
      );
      expect(clipSplitAnchor(halves, layout, timeMs, fresh, frames(halves))).toBeNull();
      // A frame and a bit past the boundary the preview shows is a real cut again.
      const later = layout.starts[1] + 1000 / 30 / speed + 2;
      expect(canSplitAtPlayhead(edits, layout.starts, layout.totalMs, later, frames(halves))).toBe(
        true,
      );
    }
  });

  it.each([24, 30, 60].flatMap((fps) => [0.5, 1, 1.1, 1.25, 2].map((speed) => ({ fps, speed }))))(
    'never leaves a sub-frame fragment at $fps fps, speed $speed',
    ({ fps, speed }) => {
      const frames = frameMsOf(fps);
      for (let timeMs = 300; timeMs < 2300; timeMs += 7.31) {
        for (const whole of [Math.floor, Math.round]) {
          const clips: Clip[] = [
            { id: 'p', sourceKey: 'p', edit: { startMs: 0, endMs: 517, speed: 1 } },
            {
              id: 'q',
              sourceKey: 'q',
              edit: { startMs: 123.4, endMs: 123.4 + 2400 * speed, speed },
            },
          ];
          const before = engineLayout(
            clips.map((c) => c.edit),
            fps,
            whole,
          );
          const anchor = clipSplitAnchor(clips, before, timeMs, fresh, frames(clips));
          if (!anchor) continue;
          const halves = commit(clips, anchor);
          // Each half keeps at least one whole source frame, so the engine never pads a fragment.
          for (const h of halves) {
            const f = (ms: number) => Math.round((ms * fps) / 1000);
            expect(f(h.edit.endMs) - f(h.edit.startMs)).toBeGreaterThanOrEqual(1);
          }
          const layout = engineLayout(
            halves.map((c) => c.edit),
            fps,
            whole,
          );
          const edits = halves.map((c) => c.edit);
          expect(
            canSplitAtPlayhead(edits, layout.starts, layout.totalMs, timeMs, frames(halves)),
          ).toBe(false);
          expect(clipSplitAnchor(halves, layout, timeMs, fresh, frames(halves))).toBeNull();
          // Undo rejoins: the original is split-able there again; Redo's halves are not.
          expect(
            canSplitAtPlayhead(
              clips.map((c) => c.edit),
              before.starts,
              before.totalMs,
              timeMs,
              frames(clips),
            ),
          ).toBe(true);
        }
      }
    },
  );
});
