import { expect, it, jest } from '@jest/globals';

import type { PlacedVoiceoverTake } from '@/core/media/voiceover-placement';
import type { Step } from '@/core/types/editor-history';
import type { ClipTranscript, Segment } from '@/db/schema';
import { mergeWithNext, seedStarts, splitAt } from '@/features/transcription/caption-edits';
import { composeCaptions } from '@/features/transcription/compose';
import {
  canonicalEdit,
  clipRender,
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
      merge: {
        endMs: clipRender(s).outMs,
        holdEndMs: s.holdEndMs ?? undefined,
      },
    })),
    captions: new Map(segments.map((s) => [s.id, s.captionEdit])),
    clipWords: new Map(),
    modelId: 'test-model',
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
  const edited = { ...b, title: 'Windy summit', captionEdit: editedWords };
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
  expect(result[1].location).toBe('Windy summit · 0:05.9');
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
  const a = { ...beat('a', '3'), title: 'On the trail' };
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
      location: 'On the trail, Beat 4 absent from this timeline',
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
    ['Change speed', null],
  ]);
});

it.each(['split', 'cut'] as const)(
  'locates an earlier callout on the surviving beat after a %s',
  (operation) => {
    const original = beat('source', '2');
    const copy = { ...original, id: 'independent', label: '4' };
    const { left, right } = splitSegmentAt(original, 5000, 'right');
    right.label = '5';
    const keepLeft = operation === 'split';
    const current = context(keepLeft ? [copy, left, right] : [copy, right]);
    const structural: Step = {
      kind: 'added',
      ids: keepLeft ? [] : [right.id],
      taken: null,
      splits: [
        {
          before: receipt([copy.id, original.id], [original]),
          rightId: right.id,
          fullyRemoved: false,
          ...(keepLeft ? {} : { appliedIds: [right.id] }),
        },
      ],
    };
    const callout: Step = {
      kind: 'callout',
      clipId: original.id,
      before: null,
      after: { id: 'arrow', type: 'arrow', x: 0.5, y: 0.5, startMs: 7000, endMs: 8000 },
      index: 0,
    };
    const rows = historyPreviewRows('undo', { past: [callout, structural], future: [] }, current);
    expect(rows[1]).toMatchObject({
      title: 'Add spotlight',
      location: keepLeft ? 'Beat 5 · 0:17.0' : 'Beat 5 · 0:12.0',
      atMs: keepLeft ? 17000 : 12000,
    });
  },
);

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
  expect(result[1].title).toBe('Add spotlight');
  const edited = { ...callout, x: 0.7 };
  const future = [
    { ...step, before: callout, after: edited },
    { ...step, before: edited, after: null },
  ];
  expect(
    historyPreviewRows('redo', { past: [], future }, current)
      .map((row) => row.title)
      .sort(),
  ).toEqual(['Edit spotlight', 'Remove spotlight']);
});

it('locates an edit to a callout on the retained part of the final frame', () => {
  const held = { ...beat('a', '1', 3000), holdEndMs: 2000 };
  held.editState = JSON.stringify({ ...segmentDefaults(held), speed: 2 });
  const after = {
    id: 'arrow',
    type: 'arrow' as const,
    x: 0.3,
    y: 0.4,
    holdAtMs: 3000,
    startMs: 3600,
    endMs: 4500,
  };
  const step: Step = { kind: 'callout', clipId: 'a', before: null, after, index: 0 };
  const history = { past: [step], future: [] };
  expect(historyPreviewRows('undo', history, context([held]))[0].atMs).toBe(2100);
  expect(
    historyPreviewRows('undo', history, context([{ ...held, holdEndMs: 500 }]))[0].atMs,
  ).toBeNull();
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

it('jumps to the start of a changed narration word that crosses a playback-rate change', () => {
  const ctx = context([beat('a', '1')]);
  const word = { t0: 90, t1: 130, text: 'word' };
  ctx.takes = [
    {
      id: 'voice',
      filename: 'voice',
      transcriptModel: 'model',
      transcriptStatus: 'done',
      transcriptWords: JSON.stringify([word]),
      parts: [
        { startMs: 0, trimStartMs: 0, trimEndMs: 1000, playbackRate: 1 },
        { startMs: 1000, trimStartMs: 1000, trimEndMs: 2000, playbackRate: 2 },
      ],
    } as PlacedVoiceoverTake,
  ];
  const after = JSON.stringify({ file: 'voice', words: [{ ...word, text: 'changed' }] });
  const step: Step = { kind: 'narrationCaption', takeId: 'voice', before: null, after };
  expect(historyPreviewRows('undo', { past: [step], future: [] }, ctx)[0].atMs).toBe(900);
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
    title: 'Delete clip',
    location: 'Beat 5 absent from this timeline',
    atMs: null,
    restore: { receiptId: 'r', name: 'Beat 5' },
  });
});

