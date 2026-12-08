import { expect, it } from '@jest/globals';
import { makeFollowTrack } from '@/core/media/callout-follow';
import type { Callout } from '@/db/callouts';
import {
  calloutAnchor,
  calloutLaneTime,
  inCalloutReviewRange,
  calloutSourceWindow,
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
