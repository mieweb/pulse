import { expect, it } from '@jest/globals';
import type { Callout } from '@/db/callouts';
import { trimCallout } from '@/core/media/callout';
import {
  calloutAnchor,
  calloutSourceWindow,
  calloutTimeAtOffset,
  layoutCallouts,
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
