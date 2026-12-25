import { afterEach, expect, it } from '@jest/globals';
import type { Segment } from '@/db/schema';
import { effMs, parseEdit, segmentDefaults } from '@/utils/segment-window';
import { placeKept, settleKept } from './clip-split';
import {
  captureEditorPlayhead,
  currentEditorPlayhead,
  editorTimelineKey,
  registerEditorPlayhead,
  type EditorPlayhead,
} from './projection-playhead';
import { timelineLayout } from './timeline-geometry';

const row = (id: string, durationMs: number): Segment => ({
  id,
  draftId: 'draft',
  label: null,
  title: null,
  order: 0,
  addedAt: 0,
  durationMs,
  originalFilename: id + '.mp4',
  editedFilename: null,
  editedDurationMs: null,
  editState: null,
  thumbnail: null,
  captionEdit: null,
});
const first = row('a', 2000);
const source = row('b', 6000);
const target = {
  ...source,
  editState: JSON.stringify({ ...segmentDefaults(source), startMs: 1000, endMs: 5000, speed: 2 }),
};
const initial = [first, target];
const keepOn: { current: EditorPlayhead | null } = { current: null };
const cleanups = new Set<() => void>();
function timeline(rows: Segment[], time = 2500) {
  const value = {
    key: editorTimelineKey(rows),
    clips: rows.map((s) => ({
      id: s.id,
      uri: s.originalFilename,
      edit: parseEdit(s.editState) ?? segmentDefaults(s),
    })),
    layout: timelineLayout(rows.map(effMs), null),
    frameMs: rows.map(() => 40),
    keepOn,
    ctl: {
      getPlayheadMs: () => time,
      getTransportIntent: () => 0,
      wantsPlayback: () => false,
      dragging: false,
      placing: false,
    },
    idle: () => true,
  };
  const unregister = registerEditorPlayhead('draft', value);
  cleanups.add(unregister);
  return { value, unregister };
}
afterEach(() => {
  for (const unregister of cleanups) unregister();
  cleanups.clear();
  keepOn.current = null;
});

it.each<[string, Segment[], number]>([
  ['insert', [first, row('inserted', 800), target], 3300],
  ['move', [target, first], 500],
  [
    'trim',
    [{ ...first, editState: JSON.stringify({ ...segmentDefaults(first), endMs: 1200 }) }, target],
    1700,
  ],
])('stays on the same paused source frame after a collaborator’s %s', (_, projected, expected) => {
  timeline(initial);
  const commit = captureEditorPlayhead('draft', projected);
  expect(keepOn.current).toBeNull();
  commit!();
  expect(keepOn.current).toMatchObject({ id: 'b', sourceMs: 2000 });
  const { value } = timeline(projected);
  const current = currentEditorPlayhead('draft', keepOn.current)!;
  const placed = placeKept(current, value.clips, value.layout, value.frameMs, Date.now());
  expect(placed.at).toBe(expected);
  const measured = {
    ...value.layout,
    starts: value.layout.starts.map((at, i) => (i ? at + 2 : at)),
  };
  const follow = currentEditorPlayhead('draft', placed.keep)!;
  expect(settleKept(follow, value.clips, measured, value.frameMs, Date.now(), expected).at).toBe(
    expected === 500 ? null : expected + 2,
  );
});

it('ignores other drafts, metadata-only changes and abandoned transactions', () => {
  const { unregister } = timeline(initial);
  expect(captureEditorPlayhead('other', [target, first])).toBeUndefined();
  expect(
    captureEditorPlayhead('draft', [first, { ...target, title: 'new', captionEdit: 'captions' }]),
  ).toBeUndefined();
  const commit = captureEditorPlayhead('draft', [target, first]);
  unregister();
  commit!();
  expect(keepOn.current).toBeNull();
});

it('keeps identical copies distinct and yields to playback, scrubbing, narration and a later seek', () => {
  const copy = { ...target, id: 'copy' };
  const { value } = timeline([target, copy], 2500);
  const incoming = [copy, target];
  value.ctl.wantsPlayback = () => true;
  expect(captureEditorPlayhead('draft', incoming)).toBeUndefined();
  value.ctl.wantsPlayback = () => false;
  value.ctl.dragging = true;
  expect(captureEditorPlayhead('draft', incoming)).toBeUndefined();
  value.ctl.dragging = false;
  value.idle = () => false;
  expect(captureEditorPlayhead('draft', incoming)).toBeUndefined();
  value.idle = () => true;
  captureEditorPlayhead('draft', incoming)!();
  expect(keepOn.current?.id).toBe('copy');
  const { value: next } = timeline(incoming);
  expect(currentEditorPlayhead('draft', keepOn.current)?.id).toBe('copy');
  next.ctl.getTransportIntent = () => 1;
  expect(currentEditorPlayhead('draft', keepOn.current)).toBeNull();
});

it('does not redirect a local operation or apply an incoming seek to a different render', () => {
  timeline(initial);
  captureEditorPlayhead('draft', [target, first])!();
  timeline([first]);
  expect(currentEditorPlayhead('draft', keepOn.current)).toBeNull();
  const local = { id: 'a', sourceMs: 200, placedMs: null, until: Infinity };
  expect(currentEditorPlayhead('draft', local)).toBe(local);
  keepOn.current = local;
  expect(captureEditorPlayhead('draft', initial)).toBeUndefined();
});
