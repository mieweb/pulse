import { expect, it, jest } from '@jest/globals';
import { existsSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { eq } from 'drizzle-orm';

import { fileA, fileB, mic, words, edit } from '@/test-support/project-cut-fixture';
import { env, File } from '@/test-support/expo-fs-node';
import { captureVoiceoverAnchor, placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { calloutsFromSegment } from '@/core/media/callout';
import { clipRender } from '@/utils/segment-window';
import { db, expoDb } from './client';
import { duplicateDraft } from './drafts';
import { buildProject, checkProject, commitCopy, planCopy } from './project';
import { drafts, segments, settings, clipTranscripts, voiceoverTakes } from './schema';
import { applyProjectCut, createProjectCut, readProjectCutSource } from './project-cut';
import { renameVoiceoverTake, setVoiceoverTakeMuted, undoVoiceoverTake } from './voiceovers';

const save = (
  mode: 'cue' | 'narration',
  windows = [
    { startMs: 700, endMs: 1500 },
    { startMs: 2200, endMs: 2400 },
  ],
  signal?: AbortSignal,
) =>
  createProjectCut({
    sourceDraftId: 'test',
    expectedSourceSignature: readProjectCutSource('test').signature,
    name: 'Editable result',
    windows,
    mode,
    signal,
  });

it('keeps just the narrated ranges as editable picture and source-clock mic takes across beats, cuts, and a legacy baked file', async () => {
  const before = readProjectCutSource('test');
  const result = await save('narration');
  const copy = readProjectCutSource(result.draftId);
  expect(result).toMatchObject({ clipCount: 3, durationMs: 1000 });
  expect(copy.draft).toMatchObject({
    sourceAudioMuted: false,
    voiceoverMuted: false,
    captionY: 0.43,
  });
  expect(readProjectCutSource('test')).toEqual(before);
  const [first, second, third] = copy.segments;
  expect(clipRender(first)).toMatchObject({
    inMs: 2400,
    outMs: 3000,
    flipped: true,
    speed: 2,
    rotation: 1,
    muted: true,
    crop: edit.crop,
  });
  expect(clipRender(second)).toMatchObject({ inMs: 0, outMs: 500, speed: 1, muted: true });
  expect(clipRender(third)).toMatchObject({ inMs: 1200, outMs: 1400, muted: true });
  expect(second.durationMs).toBe(4000);
  expect(third.originalFilename).toBe(second.originalFilename);
  expect(JSON.parse(first.editState!)).toMatchObject({
    baseWindow: { startMs: 2400, endMs: 3000 },
  });
  expect(JSON.parse(first.captionEdit!)).toEqual({ file: first.originalFilename, words });
  expect(copy.transcripts[0]).toMatchObject({
    file: first.originalFilename,
    segmentId: first.id,
    words: JSON.stringify(words),
  });
  expect(copy.takes.map((t) => t.filename)).toEqual([
    copy.takes[0].filename,
    copy.takes[0].filename,
  ]);
  expect(placeVoiceoverTakes(copy.takes, copy.segments).map((t) => t.parts)).toEqual([
    [{ startMs: 0, trimStartMs: 500, trimEndMs: 1500, playbackRate: 1.25 }],
    [{ startMs: 800, trimStartMs: 2375, trimEndMs: 2625, playbackRate: 1.25 }],
  ]);
  expect(JSON.parse(copy.takes[1].captionEdit!)).toEqual({ file: copy.takes[0].filename, words });
  for (const [file, original] of [
    [first.originalFilename, fileA],
    [second.originalFilename, fileB],
    [copy.takes[0].filename, mic],
  ]) {
    expect(file).toContain(`drafts/${result.draftId}/`);
    expect(readFileSync(join(env.docDir, file), 'utf8')).toBe(original);
  }
});
it('keeps the tutor format and designates only the first retained piece of the opening hook', async () => {
  db.update(drafts).set({ tutorFormat: 'pull-request' }).where(eq(drafts.id, 'test')).run();
  db.update(segments).set({ isHook: true }).where(eq(segments.id, 'a')).run();
  const original = readProjectCutSource('test');
  const { draftId } = await save('cue', [
    { startMs: 100, endMs: 400 },
    { startMs: 700, endMs: 1300 },
  ]);
  const copy = readProjectCutSource(draftId);
  expect(copy.draft.tutorFormat).toBe('pull-request');
  expect(copy.segments.map((s) => s.isHook)).toEqual([true, null, null]);
  expect(readProjectCutSource('test')).toEqual(original);
});

it('keeps each source clock through a speed edit, a project copy and a second speed change', async () => {
  const original = readProjectCutSource('test');
  const take = original.takes[0];
  db.update(voiceoverTakes)
    .set({ pictureAnchor: captureVoiceoverAnchor(take, original.segments) })
    .where(eq(voiceoverTakes.id, take.id))
    .run();
  db.update(segments)
    .set({ editState: JSON.stringify({ ...edit, speed: 1 }), editedDurationMs: 2000 })
    .where(eq(segments.id, 'a'))
    .run();
  const copy = readProjectCutSource(
    (await save('narration', [{ startMs: 0, endMs: 3500 }])).draftId,
  );
  expect(copy.takes.map((t) => t.playbackRate)).toEqual([1.25]);
  const placed = (clips: typeof copy.segments) =>
    placeVoiceoverTakes(copy.takes, clips).flatMap((t) => t.parts);
  expect(placed(copy.segments)).toEqual([
    { startMs: 1000, trimStartMs: 250, trimEndMs: 875, playbackRate: 0.625 },
    { startMs: 2000, trimStartMs: 875, trimEndMs: 2750, playbackRate: 1.25 },
  ]);
  const [first, second] = copy.segments;
  expect(
    placed([
      { ...first, editState: JSON.stringify({ ...JSON.parse(first.editState!), speed: 4 }) },
      second,
    ]),
  ).toEqual([
    { startMs: 250, trimStartMs: 250, trimEndMs: 875, playbackRate: 2.5 },
    { startMs: 500, trimStartMs: 875, trimEndMs: 2750, playbackRate: 1.25 },
  ]);
});

it('keeps only the reviewed portion of the held frame and rejects ranges with no source frame', async () => {
  db.update(segments).set({ holdEndMs: 500 }).where(eq(segments.id, 'a')).run();
  const { draftId, durationMs } = await save('cue', [
    { startMs: 300, endMs: 500 },
    { startMs: 800, endMs: 1200 },
  ]);
  expect(durationMs).toBe(600);
  expect(readProjectCutSource(draftId).segments.map((segment) => segment.holdEndMs)).toEqual([
    null,
    200,
  ]);
  const source = readProjectCutSource('test');
  const windows = [{ startMs: 1100, endMs: 1300 }];
  await expect(save('cue', windows)).rejects.toThrow('held frame');
  await expect(
    applyProjectCut({
      sourceDraftId: 'test',
      expectedSourceSignature: source.signature,
      mode: 'cue',
      windows,
    }),
  ).rejects.toThrow('held frame');
  expect(readProjectCutSource('test')).toEqual(source);
});

it('keeps the visible part of a held-frame callout on the copied side of a cut', async () => {
  const arrow = {
    id: 'arrow',
    type: 'arrow',
    x: 0.5,
    y: 0.3,
    holdAtMs: 3000,
    startMs: 2850,
    endMs: 3400,
  };
  db.update(segments)
    .set({ holdEndMs: 500, callouts: JSON.stringify([arrow]) })
    .where(eq(segments.id, 'a'))
    .run();
  const copy = readProjectCutSource(
    (
      await save('cue', [
        { startMs: 300, endMs: 500 },
        { startMs: 800, endMs: 1200 },
      ])
    ).draftId,
  );
  const [before, held] = copy.segments;
  expect(calloutsFromSegment(before)).toEqual([]);
  expect(calloutsFromSegment(held)).toMatchObject([
    {
      sourceLineage: held.id,
      startMs: 2850,
      endMs: 3200,
      holdAtMs: 3000,
    },
  ]);
});

it('keeps a private copy of the camera photo when cutting an edited project', async () => {
  const photo = 'drafts/test/segments/camera.still.jpg';
  writeFileSync(join(env.docDir, photo), 'camera original');
  db.update(segments).set({ stillImage: photo }).where(eq(segments.id, 'b')).run();
  const { draftId } = await save('cue');
  const copies = readProjectCutSource(draftId).segments.filter((row) => row.stillImage);
  expect(copies).toHaveLength(2);
  expect(copies[1].stillImage).toBe(copies[0].stillImage);
  expect(copies[0].stillImage).toContain(`drafts/${draftId}/segments/`);
  expect(readFileSync(join(env.docDir, copies[0].stillImage!), 'utf8')).toBe('camera original');
});
it('carries independent source-timed callouts and the draft caption choices into a review copy', async () => {
  const callout = {
    id: 'point',
    sourceLineage: 'b',
    type: 'rectangle',
    x: 0.5,
    y: 0.6,
    startMs: 100,
    endMs: 1300,
  };
  db.update(segments)
    .set({ callouts: JSON.stringify([callout]) })
    .where(eq(segments.id, 'b'))
    .run();
  db.update(drafts)
    .set({ burnCaptions: true, captionsOff: true })
    .where(eq(drafts.id, 'test'))
    .run();
  const copy = readProjectCutSource((await save('cue')).draftId);
  expect(copy.draft).toMatchObject({ burnCaptions: true, captionsOff: true });
  expect(
    db
      .select()
      .from(settings)
      .where(eq(settings.key, `captions.off:${copy.draft.id}`))
      .get()?.value,
  ).toBe('true');
  const overlays = copy.segments.flatMap(calloutsFromSegment);
  expect(overlays.every((c) => c.sourceLineage === c.clipId)).toBe(true);
  expect(overlays.map((c) => [c.startMs, c.endMs])).toEqual([
    [100, 500],
    [1200, 1300],
  ]);
  expect(new Set([callout.id, ...overlays.map((c) => c.id)]).size).toBe(3);
  expect(readProjectCutSource('test').segments.flatMap(calloutsFromSegment)).toEqual([
    { ...callout, clipId: 'b' },
  ]);
});

it.each(['take', 'legacy track'])(
  'preserves a %s mute on each copied narration piece',
  async (kind) => {
    if (kind === 'take') db.update(voiceoverTakes).set({ muted: true }).run();
    else db.update(drafts).set({ voiceoverMuted: true }).where(eq(drafts.id, 'test')).run();
    const copy = readProjectCutSource((await save('cue')).draftId);
    expect(copy.draft).toMatchObject({ sourceAudioMuted: false, voiceoverMuted: false });
    expect(copy.segments.map((s) => clipRender(s).muted)).toEqual([true, false, false]);
    expect(copy.takes.map((t) => t.muted)).toEqual([true, true]);
    await expect(save('narration')).rejects.toThrow('no audible placed narration');
    await expect(
      applyProjectCut({
        sourceDraftId: 'test',
        expectedSourceSignature: readProjectCutSource('test').signature,
        mode: 'narration',
        windows: [{ startMs: 700, endMs: 1500 }],
      }),
    ).rejects.toThrow('no audible placed narration');
  },
);
it('shares a mute across disjoint pieces of one recording, even when another take uses the same file', async () => {
  const original = readProjectCutSource('test').takes[0];
  db.insert(voiceoverTakes)
    .values({ ...original, id: 'independent', sequence: 5, trimEndMs: 1000 })
    .run();
  const { draftId } = await save('cue');
  const pieces = readProjectCutSource(draftId).takes;
  expect(pieces).toHaveLength(3);
  expect(new Set(pieces.map((t) => t.filename)).size).toBe(1);
  const mix = () => readProjectCutSource(draftId).takes.map((t) => t.muted);
  await setVoiceoverTakeMuted(draftId, pieces[1].id, true);
  expect(mix()).toEqual([true, true, false]);
  expect(readProjectCutSource('test').takes.map((t) => t.muted)).toEqual([false, false]);
  await setVoiceoverTakeMuted(draftId, pieces[0].id, false);
  expect(mix()).toEqual([false, false, false]);
});

it('uses the current mute when restoring a piece from Redo and keeps names independent', async () => {
  const { draftId } = await save('narration');
  const [first, second] = readProjectCutSource(draftId).takes;
  await renameVoiceoverTake(draftId, first.id, 'Opening');
  const receipt = await undoVoiceoverTake(draftId, true, second.id);
  await setVoiceoverTakeMuted(draftId, first.id, true);
  expect(await receipt?.redo()).toMatchObject({ id: second.id, muted: true });
  expect(readProjectCutSource(draftId).takes).toMatchObject([
    { name: 'Opening', muted: true },
    { name: null, muted: true },
  ]);
});

it.each(['another cut', 'duplication', 'project transfer'])(
  'preserves linked pieces within the destination draft after %s',
  async (operation) => {
    const { draftId, durationMs } = await save('narration');
    const source = readProjectCutSource(draftId);
    let copyId: string;
    if (operation === 'another cut') {
      const copy = await createProjectCut({
        sourceDraftId: draftId,
        expectedSourceSignature: source.signature,
        name: 'Second edit',
        windows: [{ startMs: 0, endMs: durationMs }],
        mode: 'cue',
      });
      copyId = copy.draftId;
    } else if (operation === 'duplication') {
      copyId = await duplicateDraft(draftId);
    } else {
      const doc = buildProject(expoDb, {
        draftIds: [draftId],
        now: 1,
        byteLength: (file) => new File(join(env.docDir, file)).size,
      });
      let id = 0;
      const plan = planCopy(checkProject(doc), () => `copy-${++id}`);
      commitCopy(expoDb, plan);
      copyId = plan.draftIds[0];
    }
    const [first, second] = readProjectCutSource(copyId).takes;
    if (operation === 'duplication') expect(first.filename).not.toBe(second.filename);
    await setVoiceoverTakeMuted(copyId, second.id, true);
    expect(readProjectCutSource(copyId).takes.map((t) => t.muted)).toEqual([true, true]);
    expect(readProjectCutSource(draftId)).toEqual(source);
  },
);

it('keeps the private audio recording until its last slice is removed', async () => {
  const { draftId } = await save('narration');
  const { takes } = readProjectCutSource(draftId);
  const path = join(env.docDir, takes[0].filename);
  expect((await undoVoiceoverTake(draftId))?.removed.id).toBe(takes[1].id);
  expect(readFileSync(path, 'utf8')).toBe(mic);
  expect((await undoVoiceoverTake(draftId))?.removed.id).toBe(takes[0].id);
  expect(existsSync(path)).toBe(false);
  expect(readFileSync(join(env.docDir, mic), 'utf8')).toBe(mic);
});
it('drops beat intersections that round to zero and keeps narration aligned with playable picture', async () => {
  const { draftId, durationMs } = await save('narration', [{ startMs: 999.75, endMs: 1150 }]);
  const copy = readProjectCutSource(draftId);
  expect(durationMs).toBe(150);
  expect(copy.segments.map((s) => s.editedDurationMs)).toEqual([150]);
  expect(placeVoiceoverTakes(copy.takes, copy.segments)[0].parts).toEqual([
    { startMs: 0, trimStartMs: 875, trimEndMs: 1062.5, playbackRate: 1.25 },
  ]);
  await expect(save('cue', [{ startMs: 251, endMs: 251.4 }])).rejects.toThrow(
    'no playable picture',
  );
  expect(db.select().from(drafts).all()).toHaveLength(2);
});
it('rejects a changed source during copying, leaving only the original project', async () => {
  const original = File.prototype.copy;
  jest.spyOn(File.prototype, 'copy').mockImplementationOnce(async function (
    this: File,
    dest: File,
  ) {
    await original.call(this, dest);
    db.update(voiceoverTakes).set({ trimEndMs: 900 }).where(eq(voiceoverTakes.id, 'vo')).run();
  });
  await expect(save('narration')).rejects.toThrow('changed');
  expect(readdirSync(join(env.docDir, 'drafts'))).toEqual(['test']);
  expect(db.select().from(drafts).all()).toHaveLength(1);
});
it('cleans staged picture after an absent mic recording, and allows a retry', async () => {
  rmSync(join(env.docDir, mic));
  await expect(save('narration')).rejects.toThrow('missing');
  expect(readdirSync(join(env.docDir, 'drafts'))).toEqual(['test']);
  writeFileSync(join(env.docDir, mic), 'restored');
  expect(await save('narration')).toMatchObject({ clipCount: 3 });
});
it('checks stale previews and cancellation before writing any rows or media', async () => {
  const s = readProjectCutSource('test');
  db.update(clipTranscripts).set({ words: '[]' }).where(eq(clipTranscripts.segmentId, 'a')).run();
  await expect(
    createProjectCut({
      sourceDraftId: 'test',
      expectedSourceSignature: s.signature,
      name: 'stale',
      windows: [{ startMs: 0, endMs: 500 }],
      mode: 'cue',
    }),
  ).rejects.toThrow('changed');
  const control = new AbortController();
  control.abort();
  await expect(save('cue', undefined, control.signal)).rejects.toThrow('cancelled');
  expect(readdirSync(join(env.docDir, 'drafts'))).toEqual(['test']);
});
