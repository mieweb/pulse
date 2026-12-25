import { expect, it } from '@jest/globals';
import { makeFollowTrack, sliceFollowTrack } from '@/core/media/callout-follow';
import { stabilizationGeometry } from '@/core/media/stabilization-follow';
import type { Callout } from '@/db/callouts';
import type { Segment } from '@/db/schema';
import { makeExportOverlays } from '@/features/export/export-overlays';
import { trimCallout } from '@/core/media/callout';
import {
  calloutAnchor,
  calloutLaneTime,
  calloutSourceWindow,
  calloutTimeAtOffset,
  inCalloutReviewRange,
  layoutCallouts,
  timelineFollowSample,
} from './callout-timing';
import type { EditorClip } from './use-editor-draft';

const trimmed = {
  id: 'trimmed',
  sourceMs: 8000,
  edit: { startMs: 1000, endMs: 5000, speed: 2 },
} as EditorClip;
const other = {
  id: 'other',
  sourceMs: 3000,
  edit: { startMs: 0, endMs: 3000, speed: 1 },
} as EditorClip;
const clipOrder = [other, trimmed];
const layout = { starts: [0, 3000], totalMs: 5000 };
const frames = [40, 40];
const arrow: Callout = {
  id: 'arrow',
  type: 'arrow',
  clipId: trimmed.id,
  x: 0.4,
  y: 0.8,
  startMs: 2000,
  endMs: 4400,
};

it('captures the source frame and beat end under the playhead of a trimmed, sped-up clip', () => {
  const anchor = calloutAnchor(3500, clipOrder, layout)!;
  expect(calloutSourceWindow(anchor, frames[1])).toEqual({
    clip: trimmed,
    frameMs: 40,
    startMs: 2000,
    endMs: 5000,
  });
  expect(calloutAnchor(3000, clipOrder, layout)?.clip.id).toBe(trimmed.id);
  expect(calloutAnchor(5000, clipOrder, layout)).toBeNull();
});

it('ends automatic spotlight bars at terminal loss while retaining their review and retarget frames', () => {
  const follow = makeFollowTrack(
    {
      startMs: 0,
      endMs: 3000,
      referenceMs: 0,
      referenceX: 0.3,
      referenceY: 0.4,
      video: { width: 1080, height: 1920, rotation: 0 },
    },
    [
      [0, 0.3, 0.4, 1, true],
      [500, 0.3, 0.4, 0.1, false],
      [900, 0.5, 0.6, 1, true],
      [2160, 0.5, 0.6, 0, false],
    ],
  );
  const legacy = { ...arrow, clipId: other.id, startMs: 0, endMs: 3000, frameMs: 40, follow };
  const current = { ...legacy, endMode: 'automatic' as const, endMs: 2160 };
  const layout = { starts: [0], totalMs: 3000 };
  for (const c of [legacy, current]) {
    const [item] = layoutCallouts([c], [other], layout);
    expect(item).toMatchObject({
      startMs: 0,
      endMs: 2160,
      reviewEndMs: 3000,
      terminalLossMs: 2160,
      review: [
        { startMs: 500, endMs: 900 },
        { startMs: 2160, endMs: 3000 },
      ],
    });
    expect(calloutLaneTime(item, 2159, 0.1)).toBe(2159);
    expect(calloutLaneTime(item, 2160, 0.1)).toBeUndefined();
    expect(timelineFollowSample(item, 2600)).toMatchObject({ locked: false, confidence: 0 });
    expect(inCalloutReviewRange(item, 2600)).toBe(true);
    expect(inCalloutReviewRange(item, 3000)).toBe(false);
  }
  // End here is an authored override.
  const [manual] = layoutCallouts([{ ...legacy, endMode: 'manual' }], [other], layout);
  expect(manual).toMatchObject({ endMs: 3000, terminalLossMs: 2160 });
  expect(calloutLaneTime(manual, 2600, 0.1)).toBe(2600);

  // A trimmed copy can contain only samples from the old review tail. It has a
  // single selectable marker and retains review, even though no picture is painted.
  const tailClip = { ...other, edit: { ...other.edit, startMs: 2400 } };
  const [tail] = layoutCallouts([current], [tailClip], { starts: [0], totalMs: 600 });
  expect(tail).toMatchObject({ startMs: 0, endMs: 0, reviewEndMs: 600, terminalLossMs: 0 });
  expect(calloutLaneTime(tail, 100, 0.1)).toBe(0);
  expect(calloutLaneTime(tail, 500, 0.1)).toBeUndefined();
  expect(timelineFollowSample(tail, 500)?.locked).toBe(false);
});

