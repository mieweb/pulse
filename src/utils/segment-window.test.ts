import { describe, expect, it } from '@jest/globals';

import type { Segment } from '@/db/schema';
import {
  bakedAudioEdit,
  canonicalEdit,
  canNarrateStill,
  canStabilizeBeat,
  clipRender,
  editTimelineMs,
  editWithPictureHold,
  effFile,
  effMs,
  indexAtGlobalMs,
  parseEdit,
  resetSegmentEdit,
  retainedPictureHold,
  segmentDefaults,
  segmentEditValue,
  segmentOffsets,
  segmentSignature,
  splitSegmentAt,
} from './segment-window';

// Minimal Segment factory — only the fields the timeline math reads.
const seg = (over: Partial<Segment>): Segment =>
  ({
    id: 'x',
    originalFilename: 'orig.mp4',
    editedFilename: null,
    durationMs: 1000,
    editedDurationMs: null,
    editState: null,
    ...over,
  }) as Segment;

// An editState as older versions saved it (undo/redo included).
const edit = (over: Record<string, unknown> = {}) =>
  JSON.stringify({
    v: 1,
    startMs: 200,
    endMs: 800,
    rotation: 0,
    flipped: false,
    crop: null,
    muted: false,
    speed: 1,
    undo: [],
    redo: [],
    ...over,
  });

it('excludes photos from stabilization even when trimmed, retimed or already stabilized', () => {
  const photo = seg({ stillImage: 'photo.jpg' });
  expect(canNarrateStill(photo)).toBe(true);
  expect(canStabilizeBeat(photo)).toBe(false);
  expect(canStabilizeBeat({ ...photo, editState: edit({ speed: 2 }) })).toBe(false);
  const stabilized = { stabilization: '{}', stabilizationSource: 'retained.mp4' };
  expect(canStabilizeBeat({ ...photo, ...stabilized })).toBe(false);
  expect(canNarrateStill({ ...photo, ...stabilized })).toBe(false);
  expect(canStabilizeBeat(seg({}))).toBe(true);
  expect(canStabilizeBeat(seg(stabilized))).toBe(true);
});

describe('clipRender', () => {
  it('plays an unedited clip whole', () => {
    expect(clipRender(seg({}))).toMatchObject({ file: 'orig.mp4', inMs: 0, outMs: 1000, speed: 1 });
  });

  it('plays an edited clip as the original through its saved settings', () => {
    const r = clipRender(
      seg({
        editState: edit({
          rotation: 1,
          flipped: true,
          muted: true,
          speed: 2,
          crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
        }),
      }),
    );
    expect(r).toEqual({
      file: 'orig.mp4',
      inMs: 200,
      outMs: 800,
      speed: 2,
      muted: true,
      rotation: 1,
      flipped: true,
      crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
    });
  });

  it('plays a legacy baked edit whole, ignoring any settings', () => {
    const r = clipRender(
      seg({ editedFilename: 'edit.mp4', editedDurationMs: 400, editState: edit() }),
    );
    expect(r).toMatchObject({ file: 'edit.mp4', inMs: 0, outMs: 400, speed: 1, rotation: 0 });
  });

  it('keeps a baked movie muted through a picture hold copy and retains the hold on unmute', () => {
    const movie = seg({ editedFilename: 'baked.mp4', editedDurationMs: 400, holdEndMs: 300 });
    const held = { ...movie, editState: editWithPictureHold(movie, 100) };
    const muted = { ...held, editState: bakedAudioEdit(held, true) };
    expect(retainedPictureHold(muted)).toBe(100);

    const copy = { ...muted, id: 'copy', editState: editWithPictureHold(muted, 300) };
    expect(clipRender(copy)).toMatchObject({ file: 'baked.mp4', outMs: 400, muted: true });
    expect(retainedPictureHold(copy)).toBe(300);
    const audible = { ...copy, editState: bakedAudioEdit(copy, false) };
    expect(clipRender(audible)).toEqual(clipRender(movie));
    expect(retainedPictureHold(audible)).toBe(300);
    expect(audible.editState).toBe(editWithPictureHold(movie, 300));
  });

  it('treats an unusable editState as unedited and clamps the window to the source', () => {
    expect(clipRender(seg({ editState: 'not json' }))).toMatchObject({ inMs: 0, outMs: 1000 });
    expect(clipRender(seg({ editState: edit({ speed: 9 }) }))).toMatchObject({
      inMs: 0,
      outMs: 1000,
    });
    expect(clipRender(seg({ durationMs: 500, editState: edit() }))).toMatchObject({
      inMs: 200,
      outMs: 500,
    });
  });
});

