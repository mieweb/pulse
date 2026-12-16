import { describe, expect, it, jest } from '@jest/globals';

import { type ClipAnchor, END } from '@/core/clip-anchor';

import {
  batchWriting,
  editorAddAnchor,
  editorAddActions,
  editorAddSections,
  groupAdditions,
  type MediaBatch,
  playheadGoal,
  playheadGoalMs,
} from './editor-additions';

describe('editorAddAnchor', () => {
  const clips = [
    { id: 'a', sourceKey: 'a-key', edit: { startMs: 1000, endMs: 3000, speed: 2 } },
    { id: 'b', sourceKey: 'b-key', edit: { startMs: 0, endMs: 2000, speed: 1 } },
    { id: 'c', sourceKey: 'c-key', edit: { startMs: 0, endMs: 1000, speed: 1 } },
  ];
  const layout = { starts: [0, 1000, 3000], totalMs: 4000 };

  it.each<[number, ClipAnchor]>([
    [250, { before: 'a', next: 'b' }],
    [499.999, { before: 'a', next: 'b' }],
    [500, { before: 'b', next: 'c' }],
    [750, { before: 'b', next: 'c' }],
    [1000, { before: 'b', next: 'c' }],
    [1999, { before: 'b', next: 'c' }],
    [2000, { before: 'c' }],
    [3500, END],
    [4000, END],
  ])('keeps beats whole in Clips view at %s ms, putting midpoint ties after', (ms, expected) => {
    const fresh = jest.fn(() => 'right');
    expect(editorAddAnchor('clips', clips, layout, ms, fresh)).toEqual(expected);
    expect(fresh).not.toHaveBeenCalled();
  });

  it('splits at the exact source point in Timeline view at the same midpoint', () => {
    expect(editorAddAnchor('timeline', clips, layout, 500, () => 'right')).toEqual({
      before: 'a',
      next: 'b',
      split: { sourceMs: 2000, sourceKey: 'a-key', rightId: 'right', offsetMs: 500 },
    });
  });
});

describe('groupAdditions', () => {
  const start = (): MediaBatch => ({ key: 'photos', writing: [], landed: [] });
  it('makes each addition one step, the playhead after its last clip', () => {
    expect(groupAdditions(null, ['x', 'y'], false)).toEqual({
      steps: [{ ids: ['x', 'y'] }],
      batch: null,
      placeAfter: 'y',
    });
    expect(groupAdditions(null, [], false)).toEqual({ steps: [], batch: null, placeAfter: null });
  });

  it('registers the batch at first commit and extends it beneath intervening changes', () => {
    let batch = batchWriting(start(), 'i1');
    let r = groupAdditions(batch, ['i1'], true);
    expect(r.steps).toEqual([{ ids: ['i1'], batchKey: 'photos' }]);
    expect(r.placeAfter).toBeNull();
    batch = batchWriting(r.batch!, 'i2');
    // The screen take lands while i2 is being made: a step of its own, now.
    r = groupAdditions(batch, ['s'], true);
    expect(r).toMatchObject({ steps: [{ ids: ['s'] }], placeAfter: 's' });
    // A later photo extends the first step, even if an edit or screen take is above it now.
    r = groupAdditions(r.batch, ['i2'], true);
    expect(r.steps).toEqual([{ ids: ['i2'], batchKey: 'photos' }]);
    expect(r.placeAfter).toBeNull();
    // The promise ending moves the playhead, without registering the photos a second time.
    expect(groupAdditions(r.batch, [], false)).toEqual({
      steps: [],
      batch: null,
      placeAfter: 'i2',
    });
  });

  it('a batch that ended while the editor was covered is recorded once, on its return', () => {
    // Nothing was taken while covered: all of it comes in at once, the batch over.
    const batch = batchWriting(batchWriting(start(), 'i1'), 'i2');
    const back = groupAdditions(batch, ['i1', 's', 'i2'], false);
    expect(back).toEqual({
      steps: [
        { ids: ['i1'], batchKey: 'photos' },
        { ids: ['s'] },
        { ids: ['i2'], batchKey: 'photos' },
      ],
      batch: null,
      placeAfter: 'i2',
    });
    // The next take (another focus, the batch's end heard too) records nothing again.
    expect(groupAdditions(back.batch, [], false).steps).toEqual([]);
  });

  it('a batch whose only image failed records nothing', () => {
    // Its id was told as it was about to be written, but its row never went in.
    const batch = batchWriting(start(), 'i1');
    expect(groupAdditions(batch, [], false)).toEqual({
      steps: [],
      batch: null,
      placeAfter: null,
    });
  });

  it('seals a partially canceled batch using only clips that committed', () => {
    let batch = batchWriting(start(), 'i1');
    const first = groupAdditions(batch, ['i1'], true);
    batch = batchWriting(first.batch!, 'failed-image');
    expect(groupAdditions(batch, [], false)).toEqual({
      steps: [],
      batch: null,
      placeAfter: 'i1',
    });
  });

  it('does not extend history twice if an already-recorded batch id is replayed', () => {
    const first = groupAdditions(batchWriting(start(), 'i1'), ['i1'], true);
    expect(groupAdditions(first.batch, ['i1'], true)).toEqual({
      steps: [],
      batch: first.batch,
      placeAfter: null,
    });
  });
});

