import { beforeEach, expect, it } from '@jest/globals';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

import '@/test-support/project-cut-fixture';
import { env } from '@/test-support/expo-fs-node';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { clipRender, renderKey } from '@/utils/segment-window';
import { db, expoDb } from './client';
import { historyCheckpoint } from './undo-history';
import {
  copyClipsInto,
  resetEdit,
  restoreSegments,
  setBeatTitle,
  setEditState,
  splitSegment,
  takeOutSegments,
} from './drafts';
import { parsePersistedHistory } from './persisted-history';
import { applyProjectCut, createProjectCut, readProjectCutSource } from './project-cut';
import { drafts, segments, voiceoverTakes } from './schema';
import { addVoiceoverTake, setCutAnchors, undoVoiceoverTake } from './voiceovers';

beforeEach(() => {
  db.delete(voiceoverTakes).run();
  db.delete(segments).where(eq(segments.id, 'b')).run();
  db.update(segments)
    .set({ durationMs: 3000, editedDurationMs: null, editState: null })
    .where(eq(segments.id, 'a'))
    .run();
});

const source = () => readProjectCutSource('test');

async function record(
  segmentId: string | undefined,
  startMs: number,
  durationMs: number,
  replaceTakeId?: string,
  draftId = 'test',
) {
  const cacheUri = join(env.docDir, 'recording.caf');
  writeFileSync(cacheUri, 'narration');
  return addVoiceoverTake({
    draftId,
    cacheUri,
    extendVideoSegmentId: segmentId,
    startMs,
    recordStartMs: startMs,
    durationMs,
    replaceTakeId,
  });
}

function split() {
  const video = source().segments[0];
  return splitSegment('test', {
    before: video.id,
    split: {
      rightId: 'right',
      sourceKey: renderKey(video),
      sourceMs: 1000,
      offsetMs: 1000,
    },
  });
}

const holds = () => source().segments.map((s) => s.holdEndMs ?? 0);
const parts = (draftId: string) => {
  const { takes, segments } = readProjectCutSource(draftId);
  return placeVoiceoverTakes(takes, segments);
};

const cut = () => ({
  sourceDraftId: 'test',
  expectedSourceSignature: source().signature,
  windows: [{ startMs: 0, endMs: 4000 }],
  mode: 'cue' as const,
});

it('preserves a correction spoken across a freeze when Extend later recomputes that frame', async () => {
  const owner = await record('a', 0, 7000);
  const correction = await record(undefined, 4000, 2000, owner.id);
  const check = () =>
    expect(parts('test').find((t) => t.id === correction.id)?.parts).toEqual([
      { startMs: 4000, trimStartMs: 0, trimEndMs: 2000, playbackRate: 1 },
    ]);
  expect(holds()).toEqual([4000]); // Recording across beats keeps the existing cuts.
  check();
  const prefix = await record('a', 0, 1000);
  expect(holds()).toEqual([3000]); // Original audio ends at four seconds; the correction ends at six.
  check();
  const undoPrefix = await undoVoiceoverTake('test', true, prefix.id);
  expect(holds()).toEqual([3000]);
  await undoPrefix!.redo();
  check();
  const undoCorrection = await undoVoiceoverTake('test', true, correction.id);
  expect(holds()).toEqual([4000]);
  expect(await undoCorrection!.redo()).toBeTruthy();
  check();
  const second = await record('a', 5100, 100, correction.id);
  expect(holds()).toEqual([2200]); // Trimming the Across take leaves its first 1.1 seconds.
  const undoSecond = await undoVoiceoverTake('test', true, second.id);
  expect(holds()).toEqual([3000]);
  check();
  await undoSecond!.redo();
  expect(holds()).toEqual([2200]);
});

it('retains only the reviewed portion of an Across correction when the same frame is extended again', async () => {
  const owner = await record('a', 0, 7000);
  const correction = await record(undefined, 4000, 2000, owner.id);
  await applyProjectCut({ ...cut(), windows: [{ startMs: 0, endMs: 5000 }] });
  const kept = source().segments[0];
  const expected = [{ startMs: 4000, trimStartMs: 0, trimEndMs: 1000, playbackRate: 1 }];
  const check = () =>
    expect(parts('test').find((t) => t.id === correction.id)?.parts).toEqual(expected);
  check();
  await record(kept.id, 4900, 2100);
  expect(holds()).toEqual([4000]);
  check();
});