describe('effMs with edits', () => {
  it('is the trimmed window at the saved speed', () => {
    expect(effMs(seg({ editState: edit() }))).toBe(600);
    expect(effMs(seg({ editState: edit({ speed: 2 }) }))).toBe(300);
    expect(editTimelineMs(edit({ speed: 1.25 }))).toBe(480);
  });
});

describe('effFile / effMs', () => {
  it('uses the edited file and duration when present, else the original', () => {
    expect(effFile(seg({ editedFilename: 'edit.mp4' }))).toBe('edit.mp4');
    expect(effFile(seg({ editedFilename: null }))).toBe('orig.mp4');
    expect(
      effMs(seg({ editedFilename: 'edit.mp4', durationMs: 1000, editedDurationMs: 400 })),
    ).toBe(400);
    expect(effMs(seg({ durationMs: 1000, editedDurationMs: null }))).toBe(1000);
  });

  it('never reports a negative contribution', () => {
    expect(effMs(seg({ durationMs: -50, editedDurationMs: null }))).toBe(0);
  });
});

describe('segmentOffsets', () => {
  it('produces prefix sums of effective durations', () => {
    const segs = [seg({ durationMs: 1000 }), seg({ durationMs: 500 }), seg({ durationMs: 2000 })];
    expect(segmentOffsets(segs)).toEqual([0, 1000, 1500]);
  });
});

describe('segmentSignature', () => {
  it('changes when a segment gains an edit or when a re-edit lands at a new revision path', () => {
    const pristine = [seg({ id: 'a' }), seg({ id: 'b' })];
    const edited = [seg({ id: 'a', editedFilename: 'a.edited.100.mp4' }), seg({ id: 'b' })];
    const reEdited = [seg({ id: 'a', editedFilename: 'a.edited.200.mp4' }), seg({ id: 'b' })];

    expect(segmentSignature(edited)).not.toBe(segmentSignature(pristine));
    // Every edit writes a distinct revision-stamped file, so replacing an existing edit must
    // also produce a new signature — this is what invalidates merge/transcript/preview caches.
    expect(segmentSignature(reEdited)).not.toBe(segmentSignature(edited));
  });

  it('keeps the same preview and media cache keys when a beat is titled or cleared', () => {
    const clip = seg({ id: 'a', label: '3', editState: edit() });
    const signature = segmentSignature([clip]);
    expect(segmentSignature([{ ...clip, title: 'Trailhead' }])).toBe(signature);
    expect(segmentSignature([{ ...clip, title: null }])).toBe(signature);
  });

  it('is stable when nothing changed', () => {
    const a = [seg({ id: 'a', editedFilename: 'a.edited.100.mp4' })];
    const b = [seg({ id: 'a', editedFilename: 'a.edited.100.mp4' })];
    expect(segmentSignature(a)).toBe(segmentSignature(b));
  });
});