it('names the deleted clip and locates it for Redo only after it returns to the timeline', () => {
  const a = beat('a', '1', 3000);
  const b = { ...beat('b', '2'), title: 'Interview' };
  const c = beat('c', '3');
  const deletion: Step = {
    kind: 'added',
    ids: [],
    taken: null,
    splits: [
      { before: receipt(['a', 'b', 'c'], [b]), rightId: 'r', fullyRemoved: true, appliedIds: [] },
    ],
  };
  expect(
    historyPreviewRows('undo', { past: [deletion], future: [] }, context([a, c]))[0],
  ).toMatchObject({
    title: 'Delete clip',
    location: 'Interview absent from this timeline',
    atMs: null,
    restore: { receiptId: 'r', name: 'Interview' },
  });
  const redo = { ...deletion, taken: { ...receipt(['a', 'c'], []), replaced: [b] } };
  const restored = context([a, { ...b, title: 'Renamed interview' }, c]);
  expect(historyPreviewRows('redo', { past: [], future: [redo] }, restored)[0]).toMatchObject({
    title: 'Delete clip',
    location: 'Renamed interview · 0:03.0',
    atMs: 3000,
  });
  expect(
    historyPreviewRows('redo', { past: [], future: [redo] }, restored)[0].restore,
  ).toBeUndefined();
});

it('offers only the latest outstanding deletion and names the restore on both stacks', () => {
  const b = { ...beat('b', '2'), title: 'Interview' };
  const deletion = (rightId: string): Step => ({
    kind: 'added',
    ids: [],
    taken: null,
    splits: [{ before: receipt(['b'], [b]), rightId, fullyRemoved: true, appliedIds: [] }],
  });
  const restore: Step = { kind: 'added', ids: ['b'], taken: null };
  const past = [deletion('first'), restore];
  const restored = historyPreviewRows('undo', { past, future: [] }, context([b]));
  expect(restored.map((row) => row.title)).toEqual(['Restore clip', 'Delete clip']);
  expect(restored.every((row) => !row.restore)).toBe(true);
  const redo = { past: [past[0]], future: [{ ...restore, taken: receipt(['b'], [b]) }] };
  expect(historyPreviewRows('redo', redo, context([]))[0].title).toBe('Restore clip');
  const deleted = { past: [...past, deletion('second')], future: [] };
  const rows = historyPreviewRows('undo', deleted, context([]));
  expect(rows.map((row) => row.restore?.receiptId)).toEqual(['second', undefined, undefined]);
  expect(historyPreviewRows('undo', deleted, context([b])).some((row) => row.restore)).toBe(false);
});

it('keeps a multi-beat removal labeled as a range cut', () => {
  const bulk: Step = {
    kind: 'added',
    ids: [],
    taken: null,
    splits: [beat('a', '1'), beat('b', '2')].map((row) => ({
      before: receipt(['a', 'b'], [row]),
      rightId: row.id + '-removed',
      fullyRemoved: true,
      appliedIds: [],
    })),
  };
  expect(historyPreviewRows('undo', { past: [bulk], future: [] }, context([]))[0].title).toBe(
    'Cut video ranges',
  );
});

it('locates the moved beat after a reorder and the source boundary before a trim is reapplied', () => {
  const [a, b, c] = ['a', 'b', 'c'].map((id, i) => beat(id, String(i + 1)));
  const moved = context([b, c, a]);
  expect(
    historyPreviewRows('undo', { past: [state(context([a, b, c]))], future: [] }, moved)[0],
  ).toMatchObject({ title: 'Reorder beats', location: 'Beat 1 · 0:20.0', atMs: 20000 });
  const trimmed = { ...c, editState: JSON.stringify({ ...segmentDefaults(c), startMs: 2100 }) };
  expect(
    historyPreviewRows('redo', { past: [], future: [state(context([b, trimmed, a]))] }, moved)[0],
  ).toMatchObject({ title: 'Trim beat', atMs: 12100 });
});