describe('editorAddActions', () => {
  // Clips a 0–1000, b 1000–3000, c 3000–4000; the playhead moves during a conversion.
  const ids = ['a', 'b', 'c'];
  let playhead = 0;
  const clips = ids.map((id, i) => ({
    id,
    edit: { startMs: 0, endMs: i === 1 ? 2000 : 1000, speed: 1 },
    sourceKey: `${id}.mp4`,
  }));
  const anchorNow = () =>
    editorAddAnchor(
      'timeline',
      clips,
      { starts: [0, 1000, 3000], totalMs: 4000 },
      playhead,
      () => 'right',
    );

  it('Videos and photos freezes the exact source cut as tapped, wherever the playhead moves meanwhile', () => {
    let readLater: (() => ClipAnchor) | null = null;
    const pause = jest.fn();
    const { actions, mediaAction } = editorAddActions({
      anchorNow,
      pause,
      // As the editor passes it on: read as each clip's row is written.
      importMedia: (anchor) => {
        readLater = () => anchor;
      },
    });
    playhead = 1200; // 200 source ms inside b
    expect(actions.find((a) => a.key === 'import')).toBe(mediaAction);
    mediaAction.onPress();
    expect(pause).toHaveBeenCalled();
    // Scrubbed (or played) to c while the first clip converts.
    playhead = 3200;
    expect(readLater!()).toEqual({
      before: 'b',
      next: 'c',
      split: { sourceMs: 200, sourceKey: 'b.mp4', rightId: 'right', offsetMs: 200 },
    });
  });

  it('groups available video sources between the single Spotlight action and Narrate in track order', () => {
    const base = { anchorNow, pause: () => {}, importMedia: () => {} };
    const openVoiceover = jest.fn();
    const available = editorAddSections(editorAddActions(base).actions, undefined, openVoiceover);
    expect(available.map((section) => section.map((action) => action.key))).toEqual([
      ['import'],
      ['voiceover'],
    ]);
    expect(available[1][0].onPress).toBe(openVoiceover);
    const record = jest.fn();
    const { actions: all } = editorAddActions({
      ...base,
      record,
      recordScreen: () => {},
      fromAnotherPulse: () => {},
    });
    const addSpotlight = jest.fn();
    const sections = editorAddSections(all, addSpotlight, openVoiceover);
    expect(sections.map((section) => section.map((action) => action.label))).toEqual([
      ['Add Spotlight'],
      ['Camera', 'Screen', 'Videos and photos', 'Other Pulse'],
      ['Narrate'],
    ]);
    sections[0][0].onPress();
    expect(addSpotlight).toHaveBeenCalledTimes(1);
    playhead = 0;
    all[0].onPress();
    expect(record).toHaveBeenCalledWith({ before: 'a', next: 'b' });
  });

  it('keeps capture and import available without Narrate when there is no preview', () => {
    const { actions } = editorAddActions({
      anchorNow,
      pause: () => {},
      record: () => {},
      recordScreen: () => {},
      importMedia: () => {},
    });
    expect(editorAddSections(actions, undefined, undefined)).toEqual([actions]);
  });

  it('shares camera and screen actions with + and pauses before reading the insertion point', () => {
    const record = jest.fn();
    const recordScreen = jest.fn();
    const pause = jest.fn(() => {
      playhead = 1200;
    });
    const { cameraAction, screenAction, actions } = editorAddActions({
      anchorNow,
      pause,
      record,
      recordScreen,
      importMedia: () => {},
    });
    expect(cameraAction).toBe(actions.find((action) => action.key === 'record'));
    expect(screenAction).toBe(actions.find((action) => action.key === 'screen'));
    for (const action of [cameraAction, screenAction]) {
      playhead = 0;
      action!.onPress();
    }
    expect(pause).toHaveBeenCalledTimes(2);
    for (const add of [record, recordScreen]) {
      expect(add).toHaveBeenCalledTimes(1);
      expect(add).toHaveBeenCalledWith({
        before: 'b',
        next: 'c',
        split: { sourceMs: 200, sourceKey: 'b.mp4', rightId: 'right', offsetMs: 200 },
      });
    }
  });

  it('omits unavailable capture shortcuts and their menu items together', () => {
    const base = { anchorNow, pause: () => {}, importMedia: () => {} };
    const noCapture = editorAddActions(base);
    expect(noCapture.cameraAction).toBeUndefined();
    expect(noCapture.screenAction).toBeUndefined();
    expect(noCapture.actions).toEqual([noCapture.mediaAction]);
    const cameraOnly = editorAddActions({ ...base, record: () => {} });
    expect(cameraOnly.screenAction).toBeUndefined();
    expect(cameraOnly.actions).toEqual([cameraOnly.cameraAction, cameraOnly.mediaAction]);
  });

  it('appends every media type when the playhead is at the end', () => {
    const add = jest.fn();
    const { actions } = editorAddActions({
      anchorNow,
      pause: () => {},
      record: add,
      recordScreen: add,
      importMedia: add,
      fromAnotherPulse: add,
    });
    playhead = 4000;
    for (const action of actions) action.onPress();
    expect(add).toHaveBeenCalledTimes(4);
    expect(add.mock.calls.every(([anchor]) => anchor === END)).toBe(true);
  });
});

