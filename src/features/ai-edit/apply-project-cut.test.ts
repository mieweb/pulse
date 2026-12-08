import { beforeEach, describe, expect, it, jest } from '@jest/globals';
import { rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

import { edit, fileA, fileB, mic } from '@/test-support/project-cut-fixture';
import { env, File } from '@/test-support/expo-fs-node';
import { setClipWriteBarrier } from '@/core/draft-write-barrier';
import { savePictureLayout } from '@/core/media/voiceover-layout';
import { captureVoiceoverAnchor, placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { db } from '@/db/client';
import { drafts, segments, clipTranscripts, voiceoverTakes } from '@/db/schema';
import { HISTORY_MAX_JSON_BYTES } from '@/db/persisted-history';
import { applyProjectCut, createProjectCut, readProjectCutSource } from '@/db/project-cut';
import { undoVoiceoverTake } from '@/db/voiceovers';
import { editorUndoSession } from '@/features/editor/persistent-editor-history';
import { composeCaptions, wordTimelineMs } from '@/features/transcription/compose';
import { clipRender } from '@/utils/segment-window';

jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: jest.fn() }));

it('keeps a crossing word and its seek point on one take in a reopened edited copy', async () => {
  const saveCopy = (endMs: number) =>
    createProjectCut({
      sourceDraftId: 'test',
      expectedSourceSignature: readProjectCutSource('test').signature,
      name: 'Copy',
      mode: 'narration',
      windows: [{ startMs: 0, endMs }],
    });
  const crossing = [{ text: 'crossing', t0: 80, t1: 120 }];
  for (const [id, file] of [
    ['a', fileA],
    ['b', fileB],
  ]) {
    db.update(segments)
      .set({ originalFilename: file, durationMs: 1000, editedFilename: null, editState: null })
      .where(eq(segments.id, id))
      .run();
  }
  const source = readProjectCutSource('test');
  const take = {
    ...source.takes[0],
    startMs: 0,
    recordStartMs: 0,
    durationMs: 2000,
    trimStartMs: 0,
    trimEndMs: 2000,
    playbackRate: 1,
    name: 'Guide',
  };
  db.update(voiceoverTakes)
    .set({
      ...take,
      pictureAnchor: captureVoiceoverAnchor(take, source.segments),
      transcriptWords: JSON.stringify(crossing),
      captionEdit: JSON.stringify({ file: mic, words: crossing }),
    })
    .where(eq(voiceoverTakes.id, take.id))
    .run();
  for (const [i, s] of source.segments.entries()) {
    db.update(segments)
      .set({
        editState: JSON.stringify({ ...edit, startMs: 0, endMs: 1000, speed: i === 0 ? 2 : 0.5 }),
      })
      .where(eq(segments.id, s.id))
      .run();
  }
  const copy = readProjectCutSource((await saveCopy(2500)).draftId);
  const [line] = composeCaptions(copy.segments, new Map(), undefined, {
    takes: copy.takes,
    sourceMuted: true,
    voiceoverMuted: false,
    modelId: 'existing',
  }).lines;
  expect(line).toMatchObject({ text: 'crossing', t0: 40, t1: 90 });
  expect(wordTimelineMs(line.span!, crossing[0].t0)).toBe(400);
  expect(copy.takes).toHaveLength(1);
  expect(copy.takes[0]).toMatchObject({
    name: 'Guide',
    playbackRate: 1,
    transcriptWords: JSON.stringify(crossing),
  });
  // Trim 100 ms of microphone source out of the first beat. This seam is now an audible cut.
  db.update(segments)
    .set({ editState: JSON.stringify({ ...edit, startMs: 0, endMs: 900, speed: 2 }) })
    .where(eq(segments.id, 'a'))
    .run();
  const cut = readProjectCutSource((await saveCopy(2450)).draftId);
  expect(cut.takes.map((row) => [row.trimStartMs, row.trimEndMs])).toEqual([
    [0, 900],
    [1000, 2000],
  ]);
});