it.each(['Beat', 'Narration'] as const)(
  '%s captions seek the visible version of a retimed word in each direction',
  (source) => {
    const lead = beat('a', '1', 1000);
    const b = beat('b', '2');
    b.editState = JSON.stringify({ ...segmentDefaults(b), startMs: 2500, endMs: 5000 });
    const current = context([lead, b]);
    current.takes = [
      {
        id: 'voice',
        filename: 'b',
        parts: [{ startMs: 1000, trimStartMs: 2500, trimEndMs: 5000, playbackRate: 1 }],
      } as PlacedVoiceoverTake,
    ];
    const edit = (t0: number, t1: number) =>
      JSON.stringify({ file: 'b', words: [{ text: 'word', t0, t1 }] });
    const entry = (direction: 'undo' | 'redo', before: string | null, after: string) => {
      const undo = direction === 'undo';
      const at = (raw: string | null) => ({ ...current, captions: new Map([['b', raw]]) });
      const step: Step =
        source === 'Beat'
          ? state(at(undo ? before : after))
          : { kind: 'narrationCaption', takeId: 'voice', before, after };
      return historyPreviewRows(
        direction,
        { past: undo ? [step] : [], future: undo ? [] : [step] },
        at(undo ? after : before),
      )[0];
    };
    // Old word starts before the trim but its midpoint is visible. The rendered start is clamped.
    const oldTime = edit(200, 400);
    const newTime = edit(450, 480);
    expect(entry('undo', oldTime, newTime).atMs).toBe(3000);
    expect(entry('redo', oldTime, newTime).atMs).toBe(1000);
    // Both start before the end, both midpoints fall on or beyond the excluded edge.
    expect(entry('undo', edit(470, 530), edit(460, 550)).atMs).toBeNull();
    expect(entry('undo', null, newTime)).toMatchObject({
      location: `Beat 2 · ${source === 'Beat' ? 'Beat start' : 'Narration start'} · 0:01.0`,
      atMs: 1000,
    });
  },
);

it('follows an older caption across a split without jumping to an independent copy of the same file', () => {
  const b = beat('b', '2');
  const copy = { ...b, id: 'copy', label: '8' };
  const edited = { ...b, captionEdit: editedWords };
  const { left, right } = splitSegmentAt(edited, 5000, 'right');
  const current = context([copy, left, { ...right, label: '5' }]);
  current.clipWords = new Map([['b', { segmentId: 'b', file: 'b', failed: false, words }]]);
  const split: Step = {
    kind: 'added',
    ids: [],
    taken: null,
    splits: [{ rightId: 'right', fullyRemoved: false, before: receipt(['copy', 'b'], [edited]) }],
  };
  const history = { past: [state(context([copy, b])), split], future: [] };
  expect(historyPreviewRows('undo', history, current)[1]).toMatchObject({
    title: 'Edit captions',
    location: 'Beat 5 · 0:16.3',
    atMs: 16300,
  });
});

it.each(['Beat', 'Narration'] as const)(
  '%s history finds a later visible correction without choosing an unchanged word between edits',
  (source) => {
    const b = beat('b', '4');
    const word = (text: string, t0: number) => ({ text, t0, t1: t0 + 10 });
    const before = JSON.stringify({
      file: 'b',
      words: [word('hidden', 0), word('kept', 700), word('old', 800)],
    });
    const after = JSON.stringify({
      file: 'b',
      words: [word('changed', 0), word('inserted', 40), word('kept', 700), word('new', 800)],
    });
    const preview = (endMs: number) => {
      const trimmed = {
        ...b,
        editState: JSON.stringify({ ...segmentDefaults(b), startMs: 6500, endMs }),
        captionEdit: after,
      };
      const ctx = context([trimmed]);
      ctx.takes = [
        {
          id: 'voice',
          filename: 'b',
          parts: [{ startMs: 0, trimStartMs: 6500, trimEndMs: endMs, playbackRate: 1 }],
        } as PlacedVoiceoverTake,
      ];
      const earlier = state({ ...ctx, captions: new Map([['b', before]]) });
      const step: Step =
        source === 'Beat' ? earlier : { kind: 'narrationCaption', takeId: 'voice', before, after };
      return historyPreviewRows('undo', { past: [step], future: [] }, ctx)[0];
    };
    expect(preview(10000).atMs).toBe(1500);
    expect(preview(7800).atMs).toBeNull();
  },
);