it('keeps the reviewed hold prefix during later recordings, take Undo/Redo and picture cut Undo/Redo', async () => {
  const later = await record('a', 2500, 4500);
  await applyProjectCut(cut());
  const videoId = source().segments[0].id;
  const check = (holdMs: number, keptSamples: number) => {
    expect(holds()).toEqual([holdMs]);
    expect(
      parts('test')
        .find((t) => t.id === later.id)
        ?.parts.at(-1)?.trimEndMs,
    ).toBe(keptSamples);
  };
  check(1000, 1500);
  const earlier = await record(videoId, 0, 1000);
  check(1000, 1500);
  const undo = await undoVoiceoverTake('test', true, earlier.id);
  check(1000, 1500);
  await undo!.redo();
  check(1000, 1500);
  // A fresh, longer hold must not expose the discarded samples from the older take.
  await record(videoId, 3900, 1100);
  check(2000, 1500);
  const step = parsePersistedHistory(source().draft.undoHistory, 'test')!.past.at(-1)!;
  if (step.kind !== 'added' || !step.legacyAnchors) throw new Error('Missing cut history');
  const anchors = step.legacyAnchors;
  const removed = await takeOutSegments(step.ids, step.splits, (tx) =>
    setCutAnchors(tx, 'test', anchors, 'undo'),
  );
  check(4000, 4500);
  await restoreSegments(removed!, (tx) => setCutAnchors(tx, 'test', anchors, 'redo'));
  check(2000, 1500);
});

it('keeps the copied take attached to its frozen frame after trimming that frame away and restoring it', async () => {
  await record('a', 2500, 4500);
  const { draftId } = await createProjectCut({ ...cut(), name: 'copy' });
  const [video] = readProjectCutSource(draftId).segments;
  expect(video.holdEndMs).toBe(1000);
  await setEditState(video.id, JSON.stringify({ ...JSON.parse(video.editState!), endMs: 2500 }));
  expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBeNull();
  await setEditState(video.id, video.editState!);
  expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBe(1000);
  expect(parts(draftId)[0].parts).toEqual([
    { startMs: 2500, trimStartMs: 0, trimEndMs: 1500, playbackRate: 1 },
  ]);
});

it('replays split rows against their current owning take, including when the take is undone while the split is undone', async () => {
  const receipt = await split();
  const owner = await record('right', 1000, 6000);
  expect(holds()).toEqual([0, 4000]);
  await setBeatTitle('test', 'a', 'Approach');
  await setBeatTitle('test', 'right', 'Arrival');
  const taken = await takeOutSegments(['right'], [receipt]);
  expect(source().segments[0].title).toBe('Approach');
  expect(holds()).toEqual([4000]);
  expect(parts('test')[0].parts[0].trimEndMs).toBe(6000);
  await setBeatTitle('test', 'a', 'Crossing');
  await restoreSegments(taken!, undefined, 'test', [receipt]);
  expect(source().segments.map((s) => s.title)).toEqual(['Crossing', 'Arrival']);
  expect(holds()).toEqual([0, 4000]);
  const again = await takeOutSegments(['right'], [receipt]);
  const undoOwner = await undoVoiceoverTake('test', true, owner.id);
  expect(holds()).toEqual([0]);
  await restoreSegments(again!);
  expect(holds()).toEqual([0, 0]);
  await undoOwner!.redo();
  expect(holds()).toEqual([0, 4000]);
});

it('updates the preceding take’s frame when a correction starts on a different split sibling', async () => {
  const owner = await record('a', 0, 7000);
  await split();
  expect(holds()).toEqual([0, 4000]);
  const correction = await record('a', 500, 300, owner.id);
  expect(holds()).toEqual([0, 0]);
  const undo = await undoVoiceoverTake('test', true, correction.id);
  expect(holds()).toEqual([0, 4000]);
  await undo!.redo();
  expect(holds()).toEqual([0, 0]);
  expect(source().segments.map((s) => clipRender(s).outMs)).toEqual([1000, 3000]);
});