describe('segmentSignature with edits', () => {
  it('keeps the file-only key for unedited clips, so existing caches stay valid', () => {
    expect(segmentSignature([seg({ id: 'a' }), seg({ id: 'b', originalFilename: 'b.mp4' })])).toBe(
      'orig.mp4|b.mp4',
    );
  });

  it('changes with the edit but not with undo/redo history', () => {
    const base = segmentSignature([seg({ editState: edit() })]);
    expect(segmentSignature([seg({ editState: edit({ endMs: 700 }) })])).not.toBe(base);
    expect(segmentSignature([seg({ editState: edit({ undo: [{ startMs: 0 }] }) })])).toBe(base);
    expect(segmentSignature([seg({})])).not.toBe(base);
  });

  it('canonicalises an edit without its history', () => {
    const c = canonicalEdit(edit({ undo: [{ startMs: 0 }] }));
    expect(c && JSON.parse(c)).toEqual({
      v: 1,
      startMs: 200,
      endMs: 800,
      rotation: 0,
      flipped: false,
      crop: null,
      muted: false,
      speed: 1,
    });
    expect(canonicalEdit(null)).toBeNull();
  });
});

describe('indexAtGlobalMs', () => {
  const segs = [seg({ durationMs: 1000 }), seg({ durationMs: 500 }), seg({ durationMs: 2000 })];
  const offsets = segmentOffsets(segs); // [0, 1000, 1500]

  it('maps a global position to the containing clip', () => {
    expect(indexAtGlobalMs(segs, offsets, 0)).toBe(0);
    expect(indexAtGlobalMs(segs, offsets, 999)).toBe(0);
    expect(indexAtGlobalMs(segs, offsets, 1000)).toBe(1);
    expect(indexAtGlobalMs(segs, offsets, 1600)).toBe(2);
  });

  it('skips zero-length clips and never lands on them', () => {
    const withZero = [seg({ durationMs: 1000 }), seg({ durationMs: 0 }), seg({ durationMs: 2000 })];
    const offs = segmentOffsets(withZero); // [0, 1000, 1000]
    expect(indexAtGlobalMs(withZero, offs, 1000)).toBe(2);
  });
});