it('compares a pre-cut caption with the full recognition from its model and file, never a compacted descendant', () => {
  const b = beat('b', '9');
  const full = [
    { text: 'early', t0: 0, t1: 10 },
    { text: 'seven', t0: 700, t1: 710 },
    { text: 'eight', t0: 800, t1: 810 },
  ];
  const edited = {
    ...b,
    captionEdit: JSON.stringify({
      file: 'b',
      words: [full[0], full[1], { ...full[2], text: 'edited' }],
    }),
  };
  const { right } = splitSegmentAt(edited, 7000, 'kept');
  const ctx = context([
    {
      ...right,
      captionEdit: JSON.stringify({ file: 'b', words: [full[1], { ...full[2], text: 'edited' }] }),
    },
  ]);
  ctx.clipWords = new Map([
    ['kept', { segmentId: 'kept', file: 'b', words: full.slice(1), failed: false }],
  ]);
  const recognition: ClipTranscript = {
    segmentId: 'b',
    file: 'b',
    model: ctx.modelId!,
    status: 'done',
    words: JSON.stringify(full),
    createdAt: 0,
  };
  const preview = (transcripts: ClipTranscript[]) => {
    const cut: Step = {
      kind: 'added',
      ids: ['kept'],
      taken: null,
      splits: [
        {
          before: { ...receipt(['b'], [edited]), transcripts },
          rightId: 'kept',
          fullyRemoved: false,
          appliedIds: ['kept'],
        },
      ],
    };
    return historyPreviewRows('undo', { past: [state(context([b])), cut], future: [] }, ctx)[1];
  };
  const otherModel = {
    ...recognition,
    model: 'another-model',
    words: JSON.stringify(full.slice(1)),
  };
  expect(preview([recognition, otherModel])).toMatchObject({
    location: 'Beat 9 · 0:01.0',
    atMs: 1000,
  });
  for (const rows of [
    [],
    [otherModel],
    [{ ...recognition, file: 'previous-file' }],
    [{ ...recognition, words: 'corrupt' }],
  ]) {
    expect(preview(rows)).toMatchObject({ location: 'Beat 9 · Beat start · 0:00.0', atMs: 0 });
  }
});

it('finds the actual visible correction on another beat in a grouped reset', () => {
  const missing = beat('missing', '1');
  const trimmed = beat('trimmed', '2');
  trimmed.editState = JSON.stringify({ ...segmentDefaults(trimmed), startMs: 5000 });
  const visible = beat('visible', '3');
  const correction = (s: Segment, text: string) =>
    JSON.stringify({ file: s.id, words: [{ text, t0: 200, t1: 220 }] });
  const ctx = context(
    [missing, trimmed, visible].map((s) => ({ ...s, captionEdit: correction(s, 'changed') })),
  );
  ctx.clipWords = new Map(
    [trimmed, visible].map((s) => [
      s.id,
      { segmentId: s.id, file: s.id, failed: false, words: [{ text: 'old', t0: 200, t1: 220 }] },
    ]),
  );
  const reset = state(context([missing, trimmed, visible]));
  const preview = historyPreviewRows('undo', { past: [reset], future: [] }, ctx);
  expect(preview).toHaveLength(1);
  expect(preview[0]).toMatchObject({
    title: 'Edit captions on 3 beats',
    location: 'Beat 3 · 0:17.0',
    atMs: 17000,
  });
});