it('recovers a pre-fix retained hold and the uncut anchor in its existing picture history', async () => {
  const owner = await record('a', 2500, 4500);
  await applyProjectCut(cut());
  const kept = source();
  const history = JSON.parse(kept.draft.undoHistory!);
  const historicalCut = history.past.at(-1);
  delete historicalCut.legacyAnchors;
  // Older replay snapshots stored the entire visual hold, including time supplied by the take.
  historicalCut.splits[0].before.rows[0].holdEndMs = 4000;
  db.update(drafts)
    .set({ undoHistory: JSON.stringify(history) })
    .where(eq(drafts.id, 'test'))
    .run();
  db.update(voiceoverTakes)
    .set({ pictureAnchor: owner.pictureAnchor })
    .where(eq(voiceoverTakes.id, owner.id))
    .run();
  const prefix = await record(kept.segments[0].id, 0, 1000);
  expect(holds()).toEqual([1000]);
  const undo = await undoVoiceoverTake('test', true, prefix.id);
  expect(holds()).toEqual([1000]);
  await undo!.redo();
  const step = parsePersistedHistory(source().draft.undoHistory, 'test')!.past.at(-1)!;
  if (step.kind !== 'added' || !step.legacyAnchors) throw new Error('Missing cut history');
  const anchors = step.legacyAnchors;
  const taken = await takeOutSegments(step.ids, step.splits, (tx) =>
    setCutAnchors(tx, 'test', anchors, 'undo'),
  );
  expect(holds()).toEqual([4000]);
  await restoreSegments(taken!, (tx) => setCutAnchors(tx, 'test', anchors, 'redo'));
  expect(holds()).toEqual([1000]);
});

it.each([false, true])(
  'preserves a whole Other Pulse freeze through recording, Undo, Redo and trim (pre-fix copy %s)',
  async (legacy) => {
    const owner = await record('a', 0, 7000);
    db.insert(drafts).values({ id: 'target' }).run();
    const {
      segmentIds: [id],
    } = await copyClipsInto('target', 'test', ['a'], { at: 'end' });
    const picture = () => readProjectCutSource('target');
    const hold = () => picture().segments[0].holdEndMs;
    expect(picture().takes).toHaveLength(0);
    expect(hold()).toBe(4000);
    if (legacy) {
      // Earlier Other Pulse copies carried only the rendered freeze, with an ordinary null edit.
      db.update(segments).set({ editState: null }).where(eq(segments.id, id)).run();
      const saved = JSON.parse(picture().draft.undoHistory!);
      saved.checkpoint = historyCheckpoint(expoDb, 'target');
      db.update(drafts)
        .set({ undoHistory: JSON.stringify(saved) })
        .where(eq(drafts.id, 'target'))
        .run();
    }
    const across = await record(undefined, 4000, 1000, undefined, 'target');
    const receipt = await undoVoiceoverTake('target', true, across.id);
    expect(hold()).toBe(4000);
    const history = parsePersistedHistory(picture().draft.undoHistory, 'target');
    expect(history?.checkpoint).toBe(historyCheckpoint(expoDb, 'target'));
    expect(history?.past[0]).toMatchObject({ kind: 'added', ids: [id] });
    expect((await receipt!.redo())?.id).toBe(across.id);
    expect(hold()).toBe(4000);
    expect(parts('target')[0].parts).toEqual([
      { startMs: 4000, trimStartMs: 0, trimEndMs: 1000, playbackRate: 1 },
    ]);
    const extend = await record(id, 6000, 2500, undefined, 'target');
    expect(hold()).toBe(5500);
    await undoVoiceoverTake('target', true, extend.id);
    expect(hold()).toBe(4000);
    await setEditState(id, JSON.stringify({ startMs: 0, endMs: 2000, rotation: 0, speed: 1 }));
    expect(hold()).toBeNull();
    await resetEdit(id);
    expect(hold()).toBe(4000);
    await undoVoiceoverTake('test', true, owner.id);
    expect(holds()).toEqual([0]);
  },
);

it('retains a copied freeze at the original trimmed out-point while Reset can still use the whole video', async () => {
  const trim = JSON.stringify({ startMs: 500, endMs: 2500, rotation: 0, speed: 1 });
  await setEditState('a', trim);
  await record('a', 0, 5000);
  db.insert(drafts).values({ id: 'target' }).run();
  const {
    segmentIds: [id],
  } = await copyClipsInto('target', 'test', ['a'], { at: 'end' });
  const picture = () => readProjectCutSource('target').segments[0];
  expect(picture().holdEndMs).toBe(3000);
  await resetEdit(id);
  expect(clipRender(picture())).toMatchObject({ inMs: 0, outMs: 3000 });
  expect(picture().holdEndMs).toBeNull();
  await setEditState(id, trim);
  expect(picture().holdEndMs).toBe(3000);
});