it('maps a detected source end back to timeline time, including after a reorder and trim', () => {
  expect(layoutCallouts([arrow], clipOrder, layout, frames)[0]).toMatchObject({
    startMs: 3500,
    endMs: 4700,
  });
  const shortened = { ...trimmed, edit: { ...trimmed.edit, startMs: 2400, endMs: 4000 } };
  expect(
    layoutCallouts([arrow], [shortened, other], { starts: [0, 800], totalMs: 3800 }, frames)[0],
  ).toMatchObject({ startMs: 0, endMs: 800 });
  expect(layoutCallouts([arrow], [other], { starts: [0], totalMs: 3000 }, frames)).toEqual([]);
});

it('retains a fast tap across a slow source probe and persists its frame-snapped window', () => {
  const clip = { ...trimmed, edit: { ...trimmed.edit, startMs: 1015, speed: 1 } };
  const layout = { starts: [0], totalMs: 4000 };
  const at = calloutAnchor(35, [clip], layout)!;
  expect(calloutSourceWindow(at, NaN)).toBeNull();
  const placed = calloutSourceWindow(at, 1000 / 30)!;
  expect(placed).toMatchObject({ startMs: 1035, endMs: 5000, frameMs: 1000 / 30 });
  // A reopened editor can draw the saved position even before its own probe answers.
  const saved = { ...arrow, startMs: placed.startMs, endMs: placed.endMs, frameMs: placed.frameMs };
  expect(layoutCallouts([saved], [clip], layout, [NaN])[0]?.startMs).toBe(35);
  const legacy = { ...saved, frameMs: undefined };
  expect(layoutCallouts([legacy], [clip], layout, [NaN])).toEqual([]);
  expect(layoutCallouts([legacy], [clip], layout, [1000 / 30])[0]?.startMs).toBe(35);
});

it('maps VFR positions and per-frame confidence through speed and trim and flags unanalysed extensions', () => {
  const clip = { ...trimmed, edit: { ...trimmed.edit, startMs: 1000 } };
  const tracked: Callout = {
    ...arrow,
    startMs: 1000,
    endMs: 3400,
    follow: makeFollowTrack(
      {
        referenceMs: 1600,
        referenceX: 0.6,
        referenceY: 0.5,
        startMs: 1100,
        endMs: 3000,
        video: { width: 1080, height: 1920, rotation: 0 },
      },
      [
        [990, 0.2, 0.4, 1, true], // the picture shown at 1100
        [1600, 0.6, 0.5, 0.99, true],
        [2140, 0.6, 0.5, 0.22, false],
        [2340, 0.6, 0.5, 0.15, false],
        [2700, 0.8, 0.7, 0.95, true],
      ],
    ),
  };
  const laid = layoutCallouts([tracked], [other, clip], layout, frames)[0];
  expect(laid.review).toEqual([
    { startMs: 3000, endMs: 3050 },
    { startMs: 3570, endMs: 3850 },
    { startMs: 4000, endMs: 4200 },
  ]);
  expect(laid.motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
    [3000, true],
    [3300, true],
    [3850, true],
    [4000, false],
  ]);
  expect(laid.terminalLossMs).toBe(4000);
  expect(timelineFollowSample(laid, 3049)).toMatchObject({ x: 0.2, confidence: 0, locked: false });
  expect(timelineFollowSample(laid, 3299)).toMatchObject({ x: 0.2, confidence: 1, locked: true });
  expect(timelineFollowSample(laid, 3670)).toMatchObject({
    x: 0.6,
    confidence: 0.15,
    locked: false,
  });
  expect(timelineFollowSample(laid, 4199)).toMatchObject({ x: 0.8, confidence: 0, locked: false });
  expect(timelineFollowSample(laid, 4200)).toBeUndefined();

  const shortened = { ...clip, edit: { ...clip.edit, startMs: 2200 } };
  const later = layoutCallouts([tracked], [shortened], { starts: [0], totalMs: 600 }, frames)[0];
  expect(later.motion?.[0]).toMatchObject({ ms: 0, x: 0.6, y: 0.5, visible: true });
  expect(later.review?.[0]).toEqual({ startMs: 0, endMs: 250 });

  // The same held picture starts a terminal loss if the beat ends on the reacquisition.
  const cut = layoutCallouts([tracked], [shortened], { starts: [0], totalMs: 250 }, frames)[0];
  expect(cut.motion).toEqual([{ ms: 0, x: 0.6, y: 0.5, visible: false }]);
  expect(cut.terminalLossMs).toBe(0);
  expect(cut.review).toEqual([{ startMs: 0, endMs: 250 }]);
  expect(timelineFollowSample(cut, 249.99)).toMatchObject({
    confidence: 0.15,
    x: 0.6,
    y: 0.5,
    visible: true, // The in-crop position remains available to Stop following.
  });

  // An authored end inside that same gap also hides at its first source PTS, at 2× speed.
  const [shortCallout] = layoutCallouts([{ ...tracked, endMs: 2540 }], clipOrder, layout, frames);
  expect(shortCallout.terminalLossMs).toBe(3570);
  expect(shortCallout.motion?.at(-1)).toMatchObject({ ms: 3570, visible: false });
  expect(shortCallout.endMs).toBe(3770);
});