it.each([
  { source: 'Beat', edit: 'split', expectedMs: 5000 },
  { source: 'Beat', edit: 'merge', expectedMs: 5500 },
  { source: 'Narration', edit: 'split', expectedMs: 10200 },
  { source: 'Narration', edit: 'merge', expectedMs: 11000 },
])(
  '$source first sentence $edit jumps to the edited word in both directions',
  ({ source, edit, expectedMs }) => {
    const lead = beat('lead', '1', 1000);
    const b = beat('b', '2', 12000);
    b.editState = JSON.stringify({ ...segmentDefaults(b), startMs: 2000, speed: 2 });
    const tail = beat('tail', '3');
    const ctx = context([lead, b, tail]);
    const model = [0, 200, 400, 600, 1000, 1100].map((t0, i) => ({
      text: ['Hidden', 'We', 'can', 'see', 'it.', 'Again'][i],
      t0,
      t1: t0 + 10,
    }));
    const isBeat = source === 'Beat';
    const id = isBeat ? 'b' : 'voice';
    if (isBeat)
      ctx.clipWords = new Map([['b', { segmentId: 'b', file: 'b', failed: false, words: model }]]);
    else
      ctx.takes = [
        {
          id,
          filename: id,
          transcriptModel: ctx.modelId,
          transcriptStatus: 'done',
          transcriptWords: JSON.stringify(model),
          trimStartMs: 0,
          trimEndMs: 12000,
          parts: [
            { startMs: 1000, trimStartMs: 2000, trimEndMs: 5000, playbackRate: 1.25 },
            { startMs: 7000, trimStartMs: 6000, trimEndMs: 12000, playbackRate: 1.25 },
          ],
        } as PlacedVoiceoverTake,
      ];
    const shown = composeCaptions(ctx.segments, ctx.clipWords, ctx.layout, {
      takes: ctx.takes,
      modelId: ctx.modelId,
      sourceMuted: false,
      voiceoverMuted: false,
    }).lines.filter((line) => line.clipId === id);
    const froms = shown.map((line) => line.from);
    expect(froms).toEqual(isBeat ? [1, 5] : [1, 3, 5]);
    const seeded = seedStarts(model, froms, shown[shown.length - 1].to);

    // The 2s trim edge and the first word of each narration part are automatic starts.
    // The split adds a start at source 10s; the merge removes one at source 11s.
    const edited = edit === 'split' ? splitAt(seeded, 4) : mergeWithNext(seeded, 5);
    const raw = JSON.stringify({ file: id, words: edited });
    const after = isBeat
      ? { ...context([lead, { ...b, captionEdit: raw }, tail]), clipWords: ctx.clipWords }
      : { ...ctx, takes: ctx.takes.map((take) => ({ ...take, captionEdit: raw })) };
    const narration: Step = { kind: 'narrationCaption', takeId: id, before: null, after: raw };
    expect(
      historyPreviewRows('undo', { past: [isBeat ? state(ctx) : narration], future: [] }, after)[0]
        .atMs,
    ).toBe(expectedMs);
    expect(
      historyPreviewRows('redo', { past: [], future: [isBeat ? state(after) : narration] }, ctx)[0]
        .atMs,
    ).toBe(expectedMs);

    if (isBeat) {
      // Undoing a later trim restores the edit-time grouping; the preview uses today's timeline.
      const wider = {
        ...b,
        captionEdit: raw,
        editState: JSON.stringify({ ...segmentDefaults(b), speed: 2 }),
      };
      const today = { ...context([lead, wider, tail]), clipWords: ctx.clipWords };
      const rows = historyPreviewRows(
        'undo',
        { past: [state(ctx), state(after)], future: [] },
        today,
      );
      expect(rows[1].atMs).toBe(expectedMs + 1000);
    }
  },
);

it('excludes the sentence start seeded when narration interrupts a beat', () => {
  const b = beat('b', '2');
  const ctx = context([b]);
  const words = [0, 100, 200, 400].map((t0, i) => ({ text: String(i), t0, t1: t0 + 10 }));
  ctx.clipWords = new Map([['b', { segmentId: 'b', file: 'b', failed: false, words }]]);
  const part = { startMs: 1000, trimStartMs: 0, trimEndMs: 1000, playbackRate: 1 };
  ctx.takes = [
    {
      ...part,
      id: 'voice',
      filename: 'voice',
      parts: [part],
      transcriptStatus: 'done',
      transcriptModel: ctx.modelId,
      transcriptWords: JSON.stringify([{ text: 'aside', t0: 0, t1: 100 }]),
    } as PlacedVoiceoverTake,
  ];
  const lines = composeCaptions(ctx.segments, ctx.clipWords, ctx.layout, {
    takes: ctx.takes,
    modelId: ctx.modelId,
    sourceMuted: false,
    voiceoverMuted: false,
  }).lines.filter((line) => line.clipId === 'b');
  const starts = lines.map((line) => line.from);
  expect(starts).toEqual([0, 2]); // Source captions resume at 2s after the aside.
  const seeded = seedStarts(words, starts, lines[1].to);
  const edited = { ...b, captionEdit: JSON.stringify({ file: 'b', words: splitAt(seeded, 3) }) };
  const after = { ...context([edited]), clipWords: ctx.clipWords, takes: ctx.takes };
  expect(historyPreviewRows('undo', { past: [state(ctx)], future: [] }, after)[0].atMs).toBe(4000);
  expect(historyPreviewRows('redo', { past: [], future: [state(after)] }, ctx)[0].atMs).toBe(4000);
});