describe('Apply to this project', () => {
  const source = () => readProjectCutSource('test');
  const windows = [
    { startMs: 700, endMs: 1500 },
    { startMs: 2200, endMs: 2400 },
  ];
  const apply = (mode: 'narration' | 'cue', keep = windows, signal?: AbortSignal) =>
    applyProjectCut({
      sourceDraftId: 'test',
      expectedSourceSignature: source().signature,
      windows: keep,
      mode,
      signal,
    });
  const present = () => ({
    clips: source().segments.map((s) => ({ id: s.id, editKey: s.editState })),
    captions: new Map(source().segments.map((s) => [s.id, s.captionEdit])),
    captionY: source().draft.captionY,
  });
  const noSnapshot = () => {
    throw new Error('Expected one structural history step');
  };
  const open = () => {
    const session = editorUndoSession('test');
    const failed = jest.fn();
    const stop = session.open(failed);
    return {
      store: session.store,
      close: async () => {
        stop();
        await waitForUndoHistory();
        expect(failed).not.toHaveBeenCalled();
      },
    };
  };
  beforeEach(() => {
    // Undo restores a baked clip's underlying original as well as its active rendered file.
    writeFileSync(join(env.docDir, 'drafts/test/segments/legacy.mov'), 'original');
  });

  it('commits alongside existing history and restores every beat, transcript, mix and legacy take after reopening twice', async () => {
    const editor = open();
    editor.store.record(present(), 'captionY');
    db.update(drafts).set({ captionY: 0.6 }).where(eq(drafts.id, 'test')).run();
    await waitForUndoHistory();
    const original = source();
    const copied = jest.spyOn(File.prototype, 'copy');
    expect(await apply('narration')).toEqual({ draftId: 'test', clipCount: 3, durationMs: 1000 });
    const cut = source();
    expect(copied).not.toHaveBeenCalled();
    expect(db.select().from(drafts).all()).toHaveLength(1);
    expect(cut.draft).toMatchObject({
      name: 'Original',
      sourceAudioMuted: false,
      voiceoverMuted: false,
    });
    expect(cut.segments.map((s) => clipRender(s).muted)).toEqual([true, true, true]);
    expect(cut.segments.map((s) => s.voiceoverLineage)).toEqual(['a', 'b', 'b']);
    expect(cut.takes[0]).toEqual({ ...original.takes[0], pictureAnchor: expect.any(String) });
    expect(placeVoiceoverTakes(cut.takes, cut.segments)[0].parts).toEqual([
      { startMs: 0, trimStartMs: 500, trimEndMs: 1500, playbackRate: 1.25 },
      { startMs: 800, trimStartMs: 2375, trimEndMs: 2625, playbackRate: 1.25 },
    ]);
    expect(editor.store.getState().past).toHaveLength(2);
    await editor.close();
    const reopened = open();
    expect(reopened.store).not.toBe(editor.store);
    reopened.store.undo(present(), noSnapshot);
    await waitForUndoHistory();
    expect(source().signature).toBe(original.signature);
    expect(reopened.store.getState().past).toHaveLength(1);
    await reopened.close();
    const again = open();
    expect(again.store).not.toBe(reopened.store);
    again.store.redo(present(), noSnapshot);
    await waitForUndoHistory();
    expect(source().signature).toBe(cut.signature);
    await again.close();
  });

  it('creates an undoable narration-only mix when all picture is kept; future beats retain the project mix', async () => {
    const original = source();
    await apply('narration', [{ startMs: 0, endMs: 5000 }]);
    const cut = source();
    expect(cut.segments[0]).toEqual(original.segments[0]);
    expect(cut.segments.map((s) => clipRender(s).muted)).toEqual([true, true]);
    expect(cut.draft.sourceAudioMuted).toBe(false);
    const e = open();
    e.store.undo(present(), noSnapshot);
    await waitForUndoHistory();
    expect(source().signature).toBe(original.signature);
    await e.close();
  });

  it('preserves the original mix and omits an unplayable native beat-boundary gap with exact cue margins', async () => {
    const layout = savePictureLayout(source().segments, { starts: [0, 1200], totalMs: 5200 });
    db.update(drafts)
      .set({ voiceoverMuted: true, voiceoverLayout: layout })
      .where(eq(drafts.id, 'test'))
      .run();
    expect(await apply('cue', [{ startMs: 990, endMs: 1215 }])).toMatchObject({
      clipCount: 2,
      durationMs: 25,
    });
    const cut = source();
    expect(
      cut.segments.map((s) => [clipRender(s).inMs, clipRender(s).outMs, clipRender(s).muted]),
    ).toEqual([
      [2980, 3000, true],
      [0, 15, false],
    ]);
    expect(cut.draft).toMatchObject({ sourceAudioMuted: false, voiceoverMuted: true });
  });

  it('rejects a stale preview and cancellation at the write barrier before changing picture, anchors or history', async () => {
    const controller = new AbortController();
    const cancel = setClipWriteBarrier(async () => controller.abort());
    const original = source();
    try {
      await expect(apply('narration', windows, controller.signal)).rejects.toThrow('cancelled');
    } finally {
      cancel();
    }
    expect(source()).toEqual(original);
    const change = setClipWriteBarrier(async () => {
      db.update(voiceoverTakes).set({ trimEndMs: 2600 }).where(eq(voiceoverTakes.id, 'vo')).run();
    });
    try {
      await expect(apply('cue')).rejects.toThrow('changed');
    } finally {
      change();
    }
    expect(source()).toMatchObject({
      draft: original.draft,
      segments: original.segments,
      transcripts: original.transcripts,
      takes: [{ ...original.takes[0], trimEndMs: 2600 }],
    });
  });

  it('checks the underlying original held for Undo and leaves a hidden missing microphone recording alone', async () => {
    const legacy = join(env.docDir, 'drafts/test/segments/legacy.mov');
    rmSync(legacy);
    const original = source();
    await expect(apply('cue')).rejects.toThrow('Create edited copy');
    expect(source()).toEqual(original);
    writeFileSync(legacy, 'original');
    db.update(drafts).set({ voiceoverMuted: true }).where(eq(drafts.id, 'test')).run();
    rmSync(join(env.docDir, mic));
    await expect(apply('cue')).resolves.toMatchObject({ draftId: 'test', clipCount: 3 });
  });

  it('retains the microphone correction chain, including a fully hidden take, across Apply and Undo', async () => {
    const predecessor = source().takes[0];
    db.update(voiceoverTakes).set({ trimEndMs: predecessor.trimStartMs }).run();
    db.insert(voiceoverTakes)
      .values({
        ...predecessor,
        id: 'correction',
        sequence: 5,
        replacedSequence: predecessor.sequence,
        replacedTrimEndMs: predecessor.trimEndMs,
        pictureAnchor: null,
      })
      .run();
    const original = source();
    await apply('narration');
    const cut = source();
    expect(cut.takes).toEqual(
      original.takes.map((t) => ({ ...t, pictureAnchor: expect.any(String) })),
    );
    expect(placeVoiceoverTakes(cut.takes, cut.segments).map((t) => t.id)).toEqual(['correction']);
    const e = open();
    e.store.undo(present(), noSnapshot);
    await waitForUndoHistory();
    expect(source().signature).toBe(original.signature);
    await e.close();
    await undoVoiceoverTake('test');
    expect(source().takes).toEqual([predecessor]);
  });

  it('leaves the original picture, anchors and history intact when the undo receipt exceeds retention', async () => {
    db.update(clipTranscripts)
      .set({ words: 'x'.repeat(HISTORY_MAX_JSON_BYTES) })
      .run();
    const original = source();
    await expect(apply('narration')).rejects.toThrow('Create edited copy');
    expect(source()).toEqual(original);
  });
});