it('places and trims on the held frame and keeps the arrow with that frame through speed edits', () => {
  const clip = { ...other, merge: { ...other.merge, endMs: 3000, holdEndMs: 4000 } };
  const at = { clip, offsetMs: 5000, beatMs: 7000 };
  const placed = calloutSourceWindow(at, 40);
  expect(placed).toMatchObject({ startMs: 5000, endMs: 7000, holdAtMs: 3000 });
  const saved = { ...arrow, clipId: clip.id, ...placed! };
  const trimmedEnd = calloutTimeAtOffset({ ...at, offsetMs: 6000 }, 40);
  const shortened = trimCallout(saved, 'endMs', trimmedEnd)!;
  const sped = { ...clip, edit: { ...clip.edit, speed: 2 } };
  const timing = layoutCallouts([shortened], [sped], { starts: [0], totalMs: 5500 });
  expect(timing).toMatchObject([{ startMs: 3500, endMs: 4500 }]);
  const previousFrame = { ...sped, merge: { ...sped.merge, endMs: 2000, holdEndMs: 2000 } };
  expect(layoutCallouts([shortened], [previousFrame], { starts: [0], totalMs: 3000 })).toEqual([]);
});

it('moves across the motion/hold boundary and hides dormant source callouts during the hold', () => {
  const clip = { ...trimmed, merge: { ...trimmed.merge, endMs: 5000, holdEndMs: 3000 } };
  const at = { clip, offsetMs: 500, beatMs: 5000 };
  const placed = calloutSourceWindow(at, 40)!;
  expect(placed).toMatchObject({ startMs: 2000, endMs: 8000, holdAtMs: 5000 });
  const crossing = { ...arrow, ...placed };
  const timeline = { starts: [0], totalMs: 5000 };
  expect(layoutCallouts([crossing], [clip], timeline)).toMatchObject([
    { startMs: 500, endMs: 5000 },
  ]);
  // Extending the motion to a different source frame hides only the saved frozen portion.
  // Undoing the edit shows it again, with no write to the callout row.
  const differentEnd = {
    ...clip,
    edit: { ...clip.edit, endMs: 7000 },
    merge: { ...clip.merge, endMs: 7000, holdEndMs: 0 },
  };
  expect(layoutCallouts([crossing], [differentEnd], { starts: [0], totalMs: 3000 })).toMatchObject([
    { startMs: 500, endMs: 2000 },
  ]);
  expect(layoutCallouts([crossing], [clip], timeline)).toMatchObject([
    { startMs: 500, endMs: 5000 },
  ]);
  const motionEnd = calloutTimeAtOffset({ ...at, offsetMs: 1500 }, 40);
  const motion = trimCallout(crossing, 'endMs', motionEnd)!;
  expect(motion).not.toHaveProperty('holdAtMs');
  expect(motion.endMs).toBe(4000);
  const holdEnd = calloutTimeAtOffset({ ...at, offsetMs: 3000 }, 40);
  expect(trimCallout(motion, 'endMs', holdEnd)).toMatchObject({ endMs: 6000, holdAtMs: 5000 });
  expect(trimCallout(motion, 'startMs', holdEnd)).toBeNull();
  expect(
    layoutCallouts([{ ...arrow, startMs: 5500, endMs: 7500 }], [clip], timeline, [40]),
  ).toEqual([]);
});