it('carries the picture portion of a mixed hold through a split and a shorter project cut', async () => {
  await record('a', 0, 7000);
  db.insert(drafts).values({ id: 'target' }).run();
  const {
    segmentIds: [id],
  } = await copyClipsInto('target', 'test', ['a'], { at: 'end' });
  const picture = () => readProjectCutSource('target');
  const holds = () => picture().segments.map((s) => s.holdEndMs ?? 0);
  const owner = await record(id, 0, 8000, undefined, 'target');
  await splitSegment('target', {
    before: id,
    split: {
      rightId: 'right',
      sourceKey: renderKey(picture().segments[0]),
      sourceMs: 1000,
      offsetMs: 1000,
    },
  });
  expect(holds()).toEqual([0, 5000]);
  await applyProjectCut({
    sourceDraftId: 'target',
    expectedSourceSignature: picture().signature,
    mode: 'cue',
    windows: [{ startMs: 0, endMs: 6000 }],
  });
  expect(holds()).toEqual([0, 3000]);
  await undoVoiceoverTake('target', true, owner.id);
  expect(holds()).toEqual([0, 3000]);
  const step = parsePersistedHistory(picture().draft.undoHistory, 'target')!.past.at(-1)!;
  if (step.kind !== 'added') throw new Error('Missing cut history');
  const anchors = step.legacyAnchors;
  const removed = await takeOutSegments(step.ids, step.splits, (tx) => {
    if (anchors) setCutAnchors(tx, 'target', anchors, 'undo');
  });
  expect(holds()).toEqual([0, 4000]);
  await restoreSegments(removed!, (tx) => {
    if (anchors) setCutAnchors(tx, 'target', anchors, 'redo');
  });
  expect(holds()).toEqual([0, 3000]);
});

it('releases a whole original freeze when its remaining Across take is removed', async () => {
  const owner = await record('a', 0, 7000);
  // An Across correction can hide the whole original mic while leaving its cut in place.
  const correction = await record(undefined, 0, 4000, owner.id);
  expect(holds()).toEqual([4000]);
  await undoVoiceoverTake('test', true, correction.id);
  const across = await record(undefined, 4000, 1000);
  await undoVoiceoverTake('test', true, owner.id);
  expect(holds()).toEqual([2000]);
  const receipt = await undoVoiceoverTake('test', true, across.id);
  expect(holds()).toEqual([0]);
  expect((await receipt!.redo())?.id).toBe(across.id);
  expect(holds()).toEqual([2000]);
});

it('releases a copied narration-owned frame after its last Across recording is removed', async () => {
  await record('a', 2500, 4500);
  const { draftId } = await createProjectCut({ ...cut(), name: 'narrated copy' });
  const copied = readProjectCutSource(draftId);
  const correction = await record(undefined, 3500, 300, undefined, draftId);
  await undoVoiceoverTake(draftId, true, copied.takes[0].id);
  expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBe(800);
  await undoVoiceoverTake(draftId, true, correction.id);
  expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBeNull();
});

it.each([true, false])(
  'keeps an older copied picture hold after removing an Across take (trim first %s)',
  async (trim) => {
    await record('a', 2500, 4500);
    const { draftId } = await createProjectCut({ ...cut(), name: 'older copy' });
    const copied = readProjectCutSource(draftId);
    const take = copied.takes[0];
    const anchor = JSON.parse(take.pictureAnchor!);
    delete anchor.videoEnd;
    db.update(voiceoverTakes)
      .set({ pictureAnchor: JSON.stringify(anchor) })
      .where(eq(voiceoverTakes.id, take.id))
      .run();
    const video = copied.segments[0];
    if (trim) {
      await setEditState(
        video.id,
        JSON.stringify({ ...JSON.parse(video.editState!), endMs: 2500 }),
      );
      expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBeNull();
      await setEditState(video.id, video.editState!);
      expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBe(1000);
    }
    expect(readProjectCutSource(draftId).takes[0].pictureAnchor).toBe(JSON.stringify(anchor));
    await undoVoiceoverTake(draftId, true, take.id);
    expect(readProjectCutSource(draftId).segments[0].holdEndMs).toBe(1000);
  },
);

