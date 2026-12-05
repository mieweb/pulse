import { expect, it } from '@jest/globals';
import type { Callout } from '@/db/callouts';
import { calloutAnchor, layoutCallouts } from './callout-timing';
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
  expect(calloutAnchor(3500, clipOrder, layout, frames)).toEqual({
    clip: trimmed,
    frameMs: 40,
    startMs: 2000,
    endMs: 5000,
  });
  expect(calloutAnchor(3000, clipOrder, layout, frames)?.clip.id).toBe(trimmed.id);
  expect(calloutAnchor(5000, clipOrder, layout, frames)).toBeNull();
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