it('uses the final moving source PTS for a matching held picture in preview and export', () => {
  const edit = { ...other.edit, speed: 2, flipped: true, rotation: 0 };
  const clip = { ...other, edit, merge: { ...other.merge, endMs: 3000, holdEndMs: 2000 } };
  const layout = { starts: [0], totalMs: 3500 };
  const meta = {
    startMs: 1000,
    endMs: 4800,
    referenceMs: 1000,
    referenceX: 0.5,
    referenceY: 0.4,
    video: { width: 1080, height: 1920, rotation: 0 },
  };
  const lastPTS = 2973.25; // VFR: no frame at the source out-point.
  const track = (lockedAtEnd: boolean): Callout => ({
    ...arrow,
    clipId: clip.id,
    sourceLineage: clip.id,
    startMs: meta.startMs,
    endMs: meta.endMs,
    endMode: 'manual',
    holdAtMs: 3000,
    frameMs: 40,
    follow: makeFollowTrack(meta, [
      [1000, 0.5, 0.4, 1, true],
      [lastPTS, 0.75, 0.4, 0.9, lockedAtEnd],
      // A path saved before trimming the source can contain actual frames beyond its new out-point.
      [3000, 0.9, 0.6, 1, true],
    ]),
  });
  for (const lockedAtEnd of [true, false]) {
    const item = track(lockedAtEnd);
    const [preview] = layoutCallouts([item], [clip], layout);
    const row = {
      id: clip.id,
      originalFilename: 'moving.mp4',
      durationMs: 5000,
      holdEndMs: 2000,
      editState: JSON.stringify(edit),
      callouts: JSON.stringify([item]),
    } as Segment;
    expect(makeExportOverlays([row]).callouts).toEqual([preview]);
    expect(preview.endMs).toBe(3300); // 1500ms of motion at 2× plus 1800ms on the frozen picture.
    expect(timelineFollowSample(preview, 3299)).toMatchObject({
      x: lockedAtEnd ? 0.25 : 0.5, // mirrored in both render paths
      y: 0.4,
      confidence: 0.9,
      locked: lockedAtEnd,
    });
    expect(preview.motion?.at(-1)).toMatchObject({ ms: lastPTS / 2, visible: lockedAtEnd });
    expect(preview.review).toEqual(lockedAtEnd ? [] : [{ startMs: lastPTS / 2, endMs: 3300 }]);
  }
  const [automatic] = layoutCallouts(
    [{ ...track(false), endMode: 'automatic', endMs: lastPTS }],
    [clip],
    layout,
  );
  expect(automatic).toMatchObject({
    endMs: lastPTS / 2,
    terminalLossMs: lastPTS / 2,
    reviewEndMs: 3300,
  });

  // A hold-only tap stores real source coordinates and PTS with a real-time placement offset.
  const held = {
    ...track(true),
    startMs: 3400,
    follow: makeFollowTrack({ ...meta, startMs: 3400, referenceMs: lastPTS }, [
      [lastPTS, 0.75, 0.4, 1, true],
    ]),
  };
  const [inside] = layoutCallouts([held], [clip], layout);
  expect(inside).toMatchObject({ startMs: 1900, endMs: 3300, review: [] });
  expect(inside.motion).toEqual([{ ms: 1900, x: 0.25, y: 0.4, visible: true }]);
});