describe('split clip source bounds', () => {
  it('splits the rendered interval while retaining edits, metadata and the same source file', () => {
    const source = seg({
      id: 'a',
      durationMs: 2000,
      label: '7',
      captionEdit: '{"file":"orig.mp4","words":[]}',
      editState: edit({
        endMs: 1600,
        speed: 2,
        rotation: 1,
        flipped: true,
        muted: true,
        crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
      }),
    });
    const { left, right } = splitSegmentAt(source, 800, 'b');
    expect(left).toMatchObject({ id: 'a', originalFilename: 'orig.mp4', durationMs: 2000 });
    expect(right).toMatchObject({ id: 'b', originalFilename: 'orig.mp4', durationMs: 2000 });
    for (const half of [left, right]) {
      expect(half.captionEdit).toBe(source.captionEdit);
      expect(half.label).toBe(source.label);
      expect(half.editedFilename).toBeNull();
      expect(clipRender(half)).toMatchObject({
        speed: 2,
        rotation: 1,
        flipped: true,
        muted: true,
        crop: { x: 0.1, y: 0.2, w: 0.5, h: 0.4 },
      });
    }
    expect(parseEdit(left.editState)).toMatchObject({
      startMs: 200,
      endMs: 800,
      baseWindow: { startMs: 200, endMs: 800 },
    });
    expect(parseEdit(right.editState)).toMatchObject({
      startMs: 800,
      endMs: 1600,
      baseWindow: { startMs: 800, endMs: 1600 },
    });
    expect(left.editedDurationMs).toBe(300);
    expect(right.editedDurationMs).toBe(400);
    expect(effMs(left) + effMs(right)).toBe(effMs(source));
    expect(parseEdit(source.editState)?.baseWindow).toBeUndefined();
  });

  it('keeps reset and raw saves inside each half rather than revealing its sibling', () => {
    const { right } = splitSegmentAt(seg({ editState: edit({ speed: 2, muted: true }) }), 500, 'b');
    const reset = resetSegmentEdit(right);
    expect(parseEdit(reset)).toEqual({
      startMs: 500,
      endMs: 800,
      rotation: 0,
      flipped: false,
      crop: null,
      muted: false,
      speed: 1,
      baseWindow: { startMs: 500, endMs: 800 },
    });
    expect(segmentEditValue(right, null)).toBe(reset);
    expect(segmentDefaults(right)).toEqual(parseEdit(reset));
    expect(parseEdit(segmentEditValue(right, edit({ startMs: 0, endMs: 1000 })))).toMatchObject({
      startMs: 500,
      endMs: 800,
      baseWindow: { startMs: 500, endMs: 800 },
    });
    expect(
      parseEdit(
        segmentEditValue(
          right,
          edit({ startMs: 0, endMs: 1000, baseWindow: { startMs: 0, endMs: 1000 } }),
        ),
      ),
    ).toMatchObject({ startMs: 500, endMs: 800, baseWindow: { startMs: 500, endMs: 800 } });
    expect(resetSegmentEdit(seg({ editState: edit() }))).toBeNull();
  });

  it('preserves existing raw editor fields while bounding a split half', () => {
    const value = JSON.stringify({
      ...JSON.parse(edit({ startMs: 0, endMs: 1000 })),
      undo: [{ startMs: 0, endMs: 1000 }],
      redo: [],
      editorVersion: 1,
    });
    expect(segmentEditValue(seg({}), value)).toBe(value);
    const { right } = splitSegmentAt(seg({}), 400, 'b');
    const stored = JSON.parse(segmentEditValue(right, value)!);
    expect(stored).toMatchObject({
      startMs: 400,
      endMs: right.durationMs,
      baseWindow: { startMs: 400, endMs: right.durationMs },
      undo: [{ startMs: 0, endMs: 1000 }],
      redo: [],
      editorVersion: 1,
    });
  });

  it('canonicalizes and renders bounded trims, including a disjoint raw window', () => {
    const baseWindow = { startMs: 300, endMs: 700 };
    const outside = edit({ startMs: 0, endMs: 1000, baseWindow });
    expect(parseEdit(canonicalEdit(outside))).toMatchObject({
      startMs: 300,
      endMs: 700,
      baseWindow,
    });
    expect(clipRender(seg({ editState: outside }))).toMatchObject({ inMs: 300, outMs: 700 });
    expect(parseEdit(edit({ startMs: 800, endMs: 900, baseWindow }))).toMatchObject({
      startMs: 300,
      endMs: 700,
      baseWindow,
    });
  });

  it('narrows bounds again when a split half is itself trimmed and split', () => {
    const { right } = splitSegmentAt(seg({}), 400, 'b');
    const trimmed = {
      ...right,
      editState: segmentEditValue(right, edit({ startMs: 500, endMs: 900 })),
    };
    const next = splitSegmentAt(trimmed, 700, 'c');
    expect(parseEdit(next.left.editState)?.baseWindow).toEqual({ startMs: 500, endMs: 700 });
    expect(parseEdit(next.right.editState)?.baseWindow).toEqual({ startMs: 700, endMs: 900 });
  });

  it('normalizes generated legacy halves to the baked effective source without changing the original', () => {
    const source = seg({ editedFilename: 'baked.mp4', editedDurationMs: 600, editState: edit() });
    const { left, right } = splitSegmentAt(source, 200, 'b');
    for (const half of [left, right]) {
      expect(half.originalFilename).toBe('baked.mp4');
      expect(half.durationMs).toBe(600);
      expect(half.editedFilename).toBeNull();
      expect(clipRender(half)).toMatchObject({ file: 'baked.mp4', speed: 1, rotation: 0 });
    }
    expect(left.editedDurationMs).toBe(200);
    expect(right.editedDurationMs).toBe(400);
    expect(source.editedFilename).toBe('baked.mp4');
    expect(source.originalFilename).toBe('orig.mp4');
  });

  it.each([200, 800, 0, 1000, NaN, Infinity])(
    'rejects a split outside the active interior: %s',
    (at) => {
      expect(() => splitSegmentAt(seg({ editState: edit() }), at, 'b')).toThrow('inside the clip');
    },
  );
});
