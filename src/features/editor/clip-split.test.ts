import { describe, expect, it, jest } from '@jest/globals';

import { anchorForExactPlayhead } from '@/core/clip-anchor';
import { type Engine, engineFrame, engineLayout } from '@/test-support/engine-layout';
import { sourceAtTime, timeAtSource } from '@/utils/segment-window';

import {
  canSplitAtPlayhead,
  canSplitClip,
  clipSplitAnchor,
  keptAtSplit,
  type KeptPlayhead,
  lastFrameAt,
  placeKept,
  playheadAtSource,
  settleKept,
  sourceFrameMs,
} from './clip-split';
import { clipIndexAt, timelineLayout } from './timeline-geometry';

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
    // The cut is stored on the whole frame the preview cuts at: frame 255.
    expect(first?.split?.sourceMs).toBe(8500);
    const halves = commit(clips, first);
    const layout = engineLayout(
      halves.map((c) => c.edit),
      30,
    );
    // The playhead is 10 ms into the right half.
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

describe('Split, Undo, Redo with the playhead kept on its source moment (Clips view)', () => {
  type Clip = {
    id: string;
    uri: string;
    sourceKey: string;
    edit: { startMs: number; endMs: number; speed: number };
  };
  const fps = 30;
  const frames = (clips: Clip[]) => clips.map(() => 1000 / fps);
  const edits = (clips: Clip[]) => clips.map((c) => c.edit);
  /** The editor keeps the playhead in the clip under it, on the same moment of its source: placed
   * on the layout from the clips' lengths, then again once the preview reports its starts. */
  const keepThrough = (
    before: Clip[],
    after: Clip[],
    timeMs: number,
    whole: (ms: number) => number,
  ) => {
    const was = engineLayout(edits(before), fps, whole);
    const i = clipIndexAt(was.starts, timeMs);
    const e = before[i].edit;
    const keep = {
      id: before[i].id,
      uri: before[i].uri,
      index: i,
      sourceMs: sourceAtTime(e, was.starts[i], Math.max(was.starts[i], timeMs), 1000 / fps),
    };
    const computed = timelineLayout(
      after.map((c) => (c.edit.endMs - c.edit.startMs) / c.edit.speed),
      null,
    );
    const placed = playheadAtSource(after, computed, keep, frames(after)) ?? timeMs;
    const at =
      playheadAtSource(after, engineLayout(edits(after), fps, whole), keep, frames(after)) ??
      placed;
    return { at, sourceMs: keep.sourceMs };
  };

  it.each([
    { speed: 1.25, startMs: 500, endMs: 3500, timeMs: 750.123 },
    { speed: 1.1, startMs: 416.67, endMs: 6000, timeMs: 3925 },
    { speed: 1, startMs: 500, endMs: 3500, timeMs: 513 },
  ])(
    'Undo/Redo at $speed× keep the cut and leave Split disabled at the restored boundary',
    ({ speed, startMs, endMs, timeMs }) => {
      for (const whole of [Math.floor, Math.round]) {
        const original: Clip[] = [
          { id: 'a', uri: 'a.mp4', sourceKey: 'a', edit: { startMs, endMs, speed } },
          { id: 'b', uri: 'b.mp4', sourceKey: 'b', edit: { startMs: 0, endMs: 1000, speed: 1 } },
        ];
        const before = engineLayout(edits(original), fps, whole);
        const anchor = clipSplitAnchor(original, before, timeMs, () => 'r', frames(original));
        const cut = anchor!.split!.sourceMs;
        const halves: Clip[] = [
          { ...original[0], edit: { ...original[0].edit, endMs: cut } },
          { ...original[0], id: 'r', edit: { ...original[0].edit, startMs: cut } },
          original[1],
        ];
        const split = engineLayout(edits(halves), fps, whole);
        // After the Split the playhead is at the cut, or on the preview's boundary.
        for (const afterSplit of [timeMs, split.starts[1]]) {
          const { at: undone, sourceMs: moment } = keepThrough(halves, original, afterSplit, whole);
          // Undo removes the right half's id: the moment stays, in the rejoined clip.
          expect(undone).toBeCloseTo(
            timeAtSource(original[0].edit, before.starts[0], moment, 1000 / fps),
            6,
          );
          expect(
            canSplitAtPlayhead(
              edits(original),
              before.starts,
              before.totalMs,
              undone,
              frames(original),
            ),
          ).toBe(true);
          const { at: redone } = keepThrough(original, halves, undone, whole);
          // Redo puts it back on the boundary the Split left it on (Copilot's 1.25× case went to
          // 719.333, a frame into the left half, instead of 746).
          if (afterSplit === split.starts[1]) expect(redone).toBe(split.starts[1]);
          expect(
            canSplitAtPlayhead(edits(halves), split.starts, split.totalMs, redone, frames(halves)),
          ).toBe(false);
          expect(clipSplitAnchor(halves, split, redone, () => 'tiny', frames(halves))).toBeNull();
        }
      }
    },
  );
});