describe('playheadGoal', () => {
  // Clips a 0–1000, b 1000–3000, c 3000–4000.
  const ids = ['a', 'b', 'c'];
  const starts = [0, 1000, 3000];
  const ms = (goal: ReturnType<typeof playheadGoal>) =>
    goal && playheadGoalMs(goal, ids, starts, 4000);

  it('after the clips added, as before, when the recorder came back by ✕ or back', () => {
    expect(playheadGoal(null, 'b')).toEqual({ after: 'b' });
    expect(ms(playheadGoal(null, 'a'))).toBe(1000);
    expect(ms(playheadGoal(null, 'c'))).toBe(4000);
    expect(playheadGoal(null, null)).toBeNull();
  });

  it('at the recorder’s cursor when it came back on its Edit, over the clips added', () => {
    // Clip b recorded before c, then the cursor moved to the start before Edit.
    expect(playheadGoal({ before: 'a', next: 'b' }, 'b')).toEqual({
      at: { before: 'a', next: 'b' },
    });
    expect(ms(playheadGoal({ before: 'a', next: 'b' }, 'b'))).toBe(0);
    expect(ms(playheadGoal({ before: 'c' }, null))).toBe(3000);
    expect(ms(playheadGoal(END, 'a'))).toBe(4000);
  });

  it('waits for a clip added that the list doesn’t have yet; a place never waits', () => {
    expect(playheadGoalMs({ after: 'new' }, ids, starts, 4000)).toBeNull();
    expect(playheadGoalMs({ at: { before: 'gone', next: 'b' } }, ids, starts, 4000)).toBe(1000);
  });
});