it('redoes narration on the second held frame after shortening only the first frame of an Across take', async () => {
  const first = source().segments[0];
  db.insert(segments)
    .values({ ...first, id: 'b', order: 1 })
    .run();
  await record('a', 0, 5000); // Hold A spans [3000,5000].
  await record('b', 5000, 5000); // Hold B spans [8000,10000].
  const across = await record(undefined, 2000, 8000);
  const second = await record('b', 9000, 1000);
  const receipt = await undoVoiceoverTake('test', true, second.id);
  await applyProjectCut({
    ...cut(),
    windows: [
      { startMs: 0, endMs: 4000 },
      { startMs: 5000, endMs: 10000 },
    ],
  });
  expect(holds()).toEqual([1000, 2000]);
  const surviving = parts('test').find((t) => t.id === across.id)!;
  expect(surviving.parts.at(-1)?.trimEndMs).toBe(8000);
  expect((await receipt!.redo())?.id).toBe(second.id);
  expect(parts('test').find((t) => t.id === second.id)?.parts).toEqual([
    { startMs: 8000, trimStartMs: 0, trimEndMs: 1000, playbackRate: 1 },
  ]);
  expect(holds()).toEqual([1000, 2000]);
});

it('invalidates a dormant recording whose held frame has since been cut', async () => {
  await record('a', 2500, 4500);
  const second = await record('a', 2000, 5000);
  const receipt = await undoVoiceoverTake('test', true, second.id);
  expect(holds()).toEqual([4000]);
  await applyProjectCut(cut());
  expect(await receipt!.redo()).toBeNull();
  expect(holds()).toEqual([1000]);
});

it.each([true, false])(
  'restores a cut-away split sibling with its surviving hold (narration-owned %s)',
  async (narrated) => {
    const owner = narrated ? await record('a', 0, 7000) : undefined;
    if (!owner) db.update(segments).set({ holdEndMs: 4000 }).where(eq(segments.id, 'a')).run();
    await split();
    await applyProjectCut({ ...cut(), windows: [{ startMs: 0, endMs: 1000 }] });
    expect(holds()).toEqual([0]);
    const undoTake = owner && (await undoVoiceoverTake('test', true, owner.id));
    const cutStep = parsePersistedHistory(source().draft.undoHistory, 'test')!.past.at(-1)!;
    if (cutStep.kind !== 'added') throw new Error('Missing cut history');
    const anchors = cutStep.legacyAnchors;
    await takeOutSegments(cutStep.ids, cutStep.splits, (tx) => {
      if (anchors) setCutAnchors(tx, 'test', anchors, 'undo');
    });
    expect(holds()).toEqual([0, owner ? 0 : 4000]);
    await undoTake?.redo();
    expect(holds()).toEqual([0, 4000]);
  },
);

it('stores just the frozen-window delta when a pre-fix recording spans a 16,000-beat draft', async () => {
  const owner = await record('a', 2500, 4500);
  await applyProjectCut(cut());
  const original = JSON.parse(owner.pictureAnchor!);
  // Existing v1 anchors may contain the measured picture for an entire long project.
  const prior = JSON.stringify({
    ...original,
    beats: [
      ...original.beats,
      ...Array.from({ length: 16000 }, (_, i) => ({
        lineage: 'previous-recorded-beat-' + i,
        inMs: 0,
        outMs: 3000,
        speed: 1,
        startMs: 10000 + i * 3000,
      })),
    ],
  });
  const kept = source();
  const history = JSON.parse(kept.draft.undoHistory!);
  history.past.at(-1).splits[0].before.rows[0].holdEndMs = 4000;
  delete history.past.at(-1).legacyAnchors;
  const saved = JSON.stringify(history);
  db.update(drafts).set({ undoHistory: saved }).where(eq(drafts.id, 'test')).run();
  db.update(voiceoverTakes)
    .set({ pictureAnchor: prior })
    .where(eq(voiceoverTakes.id, owner.id))
    .run();
  await record(kept.segments[0].id, 0, 1000);
  expect(holds()).toEqual([1000]);
  const fixed = source();
  expect(fixed.draft.undoHistory!.length - saved.length).toBeLessThan(600);
  const step = parsePersistedHistory(fixed.draft.undoHistory, 'test')!.past.at(-1)!;
  if (step.kind !== 'added' || !step.legacyAnchors) throw new Error('Missing cut history');
  const anchors = step.legacyAnchors;
  await takeOutSegments(step.ids, step.splits, (tx) => setCutAnchors(tx, 'test', anchors, 'undo'));
  expect(holds()).toEqual([4000]);
  expect(source().takes[0].pictureAnchor).toBe(prior);
});