describe('the playhead after a Split, before and after the preview rebuilds', () => {
  type Clip = {
    id: string;
    uri: string;
    sourceKey: string;
    edit: { startMs: number; endMs: number; speed: number };
  };
  const fps = 30;
  const frames = (clips: Clip[]) => clips.map(() => 1000 / fps);
  const edits = (clips: Clip[]) => clips.map((c) => c.edit);
  // The clips' lengths, as the editor lays them out until the rebuilt preview reports its starts.
  const provisional = (clips: Clip[]) =>
    timelineLayout(
      clips.map((c) => (c.edit.endMs - c.edit.startMs) / c.edit.speed),
      null,
    );
  const canSplit = (clips: Clip[], layout: ReturnType<typeof provisional>, at: number) =>
    canSplitAtPlayhead(edits(clips), layout.starts, layout.totalMs, at, frames(clips));

  it.each([Math.floor, Math.round])(
    'is on the right half at each layout, so Split stays off (three 517 ms trims, %p)',
    (whole) => {
      const trimmed = (id: string): Clip => ({
        id,
        uri: `${id}.mp4`,
        sourceKey: id,
        edit: { startMs: 0, endMs: 517, speed: 1 },
      });
      const q: Clip = {
        id: 'q',
        uri: 'q.mp4',
        sourceKey: 'q',
        edit: { startMs: 0, endMs: 4000, speed: 1 },
      };
      const clips = [trimmed('p1'), trimmed('p2'), trimmed('p3'), q];
      const before = engineLayout(edits(clips), fps, whole);
      const tap = before.starts[3] + 510;
      const anchor = clipSplitAnchor(clips, before, tap, () => 'r', frames(clips))!;
      const cut = anchor.split!.sourceMs;
      expect(cut).toBe(500);
      let keep: KeptPlayhead | null = keptAtSplit(anchor.split!);
      let playhead = tap;
      const step = (s: { keep: KeptPlayhead | null; at: number | null }) => {
        keep = s.keep;
        if (s.at !== null) playhead = s.at;
      };

      // A change of the clips before the halves show (a pending edit landing) waits for them.
      step(placeKept(keep, [...clips], provisional(clips), frames(clips), 0));
      expect(keep).not.toBeNull();
      expect(playhead).toBe(tap);

      const halves: Clip[] = [
        ...clips.slice(0, 3),
        { ...q, edit: { ...q.edit, endMs: cut } },
        { ...q, id: 'r', edit: { ...q.edit, startMs: cut } },
      ];
      // On the clips' lengths, the right half starts 1551 + 500 in, not the engine's 1599 + 500.
      const lengths = provisional(halves);
      expect(lengths.starts[4]).toBe(2051);
      step(placeKept(keep!, halves, lengths, frames(halves), 10));
      expect(playhead).toBe(lengths.starts[4]);
      expect(canSplit(halves, lengths, playhead)).toBe(false);

      const engine = engineLayout(edits(halves), fps, whole);
      step(settleKept(keep!, halves, engine, frames(halves), 20, playhead));
      expect(keep).toBeNull();
      expect(playhead).toBe(engine.starts[4]);
      expect(canSplit(halves, engine, playhead)).toBe(false);
    },
  );
});

