import { expect, it, jest } from '@jest/globals';

import type { PlacedVoiceoverTake } from '@/core/media/voiceover-placement';
import type { Step } from '@/core/types/editor-history';
import type { Segment } from '@/db/schema';
import {
  canonicalEdit,
  effMs,
  parseEdit,
  segmentDefaults,
  segmentOffsets,
  splitSegmentAt,
} from '@/utils/segment-window';

import { snapshotOf } from './editor-history';
import { historyPreviewRows } from './history-preview';

jest.mock('@/db/client', () => ({}));

type Context = Parameters<typeof historyPreviewRows>[2];
function beat(id: string, label: string, durationMs = 10000): Segment {
  return {
    id,
    label,
    originalFilename: id,
    durationMs,
    captionEdit: null,
    editState: null,
  } as Segment;
}
function context(segments: Segment[]): Context {
  return {
    segments,
    clips: segments.map((s) => ({
      id: s.id,
      label: s.label,
      edit: parseEdit(s.editState) ?? segmentDefaults(s),
      editKey: canonicalEdit(s.editState),
    })),
    captions: new Map(segments.map((s) => [s.id, s.captionEdit])),
    clipWords: new Map(),
    captionY: null,
    frameMs: segments.map(() => 10),
    takes: [],
    layout: {
      starts: segmentOffsets(segments),
      totalMs: segments.reduce((sum, s) => sum + effMs(s), 0),
    },
  };
}
const state = (ctx: Context): Step => ({ kind: 'state', snapshot: snapshotOf(ctx) });
const receipt = (order: string[], rows: Segment[]) => ({
  draftId: 'draft',
  order,
  rows,
  transcripts: [],
});
const words = [
  { t0: 20, t1: 40, text: 'One' },
  { t0: 630, t1: 660, text: 'two' },
];
const editedWords = JSON.stringify({
  file: 'b',
  words: [
    { ...words[0], start: true },
    { ...words[1], text: 'three' },
  ],
});

it('lists the actual steps nearest first and seeks a caption change in the current trim and speed', () => {
  const a = beat('a', '12', 3000);
  const b = beat('b', '7');
  b.editState = JSON.stringify({ ...segmentDefaults(b), startMs: 300, speed: 2 });
  const before = context([a, b]);
  const split = splitSegmentAt(a, 2000, 'right');
  const edited = { ...b, captionEdit: editedWords };
  const current = context([split.left, split.right, edited]);
  current.layout = { starts: [0, 2010, 2990], totalMs: 7840 };
  current.clipWords = new Map([['b', { segmentId: 'b', file: 'b', failed: false, words }]]);
  const structural: Step = {
    kind: 'added',
    ids: [],
    taken: null,
    splits: [{ before: receipt(['a', 'b'], [a]), rightId: 'right', fullyRemoved: false }],
  };
  const stale: Step = { kind: 'added', ids: ['deleted'], taken: null };
  const history = { past: [state(before), structural, stale, state(current)], future: [] };
  const initial = JSON.stringify(history);
  const result = historyPreviewRows('undo', history, current);
  expect(result.map(({ title, atMs }) => [title, atMs])).toEqual([
    ['Split beat', 2010],
    ['Edit captions', 5990],
  ]);
  expect(result[1].location).toBe('Beat 7 · 0:05.9');
  expect(JSON.stringify(history)).toBe(initial);
  expect(current.captions.get('b')).toBe(editedWords);

  const redo = {
    past: [],
    future: [
      {
        ...structural,
        taken: { ...receipt(['a', 'right', 'b'], [split.left, split.right]), replaced: [a] },
      },
      state(context([a, edited])),
    ],
  };
  expect(
    historyPreviewRows('redo', redo, { ...before, clipWords: current.clipWords }).map(
      ({ title, atMs }) => [title, atMs],
    ),
  ).toEqual([
    ['Edit captions', 6000],
    ['Split beat', 2000],
  ]);
});