it('hides one second into each temporary loss in playback time and shows the first returning picture', () => {
  const meta = {
    startMs: 0,
    endMs: 2800,
    referenceMs: 0,
    referenceX: 0.25,
    referenceY: 0.4,
    video: { width: 1080, height: 1920, rotation: 0 },
  };
  const tracked = {
    ...arrow,
    clipId: other.id,
    startMs: 0,
    endMs: meta.endMs,
    frameMs: 40,
    follow: makeFollowTrack(meta, [
      [0, 0.25, 0.4, 1, true],
      [137.25, 0.25, 0.4, 0.19, false],
      [891.125, 0.25, 0.4, 0.15, false],
      [1400, 0.25, 0.4, 0.08, false],
      [2100.75, 0.75, 0.6, 0.8, true],
      [2571.25, 0.75, 0.6, 0.1, false],
    ]),
  };
  const project = (speed: number, keepLoss?: boolean) =>
    layoutCallouts([{ ...tracked, keepLoss }], [{ ...other, edit: { ...other.edit, speed } }], {
      starts: [0],
      totalMs: 3000 / speed,
    })[0];
  const normal = project(1);
  expect(normal.motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
    [0, true],
    [1137.25, false],
    [2100.75, true],
    [2571.25, false],
  ]);
  expect(normal.review).toEqual([
    { startMs: 137.25, endMs: 2100.75 },
    { startMs: 2571.25, endMs: 2800 },
  ]);
  expect(timelineFollowSample(normal, 1400)).toMatchObject({
    x: 0.25,
    locked: false,
    confidence: 0.08,
  });
  const kept = project(1, true);
  expect(kept.keepLoss).toBe(true);
  expect(kept.samples).toEqual(normal.samples);
  expect(kept.review).toEqual(normal.review);
  expect(kept.motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
    [0, true],
    [2100.75, true],
    [2571.25, false],
  ]);
  expect(project(2).motion).toEqual(project(2, true).motion);
  expect(project(0.5).motion?.[1]).toMatchObject({ ms: 1274.5, visible: false });

  // The held point moves with the camera during a loss, without resetting its timeout.
  const stabilization = JSON.stringify(
    stabilizationGeometry(
      [
        { ms: 0, x: 0, y: 0, w: 0.5 },
        { ms: 300, x: 0.125, y: 0, w: 0.5 },
      ],
      1080,
      1920,
    ),
  );
  const visible = { starts: [0], totalMs: 3000 };
  const [stabilized] = layoutCallouts([tracked], [{ ...other, stabilization }], visible);
  expect(stabilized.motion?.slice(0, 3)).toMatchObject([
    { ms: 0, x: 0.5, visible: true },
    { ms: 300, x: 0.25, visible: true },
    { ms: 1137.25, visible: false },
  ]);
  expect(stabilized.review).toEqual(normal.review);
  const broken = { ...other, stabilization: '{"cropPath":{"version":42}}' };
  const fixed = { ...tracked, id: 'fixed', follow: undefined };
  expect(layoutCallouts([tracked, fixed], [broken], visible).map((c) => c.id)).toEqual(['fixed']);

  // Fractional PTS that are exactly one second apart must not produce a transparent frame.
  const oneSecond = makeFollowTrack(meta, [
    [0, 0.25, 0.4, 1, true],
    [(34 / 30) * 1000, 0.25, 0.4, 0, false],
    [(64 / 30) * 1000, 0.75, 0.6, 1, true],
  ]);
  const [exact] = layoutCallouts([{ ...tracked, follow: oneSecond }], [other], {
    starts: [0],
    totalMs: 3000,
  });
  expect(exact.motion?.map(({ visible }) => visible)).toEqual([true, true]);
});

it('preserves the remaining visibility hold across trims and splits inside a temporary loss', () => {
  const track = makeFollowTrack(
    {
      startMs: 0,
      endMs: 4000,
      referenceMs: 0,
      referenceX: 0.25,
      referenceY: 0.4,
      video: { width: 1080, height: 1920, rotation: 0 },
    },
    [
      [0, 0.25, 0.4, 1, true],
      [100.5, 0.25, 0.4, 0.3, false],
      [600, 0.25, 0.4, 0.2, false],
      [1800, 0.25, 0.4, 0.1, false],
      [3000, 0.75, 0.6, 1, true],
    ],
  );
  const cuts = sliceFollowTrack(sliceFollowTrack(track, 400, 4000), 2000, 4000);
  const project = (sourceIn: number, speed: number, follow = track, keepLoss = false) => {
    const origin = 800;
    const [item] = layoutCallouts(
      [
        {
          ...arrow,
          clipId: other.id,
          startMs: follow.startMs,
          endMs: follow.endMs,
          frameMs: 40,
          follow,
          keepLoss,
        },
      ],
      [{ ...other, edit: { startMs: sourceIn, speed } }],
      { starts: [origin], totalMs: origin + (4000 - sourceIn) / speed },
    );
    return item;
  };
  expect(project(800, 1).motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
    [800, true],
    [1100.5, false],
    [3000, true],
  ]);
  const trimmed = project(2000, 1);
  const split = project(2000, 1, cuts);
  expect(split).toEqual(trimmed);
  expect(split.motion).toEqual([
    { ms: 800, x: 0.25, y: 0.4, visible: false },
    { ms: 1800, x: 0.75, y: 0.6, visible: true },
  ]);
  expect(split.review).toEqual([{ startMs: 800, endMs: 1800 }]);
  expect(timelineFollowSample(split, 801)).toMatchObject({
    ms: 800,
    x: 0.25,
    confidence: 0.1,
    locked: false,
  });
  expect(project(2000, 1, cuts, true).motion?.[0]).toMatchObject({ ms: 800, visible: true });
  // At 2×, only 949.75ms of the original one-second display hold has elapsed at this cut.
  expect(project(2000, 2, cuts).motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
    [800, true],
    [850.25, false],
    [1300, true],
  ]);
});