describe('Split and the exact + before the frame rate is known', () => {
  // A 10 fps import (Android keeps lower rates), probed later. A guessed 30 fps grid would cut at
  // 33.333 ms, and Android's one-frame minimum would pad that half to 100 ms over the right half.
  const clip = { id: 'ten', sourceKey: 'ten', edit: { startMs: 0, endMs: 2000, speed: 1 } };
  const layout = { starts: [0], totalMs: 2000 };

  it('cuts nothing while the rate is unknown, and on its own grid once probed', () => {
    const unknown = [sourceFrameMs(null)];
    for (const at of [35, 950]) {
      expect(canSplitAtPlayhead([clip.edit], layout.starts, layout.totalMs, at, unknown)).toBe(
        false,
      );
    }
    const freshId = jest.fn(() => 'r');
    expect(clipSplitAnchor([clip], layout, 950, freshId, unknown)).toBeNull();
    // The exact + goes to the nearer clip edge rather than cutting on a guessed grid.
    expect(
      anchorForExactPlayhead([clip], layout.starts, layout.totalMs, 35, freshId, unknown),
    ).toEqual({ before: 'ten' });
    expect(freshId).not.toHaveBeenCalled();

    const ten = [sourceFrameMs(10)];
    expect(ten).toEqual([100]);
    expect(canSplitAtPlayhead([clip.edit], layout.starts, layout.totalMs, 35, ten)).toBe(false);
    expect(clipSplitAnchor([clip], layout, 960, freshId, ten)?.split?.sourceMs).toBe(1000);
  });
});

describe('the playhead kept on a slowed clip whose slot is fractional', () => {
  const fps = 30;
  const f = 1000 / fps;
  /** The source frame the preview shows at `timeMs` (Android's `frameStartMs` floors the index;
   * AVPlayer shows the frame that started at or before it). */
  const shownFrame = (
    edit: { startMs: number; speed: number },
    layout: { starts: readonly number[] },
    timeMs: number,
  ) => Math.floor((sourceAtTime(edit, layout.starts[0], timeMs, f) * fps) / 1000 + 1e-6);

  it.each([
    // Copilot's case: a two-frame half at 0.5× has a 133 ms slot (133.333 floored); its second
    // frame starts at 66.667, past the old cap of 133 - 66.667.
    { startMs: 1000, endMs: 1000 + 2 * f, speed: 0.5 },
    { startMs: 1000, endMs: 1000 + 3 * f, speed: 0.5 },
    { startMs: 500, endMs: 500 + 5 * f, speed: 0.75 },
    { startMs: 0, endMs: 7 * f, speed: 0.25 },
    { startMs: 400, endMs: 400 + 4 * f, speed: 1.25 },
  ])('stays on each source frame of [$startMs, $endMs] at $speed×', (edit) => {
    const clip = { id: 'c', uri: 'c.mp4', edit };
    const next = { id: 'n', uri: 'n.mp4', edit: { startMs: 0, endMs: 1000, speed: 1 } };
    const clips = [clip, next];
    const layout = engineLayout(
      clips.map((c) => c.edit),
      fps,
    );
    const first = Math.round(edit.startMs / f);
    const last = Math.round(edit.endMs / f) - 1;
    for (let k = first; k <= last; k++) {
      const at = playheadAtSource(clips, layout, { id: 'c', sourceMs: k * f }, [f, f]);
      expect(at).not.toBeNull();
      expect(at!).toBeLessThan(layout.starts[1]);
      expect(shownFrame(edit, layout, at!)).toBe(k);
    }
    // A moment late in the last frame, past the floored slot, is on that frame, not the next clip.
    const end = playheadAtSource(clips, layout, { id: 'c', sourceMs: edit.endMs - 0.1 }, [f, f]);
    expect(end!).toBeLessThan(layout.starts[1]);
    expect(shownFrame(edit, layout, end!)).toBe(last);
  });
});