it('keeps the draft-wide step and absent grouped addition as separate entries without a jump', () => {
  const a = beat('a', '3');
  const b = beat('b', '4');
  const current = context([]);
  const history = {
    past: [],
    future: [
      { kind: 'added', ids: ['a', 'b'], taken: receipt(['a', 'b'], [a, b]) } as Step,
      state({ ...current, captionY: 0.4 }),
    ],
  };
  expect(historyPreviewRows('redo', history, current)).toEqual([
    { key: 'redo-1', title: 'Move captions', location: 'Whole draft', atMs: null },
    {
      key: 'redo-0',
      title: 'Add 2 beats',
      location: 'Beats 3, 4 absent from this timeline',
      atMs: null,
    },
  ]);
});

it('uses restored clip state to describe subsequent steps without seeking into an absent beat', () => {
  const a = beat('a', '1');
  const b = beat('b', '2');
  const current = context([a]);
  const sped = { ...b, editState: JSON.stringify({ ...segmentDefaults(b), speed: 2 }) };
  const history = {
    past: [],
    future: [
      state(context([a, sped])),
      { kind: 'added', ids: ['b'], taken: receipt(['a', 'b'], [b]) } as Step,
    ],
  };
  expect(historyPreviewRows('redo', history, current).map((r) => [r.title, r.atMs])).toEqual([
    ['Add beat', null],
    ['Edit beat settings', null],
  ]);
});

it('resolves callout source timing against the current beat and reports a hidden interval', () => {
  const a = beat('a', '8');
  const b = beat('b', '10');
  b.editState = JSON.stringify({ ...segmentDefaults(b), startMs: 2000, speed: 2 });
  const callout = {
    id: 'arrow',
    type: 'arrow' as const,
    x: 0.3,
    y: 0.4,
    startMs: 3500,
    endMs: 4000,
  };
  const step: Step = { kind: 'callout', clipId: 'b', before: null, after: callout, index: 0 };
  const current = context([a, b]);
  const result = historyPreviewRows(
    'undo',
    { past: [step, { ...step, after: { ...callout, startMs: 0, endMs: 1000 } }], future: [] },
    current,
  );
  expect(result.map((r) => r.atMs)).toEqual([null, 10750]);
});

it('maps a narration caption to the surviving part that owns the changed source word', () => {
  const ctx = context([beat('a', '11')]);
  ctx.takes = [
    {
      id: 'voice',
      filename: 'b',
      transcriptModel: 'model',
      transcriptStatus: 'done',
      transcriptWords: JSON.stringify(words),
      parts: [
        { startMs: 0, trimStartMs: 0, trimEndMs: 500, playbackRate: 1 },
        { startMs: 4000, trimStartMs: 5000, trimEndMs: 8000, playbackRate: 2 },
      ],
    } as PlacedVoiceoverTake,
  ];
  const history = {
    past: [{ kind: 'narrationCaption', takeId: 'voice', before: null, after: editedWords } as Step],
    future: [],
  };
  expect(historyPreviewRows('undo', history, ctx)[0]).toMatchObject({
    title: 'Edit narration captions',
    atMs: 4650,
  });
});

it('shows one cut at the matching seam and preserves a whole-beat cut in an empty draft', () => {
  const a = beat('a', '5');
  const { left } = splitSegmentAt(a, 2000, 'unused');
  const { right } = splitSegmentAt(a, 7000, 'r');
  const cut: Step = {
    kind: 'added',
    ids: [],
    taken: null,
    splits: [{ before: receipt(['a'], [a]), rightId: 'r', fullyRemoved: false }],
  };
  const before = context([a]);
  const after = context([left, right]);
  expect(historyPreviewRows('undo', { past: [cut], future: [] }, after)[0]).toMatchObject({
    title: 'Cut speech',
    atMs: 2000,
  });
  expect(
    historyPreviewRows(
      'redo',
      {
        past: [],
        future: [{ ...cut, taken: { ...receipt(['a', 'r'], [left, right]), replaced: [a] } }],
      },
      before,
    )[0],
  ).toMatchObject({ title: 'Cut speech', atMs: 2000 });
  const all: Step = {
    ...cut,
    splits: [{ before: receipt(['a'], [a]), rightId: 'r', fullyRemoved: true, appliedIds: [] }],
  };
  expect(historyPreviewRows('undo', { past: [all], future: [] }, context([]))[0]).toMatchObject({
    title: 'Cut video ranges',
    atMs: null,
  });
});
