import { expect, it } from '@jest/globals';
import { focusAtPlayhead, resolveEditorFocus, type PresenceTimeline } from './presence';
import { trimPreviewTarget } from './timeline-geometry';

const shot = {
  id: 'shot',
  uri: 'file://local-shot',
  edit: {
    startMs: 1000,
    endMs: 5000,
    speed: 2,
    rotation: 0,
    muted: false,
    flipped: false,
    crop: null,
  },
};
const copy = { ...shot, id: 'copy' };
const timeline: PresenceTimeline = {
  clips: [copy, shot],
  layout: { starts: [0, 2000], totalMs: 4000 },
  frameMs: [40, 40],
};

it('keeps the same source moment on a distinct copy through reorders, trims and speed changes', () => {
  const focus = focusAtPlayhead(timeline, 'playing', 2500, null);
  expect(focus).toEqual({
    activity: 'playing',
    clipId: shot.id,
    sourceUri: shot.uri,
    sourceMs: 2000,
  });
  expect(resolveEditorFocus(timeline, focus)).toBe(2500);
  const edited = { ...shot, edit: { ...shot.edit, speed: 1, startMs: 1520 } };
  expect(
    resolveEditorFocus(
      {
        ...timeline,
        clips: [edited, copy],
        layout: { starts: [0, 3480], totalMs: 5480 },
      },
      focus,
    ),
  ).toBe(480);
  expect(resolveEditorFocus(timeline, { ...focus, clipId: copy.id })).toBe(500);
});

it('never substitutes another beat, recording, or nearest visible frame for stale focus', () => {
  const focus = focusAtPlayhead(timeline, 'viewing', 2000, null);
  expect(resolveEditorFocus(timeline, focus)).toBe(2000);
  for (const change of [
    { clipId: 'deleted' },
    { sourceUri: 'file://replacement' },
    { sourceUri: undefined },
    { sourceMs: undefined },
    { sourceMs: 999 },
    { sourceMs: 5000 },
    { sourceMs: NaN },
  ])
    expect(resolveEditorFocus(timeline, { ...focus, ...change })).toBeNull();
  const end = focusAtPlayhead(timeline, 'viewing', 4000, null);
  expect(resolveEditorFocus(timeline, end)).toBe(3999);
  const hold = { ...timeline, layout: { ...timeline.layout, totalMs: 5000 } };
  expect(focusAtPlayhead(hold, 'viewing', 4500, null)).toEqual({
    activity: 'viewing',
    clipId: shot.id,
    sourceUri: shot.uri,
  });
  expect(focusAtPlayhead({ ...timeline, clips: [] }, 'viewing', 0, null)).toEqual({
    activity: 'viewing',
  });
});

it('uses the grabbed split half, even if its untrimmed preview extends into the next slot', () => {
  const split = { ...copy, edit: { ...copy.edit, baseWindow: { startMs: 600, endMs: 6000 } } };
  const focus = focusAtPlayhead({ ...timeline, clips: [split, shot] }, 'trimming', 2100, split.id);
  expect(focus).toEqual({
    activity: 'trimming',
    clipId: copy.id,
    sourceUri: copy.uri,
    sourceMs: 4800,
  });
  expect(resolveEditorFocus(timeline, focus)).toBe(1900);
});

it('shares the preview frame when a split starts between source frames', () => {
  const baseWindow = { startMs: 1017, endMs: 6000 };
  const split = { ...shot, edit: { ...shot.edit, startMs: 1120, endMs: 5120, baseWindow } };
  const target = trimPreviewTarget(
    { slotStartMs: 2000, sourceStartMs: baseWindow.startMs, speed: 2, frameMs: 40 },
    1,
    1200,
  );
  expect(target).toBe(2091.5);
  const focus = focusAtPlayhead(
    { ...timeline, clips: [copy, split] },
    'trimming',
    target,
    split.id,
  );
  expect(focus.sourceMs).toBe(1183);
  expect(resolveEditorFocus(timeline, focus)).toBe(target);
});

it('uses the engine’s frame-snapped origin and keeps fractional source milliseconds', () => {
  const measured = {
    ...timeline,
    clips: [copy, { ...shot, edit: { ...shot.edit, startMs: 1017 } }],
  };
  const focus = focusAtPlayhead(measured, 'scrubbing', 2000.25, null);
  expect(focus.sourceMs).toBe(1000.5);
  expect(resolveEditorFocus(measured, focus)).toBe(2000.25);
});