describe('a legacy fractional window, as each engine snaps it', () => {
  const fps = 30;
  const f = 1000 / fps;
  /** This module and its window maths as loaded on `engine`'s platform. */
  const loadOn = (engine: Engine) => {
    let loaded!: typeof import('./clip-split') & typeof import('@/utils/segment-window');
    jest.isolateModules(() => {
      jest.doMock('@/utils/engine-rounding', () => ({ WHOLE_MS_BEFORE_FRAME: engine === 'ios' }));
      loaded = {
        ...jest.requireActual<typeof import('./clip-split')>('./clip-split'),
        ...jest.requireActual<typeof import('@/utils/segment-window')>('@/utils/segment-window'),
      };
    });
    return loaded;
  };

  it.each<Engine>(['android', 'ios'])(
    'cuts at the source frame the %s preview shows (a window from 416.6 ms)',
    (engine) => {
      const m = loadOn(engine);
      const clip = {
        id: 'a',
        uri: 'a.mp4',
        sourceKey: 'a',
        edit: { startMs: 416.6, endMs: 3000, speed: 1 },
      };
      const next = {
        id: 'b',
        uri: 'b.mp4',
        sourceKey: 'b',
        edit: { startMs: 0, endMs: 1000, speed: 1 },
      };
      const clips = [clip, next];
      const frames = [f, f];
      const layout = engineLayout(
        clips.map((c) => c.edit),
        fps,
        Math.floor,
        engine,
      );
      // Android snaps 416.6 to frame 12 (400 ms); iOS rounds it to 417 first, then frame 13.
      const shownStart = engineFrame(clip.edit.startMs, fps, engine) * f;
      expect(shownStart).toBeCloseTo(engine === 'ios' ? 433.333 : 400, 3);
      expect(m.snapToFrame(clip.edit.startMs, f)).toBeCloseTo(shownStart, 3);
      const timeMs = 1000;
      expect(m.sourceAtTime(clip.edit, 0, timeMs, f)).toBeCloseTo(shownStart + timeMs, 3);

      const anchor = m.clipSplitAnchor(clips, layout, timeMs, () => 'r', frames);
      const cut = anchor!.split!.sourceMs;
      expect(cut).toBeCloseTo(shownStart + timeMs, 3);
      const halves = [
        { ...clip, edit: { ...clip.edit, endMs: cut } },
        { ...clip, id: 'r', edit: { ...clip.edit, startMs: cut } },
        next,
      ];
      const after = engineLayout(
        halves.map((c) => c.edit),
        fps,
        Math.floor,
        engine,
      );
      // The cut is where the playhead was: the right half starts under it.
      expect(after.starts[1]).toBe(timeMs);
      const edits = halves.map((c) => c.edit);
      expect(m.canSplitAtPlayhead(edits, after.starts, after.totalMs, timeMs, [f, f, f])).toBe(
        false,
      );
      expect(m.playheadAtSource(halves, after, { id: 'r', sourceMs: cut }, [f, f, f])).toBe(timeMs);
    },
  );
});

describe('the playhead kept on one of two clips of the same file', () => {
  const fps = 30;
  const f = 1000 / fps;
  const layoutOf = (clips: { edit: { startMs: number; endMs: number; speed: number } }[]) =>
    engineLayout(
      clips.map((c) => c.edit),
      fps,
    );

  it('stays in a trimmed clip whose next neighbour overlaps it rather than continuing it', () => {
    // The same video imported twice, both from source 0; a Redo trims the first to 1000 ms.
    const clips = [
      { id: 'a', uri: 'v.mp4', edit: { startMs: 0, endMs: 1000, speed: 1 } },
      { id: 'b', uri: 'v.mp4', edit: { startMs: 0, endMs: 3000, speed: 1 } },
    ];
    const layout = layoutOf(clips);
    const at = playheadAtSource(clips, layout, { id: 'a', sourceMs: 1500 }, [f, f]);
    expect(at).not.toBeNull();
    expect(at!).toBeLessThan(layout.starts[1]);
    expect(at!).toBeCloseTo(1000 - f, 3);
  });

  it('stays in a trimmed clip whose previous neighbour overlaps it rather than leading into it', () => {
    const clips = [
      { id: 'b', uri: 'v.mp4', edit: { startMs: 0, endMs: 3000, speed: 1 } },
      { id: 'a', uri: 'v.mp4', edit: { startMs: 2000, endMs: 3000, speed: 1 } },
    ];
    const layout = layoutOf(clips);
    const at = playheadAtSource(clips, layout, { id: 'a', sourceMs: 500 }, [f, f]);
    expect(at).toBe(layout.starts[1]);
  });

  it('still moves to the other half of a split, whose window continues it', () => {
    const clips = [
      { id: 'a', uri: 'v.mp4', edit: { startMs: 0, endMs: 1000, speed: 1 } },
      { id: 'b', uri: 'v.mp4', edit: { startMs: 1000, endMs: 3000, speed: 1 } },
    ];
    const layout = layoutOf(clips);
    expect(playheadAtSource(clips, layout, { id: 'a', sourceMs: 1500 }, [f, f])).toBe(
      layout.starts[1] + 500,
    );
  });
});

describe('the playhead after an end trim (#369)', () => {
  const fps = 30;
  const f = 1000 / fps;
  /** The frame a paused seek to `timeMs` shows on iOS: the native seek rounds to the nearest µs,
   * and the composition renders that exact time, showing the frame that started at or before it.
   * Exact (no float slack). */
  const iosShown = (
    first: number,
    slotStartMs: number,
    speed: [number, number],
    timeMs: number,
  ) => {
    const us = BigInt(Math.round(timeMs * 1000) - slotStartMs * 1000);
    return first + Number((us * BigInt(speed[0] * fps)) / BigInt(speed[1] * 1_000_000));
  };

  it.each<[Engine, number, [number, number]]>([
    ['ios', 1266.667, [1, 1]],
    ['ios', 1266.667, [11, 10]],
    ['ios', 0, [5, 4]],
    ['ios', 1266.667, [5, 4]],
    ['ios', 1250, [1, 2]],
    ['android', 1266.667, [1, 1]],
    ['android', 1266.667, [11, 10]],
    ['android', 0, [5, 4]],
    ['android', 1250, [1, 2]],
  ])('shows the last output frame of each grip end on %s (start %s, speed %j)', (engine, s, sp) => {
    let m!: typeof import('./clip-split');
    jest.isolateModules(() => {
      jest.doMock('@/utils/engine-rounding', () => ({ WHOLE_MS_BEFORE_FRAME: engine === 'ios' }));
      m = jest.requireActual<typeof import('./clip-split')>('./clip-split');
    });
    const speed = sp[0] / sp[1];
    // A 30 fps clip on a 30 fps canvas: sped up, it's past the canvas rate.
    const sped = sp[0] > sp[1];
    const lead = { startMs: 0, endMs: 1234.5, speed: 1 };
    const first = engineFrame(s, fps, engine);
    for (let n = first + 2; n < first + 200; n++) {
      // A trim grip stores its frame in whole ms (`timeline-geometry` snapToFrame).
      const edit = { startMs: s, endMs: Math.round(n * f), speed };
      const layout = engineLayout([lead, edit, lead], fps, Math.floor, engine);
      const slot = layout.starts[1];
      const slotMs = layout.starts[2] - slot;
      // The last canvas frame starting inside the slot (k / 30 s < slotMs), in integers.
      const tick = Math.floor((slotMs * fps - 1) / 1000);
      // What playback and the export end on: the source frame under the last canvas frame (iOS
      // renders each canvas frame's exact time). At 1× and slower, the last source frame.
      const last = first + Math.floor((tick * sp[0]) / sp[1]);
      if (!sped) expect(last).toBe(engineFrame(edit.endMs, fps, engine) - 1);
      const at = m.lastFrameAt(edit, slot, f, f);
      expect(at).toBeLessThan(layout.starts[2]);
      if (engine === 'ios') expect(iosShown(first, slot, sp, at)).toBe(last);
      // Android's `frameStartMs`: sped past the canvas, on the canvas grid from the slot's start
      // (whatever frame its composition shows there, the seek can't land later in the slot);
      // otherwise on the source frame grid.
      else if (sped) expect(Math.floor((at - slot) / f + 1e-6)).toBe(tick);
      else expect(Math.floor(((first * f + (at - slot) * speed) * fps) / 1000 + 1e-6)).toBe(last);
      // At the canvas rate, where the last source frame starts, as without the canvas.
      if (sp[0] === sp[1]) expect(m.lastFrameAt(edit, slot, f)).toBe(at);
    }
  });

  it('is not the slot end less a frame (the reported 1× case: grip at 19733 ms)', () => {
    const edit = { startMs: 1266.667, endMs: 19733, speed: 1 };
    // Frames 38 to 591 play; 591 starts 553 frames in (18433.333 ms), here rounded up to the µs.
    // The old placement landed 0.33 ms before it.
    expect(lastFrameAt(edit, 0, f, f)).toBe(18433.334);
    expect((edit.endMs - edit.startMs - f) / edit.speed).toBeLessThan(553 * f);
  });

  it.each([
    // The iPhone case: frames 0 to 204 kept, a 5466 ms slot. Its last canvas frame starts at
    // 5433.333 ms, on source 6791.667 (frame 203); frame 204 (from 6800, 5440 ms) never plays.
    [6833, 5433.334, 203, 5440],
    // Frames 0 to 223, a 5973 ms slot: the last canvas frame is on 223, after its start.
    [7467, 5966.667, 223, 5946.667],
  ])(
    'at 1.25× ends on the frame the canvas plays last (grip at %s ms)',
    (endMs, at, frame, old) => {
      const edit = { startMs: 0, endMs, speed: 1.25 };
      expect(lastFrameAt(edit, 0, f, f)).toBe(at);
      expect(Math.floor((at * 1.25) / f)).toBe(frame);
      // The last source frame's start, where the playhead went before.
      expect(lastFrameAt(edit, 0, f)).toBe(old);
    },
  );

  it.each([
    ['exact', 1001 / 30],
    ['probed (29.97 fps)', 1000 / 29.97],
  ])('ends a 29.97 fps clip at 1× on the frame the canvas plays last (%s frame)', (_, frame) => {
    // Frames 0 to 1001 kept, a 33433 ms slot. Its last 30 fps canvas frame starts at 33400 ms,
    // on source frame 1000; frame 1001 starts at 33400.033 and never plays.
    const edit = { startMs: 0, endMs: 33433, speed: 1 };
    const at = lastFrameAt(edit, 0, frame, f);
    expect(at).toBe(33400);
    expect(Math.floor(at / frame)).toBe(1000);
    // Android's seek, on the source grid below the canvas rate, snaps to frame 1000's start.
    expect(Math.floor((at * 29.97) / 1000 + 1e-6)).toBe(1000);
    // The last source frame's start, where the playhead went before.
    expect(lastFrameAt(edit, 0, frame)).toBeGreaterThan(33400.03);
  });
});
