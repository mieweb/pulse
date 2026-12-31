import { afterAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

// Narration persistence uses the real SQLite migrations and files in an isolated sandbox.
jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join } = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const { mkdtempSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { tmpdir } = jest.requireActual<typeof import('node:os')>('node:os');
  const conn = new SQLiteDatabase(
    join(mkdtempSync(join(tmpdir(), 'pulse-voiceover-db-')), 'pulse.db'),
  );
  conn.execSync('PRAGMA foreign_keys = ON');
  const dir = join(__dirname, '../../drizzle');
  for (const file of readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    for (const statement of readFileSync(join(dir, file), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      if (statement.trim()) conn.execSync(statement);
    }
  }
  return { expoDb: conn, db: drizzle(conn as never) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({
  generateThumbnailFile: async () => false,
  ...jest.requireActual<typeof import('@/utils/extend-still-video')>('@/utils/extend-still-video'),
}));
jest.mock('./secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `id${++n}` };
});

const mockRenderStill =
  jest.fn<
    (uri: string, options: { durationMs: number }) => Promise<{ uri: string; durationMs: number }>
  >();
const mockProbeStill = jest.fn<(uri: string) => Promise<{ video: { durationMs: number } }>>();
const mockJoinStill =
  jest.fn<(clips: { endMs: number }[]) => Promise<{ uri: string; durationMs: number }>>();
jest.mock(
  '@mieweb/pulse-editor',
  () => ({
    probe: (uri: string) => mockProbeStill(uri),
    imageClip: (uri: string, options: { durationMs: number }) => mockRenderStill(uri, options),
    merge: (clips: { endMs: number }[]) => mockJoinStill(clips),
  }),
  { virtual: true },
);

/* eslint-disable import/first -- register native stand-ins before the library loads */
import { env } from '@/test-support/expo-fs-node';
import { SQLiteDatabase } from '@/test-support/expo-sqlite-node';
import { db, expoDb } from './client';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';
import migrations from '../../drizzle/migrations';
import { historyCheckpoint } from './undo-history';
import { parsePersistedHistory } from './persisted-history';
import { finishVoiceoverPictureMigration } from './voiceover-picture-migration';
import { dropHeldFiles } from './held-files';
import { holdMediaPaths } from '@/core/media-holds';
import {
  addSegment,
  createDraft,
  cutTranscriptRanges,
  deleteDraft,
  duplicateDraft,
  replaceBeatPicture,
  resetEdit,
  setEditState,
  setBakedClipMuted,
  splitSegment,
  segmentsForDraft,
  takeOutSegments,
  restoreSegments,
} from './drafts';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import {
  canNarrateStill,
  clipRender,
  effMs,
  renderKey,
  voiceoverPictureSignature,
} from '@/utils/segment-window';
import { referencedMediaPaths } from './media-refs';
import { buildProject, checkProject, commitCopy, planCopy, restoreProject } from './project';
import {
  getVoiceover,
  getVoiceoverTake,
  saveVoiceoverTranscript,
  clearVoiceoverTranscriptFailures,
  setCutAnchors,
  setVoiceoverCaptionEdit,
  setVoiceoverPlaybackRate,
  renameVoiceoverTake,
  addVoiceoverTake,
  setVoiceoverTakeMuted,
  undoVoiceoverTake,
} from './voiceovers';
/* eslint-enable import/first */

const conn = expoDb as unknown as SQLiteDatabase;
const ROOT = mkdtempSync(join(tmpdir(), 'pulse-voiceover-media-'));
afterAll(() => {
  conn.closeSync();
  rmSync(dirname(conn.databasePath), { recursive: true, force: true });
  rmSync(ROOT, { recursive: true, force: true });
});
let devices = 0;
beforeEach(() => {
  conn.execSync('DELETE FROM drafts');
  // Each test below starts on its own device, including its pending file-cleanup journal.
  dropHeldFiles(null);
  env.docDir = join(ROOT, `device-${++devices}`);
  env.cacheDir = join(env.docDir, 'Caches');
  mkdirSync(env.cacheDir, { recursive: true });
});
const exists = (relative: string) => existsSync(join(env.docDir, relative));
const read = (relative: string) => readFileSync(join(env.docDir, relative), 'utf8');
let recordings = 0;
const cache = () => {
  const uri = join(env.cacheDir, `${++recordings}.caf`);
  writeFileSync(uri, `audio ${recordings}`);
  return uri;
};
const take = (draftId: string, startMs: number, recordStartMs = startMs) =>
  addVoiceoverTake({
    draftId,
    cacheUri: cache(),
    startMs,
    recordStartMs,
    durationMs: 1000,
    trimStartMs: 100,
    trimEndMs: 900,
  });
const videoRows = (draftId: string) =>
  conn.getAllSync('SELECT * FROM segments WHERE draft_id = ?', draftId);
async function draftWithVideo(existingDraftId?: string) {
  const id = existingDraftId ?? (await createDraft());
  const file = `drafts/${id}/segments/video.mp4`;
  mkdirSync(dirname(join(env.docDir, file)), { recursive: true });
  writeFileSync(join(env.docDir, file), 'video');
  conn.runSync(
    'INSERT INTO segments (id,draft_id,sort_order,original_filename,duration_ms) VALUES (?,?,0,?,60000)',
    `video-${id}`,
    id,
    file,
  );
  return id;
}

describe('captured still narration', () => {
  async function stillDraft() {
    const draft = await createDraft();
    const ids = ['first', 'middle', 'last'];
    const folder = join(env.docDir, 'drafts', draft, 'segments');
    mkdirSync(folder, { recursive: true });
    const arrow = JSON.stringify([
      { id: 'arrow', type: 'arrow', x: 0.5, y: 0.6, startMs: 500, endMs: 1500 },
    ]);
    for (const id of ids) {
      const originalFilename = `drafts/${draft}/segments/${id}.mp4`;
      const stillImage = `drafts/${draft}/segments/${id}.jpg`;
      writeFileSync(join(folder, `${id}.mp4`), '3000');
      writeFileSync(join(folder, `${id}.jpg`), id);
      await addSegment(draft, {
        id,
        originalFilename,
        durationMs: 3000,
        stillImage,
        callouts: id === 'middle' ? arrow : null,
      });
    }
    mockProbeStill.mockReset().mockImplementation(async (uri) => ({
      video: { durationMs: Number(readFileSync(new URL(uri), 'utf8')) },
    }));
    mockRenderStill.mockReset().mockImplementation(async (photo, { durationMs }) => {
      expect(readFileSync(new URL(photo), 'utf8')).toBe('middle');
      const uri = join(env.cacheDir, 'section.mp4');
      writeFileSync(uri, String(durationMs));
      return { uri, durationMs };
    });
    mockJoinStill.mockReset().mockImplementation(async (clips) => {
      const durationMs = clips.reduce((sum, clip) => sum + clip.endMs, 0);
      const uri = join(env.cacheDir, 'render.mp4');
      writeFileSync(uri, String(durationMs));
      return { uri, durationMs };
    });

    const following = await take(draft, 6000);
    const narrate = async (ms: number) =>
      addVoiceoverTake({
        draftId: draft,
        cacheUri: cache(),
        stillSegmentId: 'middle',
        durationMs: ms,
        startMs: 3000,
        recordStartMs: 3000,
        pictureSignature: voiceoverPictureSignature(await segmentsForDraft(draft)),
      });
    const check = async (ms: number) => {
      const picture = await segmentsForDraft(draft);
      expect(picture.map((s) => s.durationMs)).toEqual([3000, ms, 3000]);
      expect(picture[1].callouts).toBe(arrow);
      const placed = placeVoiceoverTakes((await getVoiceover(draft)).takes, picture);
      expect(placed.find((t) => t.id === following.id)?.parts[0].startMs).toBe(3000 + ms);
      return picture[1];
    };
    return { draft, narrate, check, following };
  }

  it('rejects stale stabilization requests on a photo without disabling still narration', async () => {
    const { draft, narrate, check } = await stillDraft();
    const photo = await check(3000);
    await expect(
      replaceBeatPicture(
        draft,
        { id: photo.id, sourceKey: renderKey(photo) },
        {
          id: 'stabilized',
          originalFilename: 'stabilized.mp4',
          stabilization: '{}',
          stabilizationSource: photo.originalFilename,
        },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/only available for video/);
    expect(await check(3000)).toEqual(photo);
    await narrate(5000);
    await check(5000);
  });

  it('extends an older stabilized photo with a hold and preserves both movies across Undo', async () => {
    const { draft, narrate } = await stillDraft();
    // An earlier build already extended the silent movie beyond its retained input.
    const source = `drafts/${draft}/segments/retained.mp4`;
    writeFileSync(join(env.docDir, source), '2000');
    conn.runSync(
      'UPDATE segments SET stabilization=?, stabilization_source=? WHERE id=?',
      JSON.stringify({ fullSource: true, durationMs: 2000 }),
      source,
      'middle',
    );
    const photo = async () => (await segmentsForDraft(draft))[1];
    const before = await photo();
    await expect(
      replaceBeatPicture(
        draft,
        { id: before.id, sourceKey: renderKey(before) },
        { id: 'restored', originalFilename: source },
        new AbortController().signal,
      ),
    ).rejects.toThrow(/only available for video/);
    await expect(narrate(5000)).rejects.toThrow(/still changed/i);
    const recording = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      extendVideoSegmentId: before.id,
      startMs: 3000,
      recordStartMs: 3000,
      durationMs: 5000,
    });
    expect(await photo()).toEqual({ ...before, holdEndMs: 2000 });
    expect(mockRenderStill).not.toHaveBeenCalled();
    const undo = await undoVoiceoverTake(draft, true, recording.id);
    expect(await photo()).toEqual(before);
    await undo!.redo();
    expect(await photo()).toEqual({ ...before, holdEndMs: 2000 });
    expect(read(source)).toBe('2000');
    expect(read(before.originalFilename)).toBe('3000');
  });

  it('keeps a later phrase on a held video when recording a separate phrase before it', async () => {
    const draft = await draftWithVideo();
    const videoId = `video-${draft}`;
    conn.runSync('UPDATE segments SET duration_ms=3000 WHERE id=?', videoId);
    const record = (startMs: number, durationMs: number, replaceTakeId?: string) =>
      addVoiceoverTake({
        draftId: draft,
        extendVideoSegmentId: videoId,
        cacheUri: cache(),
        startMs,
        recordStartMs: startMs,
        durationMs,
        replaceTakeId,
      });
    const later = await record(2500, 4500);
    const earlier = await record(0, 1000);
    const check = async (holdMs: number, expected: [string, number, number][]) => {
      const picture = await segmentsForDraft(draft);
      expect(picture[0].holdEndMs ?? 0).toBe(holdMs);
      const placed = placeVoiceoverTakes((await getVoiceover(draft)).takes, picture);
      expect(
        placed.flatMap((t) => t.parts.map((p) => [t.id, p.startMs, p.trimEndMs - p.trimStartMs])),
      ).toEqual(expected);
    };
    const laterPart: [string, number, number] = [later.id, 2500, 4500];
    const earlierPart: [string, number, number] = [earlier.id, 0, 1000];
    await check(4000, [laterPart, earlierPart]);
    const undoEarlier = (await undoVoiceoverTake(draft, true, earlier.id))!;
    await check(4000, [laterPart]);
    await undoEarlier.redo();
    await check(4000, [laterPart, earlierPart]);

    const replacement = await record(2500, 1000, later.id);
    await check(500, [earlierPart, [replacement.id, 2500, 1000]]);
    const undoReplacement = (await undoVoiceoverTake(draft, true, replacement.id))!;
    await check(4000, [laterPart, earlierPart]);
    await undoReplacement.redo();
    await check(500, [earlierPart, [replacement.id, 2500, 1000]]);
  });

  it.each<[string, number, number]>([
    ['Reset', 2000, 3000],
    ['1×', 4000, 4000],
  ])(
    'preserves a retimed photo’s narrated freeze after %s and a %i ms retake',
    async (restore, retakeMs, expectedMs) => {
      const { draft, narrate } = await stillDraft();
      const setSpeed = (speed: number) =>
        setEditState(
          'middle',
          JSON.stringify({
            startMs: 0,
            endMs: 3000,
            speed,
            rotation: 0,
            flipped: false,
            muted: false,
          }),
        );
      const record = (durationMs: number, replaceTakeId?: string) =>
        addVoiceoverTake({
          draftId: draft,
          cacheUri: cache(),
          startMs: 3000,
          recordStartMs: 3000,
          durationMs,
          extendVideoSegmentId: 'middle',
          replaceTakeId,
        });
      await setSpeed(2);
      const original = await record(3000);
      if (restore === 'Reset') await resetEdit('middle');
      else await setSpeed(1);
      const photo = async () => (await segmentsForDraft(draft))[1];
      expect((await photo()).holdEndMs).toBe(1500);
      expect(canNarrateStill(await photo())).toBe(false);
      // A stale still-mode save is rejected before it can shorten the underlying image.
      await expect(narrate(retakeMs)).rejects.toThrow(/still changed/i);
      const replacement = await record(retakeMs, original.id);
      expect(effMs(await photo())).toBe(expectedMs);
      expect(canNarrateStill(await photo())).toBe(expectedMs === 3000);
      const receipt = (await undoVoiceoverTake(draft, true, replacement.id))!;
      expect(effMs(await photo())).toBe(4500);
      expect(canNarrateStill(await photo())).toBe(false);
      await receipt.redo();
      expect(effMs(await photo())).toBe(expectedMs);
    },
  );

  it('freezes the edited video out-point, keeps the next beat anchored, and restores the tail on Undo/Redo and transfer', async () => {
    const { draft } = await stillDraft();
    const edit = { startMs: 500, endMs: 2500, speed: 2, rotation: 1, flipped: true, muted: false };
    conn.runSync(
      'UPDATE segments SET still_image=NULL, edit_state=?, edited_duration_ms=1000 WHERE id=?',
      JSON.stringify(edit),
      'middle',
    );
    // After the 3-second first beat, moving video is [3000,4000). The next still starts at 4000.
    const following = await take(draft, 4000);
    const input = {
      draftId: draft,
      extendVideoSegmentId: 'middle',
      startMs: 3200,
      recordStartMs: 3200,
    };
    const long = await addVoiceoverTake({
      ...input,
      cacheUri: cache(),
      durationMs: 2500,
      playbackRate: 1.25,
    });
    const check = async (holdMs: number) => {
      const picture = await segmentsForDraft(draft);
      const [, video] = picture;
      expect(video.holdEndMs ?? 0).toBe(holdMs);
      expect(effMs(video)).toBe(1000 + holdMs);
      expect(JSON.parse(video.editState!)).toEqual(edit);
      expect(read(video.originalFilename)).toBe('3000');
      expect(video.durationMs).toBe(3000);
      const placed = placeVoiceoverTakes((await getVoiceover(draft)).takes, picture);
      expect(placed.find((t) => t.id === following.id)?.parts[0].startMs).toBe(4000 + holdMs);
      return placed;
    };
    expect((await check(1200)).find((t) => t.id === long.id)?.parts).toEqual([
      { startMs: 3200, trimStartMs: 0, trimEndMs: 2500, playbackRate: 1.25 },
    ]);
    await setVoiceoverPlaybackRate(draft, long.id, 1);
    expect((await check(1700)).find((t) => t.id === long.id)?.parts).toEqual([
      { startMs: 3200, trimStartMs: 0, trimEndMs: 2500, playbackRate: 1 },
    ]);
    const originalKey = renderKey((await segmentsForDraft(draft))[1]);
    // A trim removes the held source frame. Restoring that exact out-point recovers the tail.
    await setEditState('middle', JSON.stringify({ ...edit, endMs: 2000 }));
    expect((await segmentsForDraft(draft))[1].holdEndMs).toBeNull();
    await resetEdit('middle');
    expect((await segmentsForDraft(draft))[1].holdEndMs).toBeNull();
    await setEditState('middle', JSON.stringify(edit));
    expect(renderKey((await segmentsForDraft(draft))[1])).toBe(originalKey);
    await check(1700);
    const copy = await duplicateDraft(draft);
    expect((await segmentsForDraft(copy))[1].holdEndMs).toBe(1700);
    const copyVideo = (await segmentsForDraft(copy))[1];
    const copiedTake = (await getVoiceover(copy)).takes.find((t) => t.sequence === long.sequence)!;
    await splitSegment(copy, {
      before: copyVideo.id,
      split: {
        rightId: 'frozen-right',
        sourceKey: renderKey(copyVideo),
        sourceMs: 1500,
        offsetMs: 500,
      },
    });
    const split = await segmentsForDraft(copy);
    expect(split.map((s) => s.holdEndMs ?? 0)).toEqual([0, 0, 1700, 0]);
    expect(placeVoiceoverTakes([copiedTake], split)[0].parts).toEqual([
      { startMs: 3200, trimStartMs: 0, trimEndMs: 2500, playbackRate: 1 },
    ]);
    const doc = checkProject(
      buildProject(expoDb, {
        draftIds: [draft],
        now: 1,
        byteLength: (path) => (exists(path) ? readFileSync(join(env.docDir, path)).length : null),
      }),
    );
    expect(doc.tables.segments[1].holdEndMs).toBe(1700);
    const short = await addVoiceoverTake({
      ...input,
      cacheUri: cache(),
      durationMs: 300,
      replaceTakeId: long.id,
      replaceSourceMs: 0,
    });
    await check(0);
    const receipt = await undoVoiceoverTake(draft, true, short.id);
    await check(1700);
    await receipt!.redo();
    await check(0);
    await undoVoiceoverTake(draft, true, short.id).then((r) => r?.discard());
    await undoVoiceoverTake(draft, true, long.id).then((r) => r?.discard());
    await check(0);
  });

  it('punches in at the original microphone sample after the middle of three shots is sped up', async () => {
    const { draft } = await stillDraft();
    conn.runSync('UPDATE segments SET still_image=NULL WHERE draft_id=?', draft);
    const original = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 2000,
      recordStartMs: 2000,
      durationMs: 6100,
      trimStartMs: 100,
    });
    await setEditState(
      'middle',
      JSON.stringify({
        startMs: 0,
        endMs: 3000,
        speed: 2,
        rotation: 0,
        flipped: false,
        muted: false,
      }),
    );
    const parts = async () =>
      placeVoiceoverTakes(
        [(await getVoiceoverTake(original.id))!],
        await segmentsForDraft(draft),
      )[0].parts;
    const before = [
      { startMs: 2000, trimStartMs: 100, trimEndMs: 1100, playbackRate: 1 },
      { startMs: 3000, trimStartMs: 1100, trimEndMs: 4100, playbackRate: 2 },
      { startMs: 4500, trimStartMs: 4100, trimEndMs: 6100, playbackRate: 1 },
    ];
    expect(await parts()).toEqual(before);
    const replacement = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 3500,
      recordStartMs: 3500,
      durationMs: 1000,
      replaceTakeId: original.id,
    });
    const corrected = [before[0], { ...before[1], trimEndMs: 2100 }];
    expect(await parts()).toEqual(corrected);
    const undo = await undoVoiceoverTake(draft, true, replacement.id);
    expect(await parts()).toEqual(before);
    await undo!.redo();
    expect(await parts()).toEqual(corrected);
  });

  it('resizes one beat with its take, retaining annotations, following audio and picture Undo', async () => {
    const { draft, narrate, check } = await stillDraft();
    const history = () =>
      parsePersistedHistory(
        String(
          conn.getFirstSync('SELECT undo_history AS value FROM drafts WHERE id=?', draft)!.value,
        ),
        draft,
      );
    const past = history()!.past;
    expect(past).toHaveLength(3);
    const long = await narrate(7000);
    const longMovie = await check(7000);
    expect(Number(read(longMovie.originalFilename))).toBeGreaterThanOrEqual(7000);
    expect(longMovie.stillImage && read(longMovie.stillImage)).toBe('middle');
    expect(history()).toMatchObject({ past, checkpoint: historyCheckpoint(expoDb, draft) });
    const short = await narrate(2000);
    expect(short.replacedSequence).toBe(long.sequence);
    const shortMovie = await check(2000);
    expect(renderKey(shortMovie)).not.toEqual(renderKey(longMovie));
    expect(mockRenderStill).toHaveBeenCalledTimes(1);
    expect(mockJoinStill).not.toHaveBeenCalled();
    await setVoiceoverPlaybackRate(draft, short.id, 1.25);
    await check(1600);
    await setVoiceoverPlaybackRate(draft, short.id, 1);
    await check(2000);
    const redo = await undoVoiceoverTake(draft, true, short.id);
    await check(7000);
    expect((await redo!.redo())?.id).toBe(short.id);
    await check(2000);
    await undoVoiceoverTake(draft, true, short.id).then((r) => r?.discard());
    await undoVoiceoverTake(draft, true, long.id).then((r) => r?.discard());
    await check(3000);
  });

  it('keeps the source and take independent across duplicate, split, Undo and retake', async () => {
    const { draft, narrate, check } = await stillDraft();
    const long = await narrate(7000);
    const copyId = await duplicateDraft(draft);
    const copy = await segmentsForDraft(copyId);
    const copiedTake = (await getVoiceover(copyId)).takes.find(
      (t) => t.sequence === long.sequence,
    )!;
    expect(copy[1].stillImage).toContain(`drafts/${copyId}/segments/`);
    expect(placeVoiceoverTakes([copiedTake], copy)[0].parts).toEqual([
      { startMs: 3000, trimStartMs: 0, trimEndMs: 7000, playbackRate: 1 },
    ]);
    const split = await splitSegment(copyId, {
      before: copy[1].id,
      split: {
        rightId: 'still-right',
        sourceKey: renderKey(copy[1]),
        sourceMs: 2000,
        offsetMs: 2000,
      },
    });
    const halves = await segmentsForDraft(copyId);
    expect(halves[1].stillImage).toBe(halves[2].stillImage);
    expect(placeVoiceoverTakes([copiedTake], halves)[0].parts).toEqual(
      placeVoiceoverTakes([copiedTake], copy)[0].parts,
    );
    await takeOutSegments([], [split]);
    const copiedRetake = await addVoiceoverTake({
      draftId: copyId,
      stillSegmentId: copy[1].id,
      cacheUri: cache(),
      startMs: 3000,
      recordStartMs: 3000,
      durationMs: 1000,
    });
    expect(copiedRetake.replacedSequence).toBe(copiedTake.sequence);
    expect((await segmentsForDraft(copyId))[1].durationMs).toBe(1000);
    await check(7000);
  });

  it('sizes only the suffix of a continuous take, and retains its video prefix on a still retake and Undo/Redo', async () => {
    const { draft, narrate, check } = await stillDraft();
    conn.runSync('UPDATE segments SET still_image=NULL WHERE id=?', 'first');
    const crossing = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      stillSegmentId: 'middle',
      startMs: 1000,
      recordStartMs: 980,
      trimStartMs: 60,
      trimEndMs: 7070,
      durationMs: 7090,
      layout: { starts: [0, 3000, 6000], totalMs: 9000 },
    });
    const placed = async () =>
      placeVoiceoverTakes((await getVoiceover(draft)).takes, await segmentsForDraft(draft));
    await check(5033);
    expect((await placed()).find((t) => t.id === crossing.id)?.parts).toEqual([
      { startMs: 1000, trimStartMs: 60, trimEndMs: 7070, playbackRate: 1 },
    ]);
    const again = await narrate(1200);
    await check(1200);
    expect((await placed()).find((t) => t.id === crossing.id)?.parts[0].trimEndMs).toBe(2060);
    const undo = await undoVoiceoverTake(draft, true, again.id);
    await check(5033);
    expect((await placed()).find((t) => t.id === crossing.id)?.parts[0].trimEndMs).toBe(7070);
    await undo!.redo();
    await check(1200);
    expect((await placed()).find((t) => t.id === crossing.id)?.parts[0].trimEndMs).toBe(2060);
  });

  it('can punch into video and replace an existing still narration in one take', async () => {
    const { draft, narrate, check } = await stillDraft();
    const earlier = await take(draft, 0);
    const previousStill = await narrate(2000);
    const mixed = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      stillSegmentId: 'middle',
      durationMs: 5400,
      startMs: 200,
      recordStartMs: 200,
      replaceTakeId: earlier.id,
      replaceSourceMs: 300,
      layout: { starts: [0, 3000, 5000], totalMs: 8000 },
    });
    await check(2600);
    const placed = async () =>
      placeVoiceoverTakes((await getVoiceover(draft)).takes, await segmentsForDraft(draft));
    expect((await placed()).some((t) => t.id === previousStill.id)).toBe(false);
    expect((await placed()).find((t) => t.id === earlier.id)?.parts[0].trimEndMs).toBe(300);
    const undo = await undoVoiceoverTake(draft, true, mixed.id);
    await check(2000);
    expect((await placed()).some((t) => t.id === previousStill.id)).toBe(true);
    expect((await placed()).find((t) => t.id === earlier.id)?.parts[0].trimEndMs).toBe(900);
    await undo?.discard();
  });

  it('covers off-frame and multi-minute recordings and preserves a failed take for Retry', async () => {
    const { draft, narrate, check, following } = await stillDraft();
    const offFrame = await narrate(2001);
    await check(2033);
    await undoVoiceoverTake(draft, true, offFrame.id).then((r) => r?.discard());
    await check(3000);
    const extended = await narrate(125000);
    const longStill = await check(125000);
    expect(Number(read(longStill.originalFilename))).toBeGreaterThanOrEqual(125000);
    expect(mockRenderStill.mock.calls.at(-1)?.[1].durationMs).toBe(60000);
    expect(mockJoinStill.mock.calls.at(-1)?.[0].map((c) => Math.round(c.endMs))).toEqual([
      60000, 60000, 5000,
    ]);
    await undoVoiceoverTake(draft, true, extended.id).then((r) => r?.discard());
    await check(3000);

    const source = await segmentsForDraft(draft);
    const cacheUri = cache();
    mockProbeStill.mockRejectedValueOnce(new Error('Cannot read the movie'));
    await expect(
      addVoiceoverTake({
        draftId: draft,
        cacheUri,
        stillSegmentId: 'middle',
        durationMs: 20000,
        startMs: 3000,
        recordStartMs: 3000,
        pictureSignature: voiceoverPictureSignature(source),
      }),
    ).rejects.toThrow('Cannot read the movie');
    expect(existsSync(cacheUri)).toBe(true);
    expect(await segmentsForDraft(draft)).toEqual(source);
    expect((await getVoiceover(draft)).takes.map((t) => t.id)).toEqual([following.id]);
  });
});

describe('voiceover take storage', () => {
  it('rolls back picture anchor changes on conflicts and skips deleted takes only during replay', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 100);
    const second = await take(draft, 1300);
    const foreign = await take(await draftWithVideo(), 100);
    const after = first.pictureAnchor!;
    const before = { [first.id]: null, [second.id]: 'legacy value' };
    const anchors = { after, before };
    const replay = (direction: 'apply' | 'undo' | 'redo', prior = before) =>
      db.transaction((tx) => setCutAnchors(tx, draft, { ...anchors, before: prior }, direction));
    // A later change to the second take makes Undo fail after it tries the first.
    conn.runSync('UPDATE voiceover_takes SET picture_anchor=? WHERE id=?', 'later', second.id);
    expect(() => replay('undo')).toThrow('Narration placement changed');
    expect((await getVoiceoverTake(first.id))?.pictureAnchor).toBe(after);
    expect((await getVoiceoverTake(second.id))?.pictureAnchor).toBe('later');
    expect(() => replay('undo', { [foreign.id]: null })).toThrow('Narration placement changed');
    expect((await getVoiceoverTake(foreign.id))?.pictureAnchor).toBe(foreign.pictureAnchor);

    conn.runSync('DELETE FROM voiceover_takes WHERE id=?', second.id);
    replay('undo');
    expect((await getVoiceoverTake(first.id))?.pictureAnchor).toBe(null);
    expect(() => replay('apply')).toThrow('Narration placement changed');
    expect((await getVoiceoverTake(first.id))?.pictureAnchor).toBe(null);
    replay('redo');
    expect((await getVoiceoverTake(first.id))?.pictureAnchor).toBe(after);
    expect(await getVoiceoverTake(second.id)).toBeNull();
  });

  it('updates a linked piece hidden by a correction without muting the replacement', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    const second = await take(draft, 800);
    conn.runSync('UPDATE voiceover_takes SET recording_id=? WHERE draft_id=?', 'group', draft);
    const correction = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 800,
      recordStartMs: 800,
      durationMs: 700,
      replaceTakeId: second.id,
      replaceSourceMs: second.trimStartMs,
    });
    await expect(setVoiceoverTakeMuted(draft, second.id, true)).rejects.toThrow(
      'no longer available',
    );
    await setVoiceoverTakeMuted(draft, first.id, true);
    expect((await getVoiceover(draft)).takes).toMatchObject([
      { id: first.id, muted: true },
      { id: correction.id, muted: false },
    ]);
    await undoVoiceoverTake(draft);
    expect((await getVoiceover(draft)).takes).toMatchObject([
      { id: first.id, muted: true },
      { id: second.id, muted: true },
    ]);
  });

  it('mutes one take, keeps that choice across Undo and Redo, and records new takes unmuted', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    const second = await take(draft, 1000);
    await setVoiceoverTakeMuted(draft, first.id, true);
    await expect(setVoiceoverTakeMuted(draft, second.id + '-missing', true)).rejects.toThrow(
      'no longer available',
    );
    await expect(setVoiceoverTakeMuted(await createDraft(), first.id, false)).rejects.toThrow(
      'no longer available',
    );
    const undo = await undoVoiceoverTake(draft, true, first.id);
    expect(await undo?.redo()).toMatchObject({ id: first.id, muted: true });
    const third = await take(draft, 2000);
    expect((await getVoiceover(draft)).takes).toEqual([{ ...first, muted: true }, second, third]);
    expect(third.muted).toBe(false);
    await setVoiceoverTakeMuted(draft, first.id, false);
    expect((await getVoiceover(draft)).takes).toEqual([first, second, third]);
  });

  it('can unmute a legacy rendered movie without resetting or reapplying its original edits', async () => {
    const draft = await draftWithVideo();
    const prior = '{"history":["older edit"]}';
    const baked = `drafts/${draft}/segments/legacy.mp4`;
    conn.runSync(
      'UPDATE segments SET edited_filename=?,edited_duration_ms=2000,edit_state=? WHERE draft_id=?',
      baked,
      prior,
      draft,
    );
    const [before] = await segmentsForDraft(draft);
    await setBakedClipMuted(before.id, true);
    const [muted] = await segmentsForDraft(draft);
    expect(clipRender(muted)).toEqual({ ...clipRender(before), file: baked, muted: true });
    expect(renderKey(muted)).not.toBe(renderKey(before));
    await setBakedClipMuted(before.id, false);
    expect(await segmentsForDraft(draft)).toEqual([before]);
  });

  it('reopens five independent, trimmed sources and the saved mix without changing video', async () => {
    const draft = await draftWithVideo();
    const before = videoRows(draft);
    const saved = [];
    for (let i = 0; i < 5; i++) {
      const recordStartMs = 5000 + i * 800;
      saved.push(await take(draft, recordStartMs + 0.25, recordStartMs));
    }
    await setVoiceoverTakeMuted(draft, saved[2].id, true);
    saved[2] = { ...saved[2], muted: true };
    const state = await getVoiceover(draft);
    expect(state).toEqual({ takes: saved, sourceMuted: false, voiceoverMuted: false });
    expect(saved.map((t) => t.sequence)).toEqual([1, 2, 3, 4, 5]);
    expect(saved.every((t) => t.filename.endsWith('.caf') && exists(t.filename))).toBe(true);
    expect(videoRows(draft)).toEqual(before);
    const reopened = new SQLiteDatabase(conn.databasePath);
    try {
      expect(
        reopened.getAllSync(
          'SELECT start_ms, record_start_ms, trim_start_ms, trim_end_ms, muted FROM voiceover_takes WHERE draft_id = ? ORDER BY sequence',
          draft,
        ),
      ).toEqual(
        saved.map((t) => ({
          start_ms: t.startMs,
          record_start_ms: t.recordStartMs,
          trim_start_ms: 100,
          trim_end_ms: 900,
          muted: Number(t.muted),
        })),
      );
      expect(
        reopened.getFirstSync(
          'SELECT source_audio_muted,voiceover_muted FROM drafts WHERE id = ?',
          draft,
        ),
      ).toEqual({ source_audio_muted: 0, voiceover_muted: 0 });
    } finally {
      reopened.closeSync();
    }
  });

  it('seeks to each removed take’s audio start across gaps and backward seeks', async () => {
    const draft = await draftWithVideo();
    const before = videoRows(draft);
    const saved = [];
    for (const cursor of [0, 5000.125, 5800.5, 15000.75, 2000.25]) {
      saved.push(await take(draft, cursor + 0.25, cursor));
    }
    for (const cursor of [2000.25, 15000.75, 5800.5, 5000.125, 0]) {
      const removed = saved.pop()!;
      expect(removed.recordStartMs).toBe(cursor);
      expect(await undoVoiceoverTake(draft)).toEqual({ removed, playheadMs: removed.startMs });
      expect(exists(removed.filename)).toBe(false);
      expect((await getVoiceover(draft)).takes).toEqual(saved);
      expect(videoRows(draft)).toEqual(before);
    }
    expect(await undoVoiceoverTake(draft)).toBeNull();
    expect((await take(draft, 5000)).sequence).toBe(1);
  });

  it('saves a trimmed take name, resets it when blank and leaves other drafts and sequence numbers alone', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 100);
    const second = await take(draft, 200);
    const other = await draftWithVideo();
    const name = '🎙️ Intro – 你好';
    expect(second.name).toBeNull();
    await renameVoiceoverTake(draft, second.id, '  ' + name + '  ');
    await expect(renameVoiceoverTake(other, second.id, 'wrong draft')).rejects.toMatchObject({
      code: 'not_found',
    });
    expect((await getVoiceover(draft)).takes).toEqual([first, { ...second, name }]);
    await renameVoiceoverTake(draft, second.id, '  ');
    expect((await getVoiceover(draft)).takes).toEqual([first, second]);
  });

  it('replaces just the selected sped-up tail and restores its trim and words on one Undo', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 200);
    const later = await take(draft, 3000);
    const picture = videoRows(draft);
    const words = [
      { text: 'before', t0: 12, t1: 20 },
      { text: 'after', t0: 62, t1: 80 },
    ];
    await setVoiceoverPlaybackRate(draft, first.id, 1.25);
    await saveVoiceoverTranscript(first.id, 'base', first.filename, words);
    const captionEdit = JSON.stringify({ file: first.filename, words });
    await setVoiceoverCaptionEdit(draft, first.id, captionEdit, null);
    await expect(setVoiceoverCaptionEdit(draft, first.id, null, null)).rejects.toThrow();
    const before = await getVoiceoverTake(first.id);
    const replacement = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 600.25,
      recordStartMs: 600,
      durationMs: 1500,
      replaceTakeId: first.id,
      playbackRate: 1.1,
    });
    expect((await getVoiceover(draft)).takes).toEqual([
      { ...before, trimEndMs: 600 },
      later,
      replacement,
    ]);
    const copy = await duplicateDraft(draft);
    await undoVoiceoverTake(copy);
    const copied = (await getVoiceover(copy)).takes;
    expect(copied).toHaveLength(2);
    expect(copied[0]).toMatchObject({
      playbackRate: 1.25,
      trimEndMs: 900,
      transcriptWords: JSON.stringify(words),
    });
    expect(JSON.parse(copied[0].captionEdit!)).toEqual({ file: copied[0].filename, words });
    expect(await undoVoiceoverTake(draft)).toEqual({ removed: replacement, playheadMs: 600.25 });
    expect((await getVoiceover(draft)).takes).toEqual([before, later]);
    expect(videoRows(draft)).toEqual(picture);
  });

  it('retains a fully replaced source for Undo, backup and import, without accepting obsolete transcript writes', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 2.125, 0);
    await saveVoiceoverTranscript(first.id, 'base', first.filename, null);
    expect((await getVoiceoverTake(first.id))?.transcriptStatus).toBe('error');
    await clearVoiceoverTranscriptFailures([first.id], 'base');
    expect((await getVoiceoverTake(first.id))?.transcriptStatus).toBeNull();
    const words = [{ text: 'old', t0: 12, t1: 50 }];
    await saveVoiceoverTranscript(first.id, 'base', first.filename, words);
    await setVoiceoverCaptionEdit(draft, first.id, JSON.stringify({ file: first.filename, words }));
    const replacement = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 0.25,
      recordStartMs: 0,
      durationMs: 1200,
      replaceTakeId: first.id,
    });
    expect((await getVoiceover(draft)).takes).toEqual([replacement]);
    expect(await getVoiceoverTake(first.id)).toBeNull();
    await saveVoiceoverTranscript(first.id, 'stale', first.filename, []);
    const document = checkProject(
      buildProject(expoDb, {
        now: 1,
        byteLength: (relative) =>
          exists(relative) ? readFileSync(join(env.docDir, relative)).length : null,
      }),
    );
    expect(document.media.map((m) => m.path)).toContain(first.filename);
    expect(() =>
      checkProject({ ...document, media: document.media.filter((m) => m.path !== first.filename) }),
    ).toThrow('damaged');
    const bad = JSON.parse(JSON.stringify(document));
    bad.tables.voiceover_takes.find(
      (t: { id: string }) => t.id === replacement.id,
    ).replacedSequence = replacement.sequence;
    expect(() => checkProject(bad)).toThrow('damaged');
    const badAnchor = JSON.parse(JSON.stringify(document));
    badAnchor.tables.voiceover_takes[0].pictureAnchor = '{"version":1,"beats":[{}]}';
    expect(() => checkProject(badAnchor)).toThrow('damaged');
    let n = 0;
    const plan = planCopy(document, () => 'narration-copy-' + ++n);
    commitCopy(expoDb, plan);
    const importId = plan.draftIds[0];
    await undoVoiceoverTake(importId);
    const [restored] = (await getVoiceover(importId)).takes;
    expect(restored).toMatchObject({
      trimEndMs: 900,
      transcriptModel: 'base',
      transcriptWords: JSON.stringify(words),
    });
    expect(JSON.parse(restored.captionEdit!)).toEqual({ file: restored.filename, words });
    restoreProject(expoDb, document);
    await undoVoiceoverTake(draft);
    await saveVoiceoverTranscript(replacement.id, 'stale', replacement.filename, words);
    expect(await getVoiceoverTake(replacement.id)).toBeNull();
    expect(await getVoiceoverTake(first.id)).toMatchObject({
      trimEndMs: 900,
      transcriptModel: 'base',
      transcriptWords: JSON.stringify(words),
    });
  });

  it('rolls back a replacement trim if saving the new take fails and permits retry with the original capture', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 100);
    const waiting = cache();
    const input = {
      draftId: draft,
      startMs: 200,
      recordStartMs: 200,
      durationMs: 800,
      replaceTakeId: first.id,
      cacheUri: waiting,
    };
    conn.execSync(
      "CREATE TEMP TRIGGER fail_correction BEFORE INSERT ON voiceover_takes BEGIN SELECT RAISE(ABORT,'disk full'); END",
    );
    try {
      await expect(addVoiceoverTake(input)).rejects.toThrow();
    } finally {
      conn.execSync('DROP TRIGGER fail_correction');
    }
    expect(existsSync(waiting)).toBe(true);
    expect((await getVoiceover(draft)).takes).toEqual([first]);
    await addVoiceoverTake(input);
    expect((await getVoiceoverTake(first.id))?.trimEndMs).toBe(200);
  });

  it('rejects a correction after a rate change leaves the old playhead inside a different source window', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    const capture = cache();
    await setVoiceoverPlaybackRate(draft, first.id, 1.25);
    const input = {
      draftId: draft,
      cacheUri: capture,
      startMs: 50,
      recordStartMs: 50,
      durationMs: 100,
      replaceTakeId: first.id,
      replaceSnapshot: first,
    };
    await expect(addVoiceoverTake(input)).rejects.toThrow('record the correction again');
    expect(existsSync(capture)).toBe(true);
    expect((await getVoiceover(draft)).takes).toEqual([{ ...first, playbackRate: 1.25 }]);
  });
  it('retains an undone take while an archive or native operation holds its media', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    const release = holdMediaPaths([first.filename]);
    try {
      await undoVoiceoverTake(draft);
      expect((await getVoiceover(draft)).takes).toEqual([]);
      expect(exists(first.filename)).toBe(true);
    } finally {
      release();
    }
    expect(dropHeldFiles(referencedMediaPaths(expoDb))).toBe(1);
    expect(exists(first.filename)).toBe(false);
  });

  it.each([-1, Number.NaN, Number.POSITIVE_INFINITY])(
    'rejects an invalid original recording position (%s) without consuming its capture',
    async (recordStartMs) => {
      const draft = await draftWithVideo();
      const first = await take(draft, 0);
      const waiting = cache();
      await expect(
        addVoiceoverTake({
          draftId: draft,
          cacheUri: waiting,
          startMs: 1000,
          recordStartMs,
          durationMs: 1000,
        }),
      ).rejects.toMatchObject({ code: 'invalid_options' });
      expect(existsSync(waiting)).toBe(true);
      expect((await getVoiceover(draft)).takes).toEqual([first]);
    },
  );

  it('preserves earlier takes on invalid timing, capture loss or failed commit', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    const waiting = cache();
    await expect(
      addVoiceoverTake({
        draftId: draft,
        cacheUri: waiting,
        startMs: 0,
        recordStartMs: 0,
        durationMs: 100,
        trimEndMs: 200,
      }),
    ).rejects.toMatchObject({ code: 'invalid_options' });
    expect(existsSync(waiting)).toBe(true);
    await expect(
      addVoiceoverTake({
        draftId: draft,
        cacheUri: join(env.cacheDir, 'missing.caf'),
        startMs: 800,
        recordStartMs: 800,
        durationMs: 1000,
      }),
    ).rejects.toThrow();
    conn.execSync(
      "CREATE TEMP TRIGGER fail_narration BEFORE INSERT ON voiceover_takes BEGIN SELECT RAISE(ABORT,'full disk'); END",
    );
    const failedCapture = cache();
    try {
      await expect(
        addVoiceoverTake({
          draftId: draft,
          cacheUri: failedCapture,
          startMs: 800,
          recordStartMs: 800,
          durationMs: 1000,
        }),
      ).rejects.toThrow();
    } finally {
      conn.execSync('DROP TRIGGER fail_narration');
    }
    expect(existsSync(failedCapture)).toBe(true);
    expect((await getVoiceover(draft)).takes).toEqual([first]);
    expect(readdirSync(join(env.docDir, `drafts/${draft}/voiceovers`))).toEqual([
      first.filename.split('/').pop(),
    ]);
    await addVoiceoverTake({
      draftId: draft,
      cacheUri: failedCapture,
      startMs: 800,
      recordStartMs: 800,
      durationMs: 1000,
    });
    expect(existsSync(failedCapture)).toBe(false);
    expect((await getVoiceover(draft)).takes).toHaveLength(2);
  });

  it('refuses recording and Undo during upload, retaining the capture and saved takes', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 0);
    conn.runSync("UPDATE drafts SET upload_status='uploading' WHERE id=?", draft);
    const waiting = cache();
    await expect(
      addVoiceoverTake({
        draftId: draft,
        cacheUri: waiting,
        startMs: 800,
        recordStartMs: 800,
        durationMs: 1000,
      }),
    ).rejects.toThrow('uploading');
    await expect(undoVoiceoverTake(draft)).rejects.toThrow('uploading');
    await expect(setVoiceoverTakeMuted(draft, first.id, true)).rejects.toThrow('uploading');
    expect(existsSync(waiting)).toBe(true);
    expect((await getVoiceover(draft)).takes).toEqual([first]);
  });

  it('duplicates independent narration files, trims and mute choices; deleting the source keeps the copy', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 8000, 7999.75);
    await renameVoiceoverTake(draft, first.id, 'Final mix');
    await setVoiceoverTakeMuted(draft, first.id, true);
    const copy = await duplicateDraft(draft);
    const state = await getVoiceover(copy);
    expect(state.sourceMuted).toBe(false);
    expect(state.voiceoverMuted).toBe(false);
    expect(state.takes).toEqual([
      expect.objectContaining({
        draftId: copy,
        startMs: 8000,
        recordStartMs: 7999.75,
        name: 'Final mix',
        muted: true,
        trimStartMs: 100,
        trimEndMs: 900,
        sequence: 1,
      }),
    ]);
    expect(state.takes[0].id).not.toBe(first.id);
    expect(state.takes[0].filename).not.toBe(first.filename);
    expect(read(state.takes[0].filename)).toBe(read(first.filename));
    await deleteDraft(draft);
    expect((await getVoiceover(draft)).takes).toEqual([]);
    expect(exists(state.takes[0].filename)).toBe(true);
    expect(await undoVoiceoverTake(copy)).toMatchObject({ playheadMs: 8000 });
    expect(exists(state.takes[0].filename)).toBe(false);
  });

  it('carries narration through project export and copy import with fresh ids and media paths', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 12000, 11999.75);
    await renameVoiceoverTake(draft, first.id, 'Outro');
    await setVoiceoverTakeMuted(draft, first.id, true);
    const document = checkProject(
      buildProject(expoDb, {
        draftIds: [draft],
        now: 1,
        byteLength: (relative) =>
          exists(relative) ? readFileSync(join(env.docDir, relative)).length : null,
      }),
    );
    const { recordingId, ...independent } = first;
    expect(recordingId).toBeNull();
    expect(document.tables.voiceover_takes).toEqual([
      { ...independent, name: 'Outro', muted: true },
    ]);
    expect(() =>
      checkProject({
        ...document,
        tables: { ...document.tables, voiceover_takes: [{ ...first, recordingId: 1 }] },
      }),
    ).toThrow('damaged');
    expect([...referencedMediaPaths(expoDb, [draft])]).toContain(first.filename);
    let next = 0;
    const plan = planCopy(document, () => `import-${++next}`);
    const copied = plan.rows.voiceover_takes[0];
    expect(copied).toMatchObject({
      draftId: plan.draftIds[0],
      startMs: 12000,
      recordStartMs: 11999.75,
      name: 'Outro',
      trimStartMs: 100,
      trimEndMs: 900,
    });
    expect(copied.id).not.toBe(first.id);
    expect(copied.filename).toContain('/voiceovers/');
    for (const [to, from] of plan.files) {
      mkdirSync(dirname(join(env.docDir, to)), { recursive: true });
      writeFileSync(join(env.docDir, to), readFileSync(join(env.docDir, from)));
    }
    commitCopy(expoDb, plan);
    expect(await getVoiceover(plan.draftIds[0])).toEqual({
      takes: [{ ...copied, recordingId: null }],
      sourceMuted: false,
      voiceoverMuted: false,
    });
    expect(read(copied.filename as string)).toBe(read(first.filename));
    expect(await undoVoiceoverTake(plan.draftIds[0])).toMatchObject({ playheadMs: 12000 });
    expect(() =>
      checkProject({
        ...document,
        tables: { ...document.tables, voiceover_takes: [{ ...first, draftId: 'missing' }] },
      }),
    ).toThrow('damaged');
  });

  it('restores take names, timing and individual mute choices from a whole-library backup', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 6000.25, 6000.125);
    const name = 'First narration';
    await renameVoiceoverTake(draft, first.id, name);
    await setVoiceoverTakeMuted(draft, first.id, true);
    const document = checkProject(
      buildProject(expoDb, {
        now: 1,
        byteLength: (relative) =>
          exists(relative) ? readFileSync(join(env.docDir, relative)).length : null,
      }),
    );
    conn.runSync(
      'UPDATE voiceover_takes SET name = NULL, muted = 0, record_start_ms = 999 WHERE id = ?',
      first.id,
    );
    restoreProject(expoDb, document);
    expect((await getVoiceover(draft)).takes).toEqual([{ ...first, name, muted: true }]);
    expect(await undoVoiceoverTake(draft)).toEqual({
      removed: { ...first, name, muted: true },
      playheadMs: 6000.25,
    });
  });

  it('imports an older project without recording positions and falls back to its audio start', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 6000.25, 6000.125);
    const document = buildProject(expoDb, {
      draftIds: [draft],
      now: 1,
      byteLength: (relative) =>
        exists(relative) ? readFileSync(join(env.docDir, relative)).length : null,
    });
    delete document.tables.voiceover_takes[0].recordStartMs;
    delete document.tables.voiceover_takes[0].name;
    delete document.tables.voiceover_takes[0].pictureAnchor;
    delete document.tables.segments[0].voiceoverLineage;
    document.schemaVersion = migrations.journal.entries[23].when;
    const plan = planCopy(checkProject(document), () => 'legacy-copy');
    for (const [to, from] of plan.files) {
      mkdirSync(dirname(join(env.docDir, to)), { recursive: true });
      writeFileSync(join(env.docDir, to), readFileSync(join(env.docDir, from)));
    }
    commitCopy(expoDb, plan);
    expect((await getVoiceover(plan.draftIds[0])).takes).toEqual([
      expect.objectContaining({ startMs: first.startMs, recordStartMs: null }),
    ]);
    expect(await undoVoiceoverTake(plan.draftIds[0])).toMatchObject({
      removed: { name: null, pictureAnchor: expect.any(String) },
      playheadMs: first.startMs,
    });
  });
});

describe('narration attached to picture edits', () => {
  it('keeps baked-clock narration through split, Undo and copying, then hides it on Reset to an unmapped original', async () => {
    const draft = await draftWithVideo();
    const [original] = await segmentsForDraft(draft);
    const baked = `drafts/${draft}/segments/excerpt.mp4`;
    writeFileSync(join(env.docDir, baked), 'excerpt of original seconds 8–10');
    conn.runSync(
      'UPDATE segments SET edited_filename=?, edited_duration_ms=2000 WHERE id=?',
      baked,
      original.id,
    );
    const recording = await take(draft, 500);
    const parts = async (id: string) =>
      placeVoiceoverTakes((await getVoiceover(id)).takes, await segmentsForDraft(id)).map(
        (t) => t.parts,
      );
    const before = await parts(draft);
    expect(before).toEqual([[{ startMs: 500, trimStartMs: 100, trimEndMs: 900, playbackRate: 1 }]]);
    const copy = await duplicateDraft(draft);
    const receipt = await splitSegment(draft, {
      before: original.id,
      split: { rightId: 'baked-right', sourceKey: baked, sourceMs: 1000, offsetMs: 1000 },
    });
    expect(await parts(draft)).toEqual(before);
    await takeOutSegments([], [receipt]);
    expect(await parts(draft)).toEqual(before);
    await resetEdit(original.id);
    expect(await parts(draft)).toEqual([]);
    expect(await parts(copy)).toEqual(before);
    expect(exists(recording.filename)).toBe(true);
    const [copiedBaked] = await segmentsForDraft(copy);
    await resetEdit(copiedBaked.id);
    expect(await parts(copy)).toEqual([]);
    const fresh = await take(draft, 500);
    const [pristine] = await segmentsForDraft(draft);
    const split = await splitSegment(draft, {
      before: pristine.id,
      split: {
        rightId: 'pristine-right',
        sourceKey: renderKey(pristine),
        sourceMs: 1000,
        offsetMs: 1000,
      },
    });
    expect(await parts(draft)).toEqual(before);
    const pristineRedo = await takeOutSegments([], [split]);
    const saved = {
      version: 1,
      checkpoint: historyCheckpoint(expoDb, draft),
      past: [],
      future: [{ kind: 'added', ids: [], splits: [split], taken: pristineRedo }],
    };
    expect(parsePersistedHistory(JSON.stringify(saved), draft)?.future).toHaveLength(1);
    expect((await getVoiceover(draft)).takes.map((t) => t.id)).toEqual([recording.id, fresh.id]);
    expect(await parts(draft)).toEqual(before);
  });

  it('keeps legacy audio dormant when unrelated picture is appended after migration', async () => {
    const draft = await draftWithVideo();
    const legacy = await take(draft, 10000);
    conn.runSync('UPDATE segments SET duration_ms=1000 WHERE draft_id=?', draft);
    conn.runSync('UPDATE voiceover_takes SET picture_anchor=NULL WHERE id=?', legacy.id);
    conn.runSync(
      "INSERT INTO settings(key,value) VALUES ('migration.voiceoverPicture.pending','1')",
    );
    finishVoiceoverPictureMigration(expoDb);
    const newPicture = `drafts/${draft}/segments/unrelated.mp4`;
    writeFileSync(join(env.docDir, newPicture), 'new video');
    await addSegment(draft, {
      id: 'unrelated',
      originalFilename: newPicture,
      durationMs: 20000,
    });
    const saved = (await getVoiceover(draft)).takes;
    expect(saved[0].pictureAnchor).toBeTruthy();
    expect(placeVoiceoverTakes(saved, await segmentsForDraft(draft))).toEqual([]);
    expect(exists(legacy.filename)).toBe(true);
    const archive = checkProject(
      buildProject(expoDb, {
        draftIds: [draft],
        now: 1,
        byteLength: (path) => (exists(path) ? readFileSync(join(env.docDir, path)).length : null),
      }),
    );
    expect(archive.tables.voiceover_takes[0].pictureAnchor).toBe(saved[0].pictureAnchor);
    expect(archive.media.map((m) => m.path)).toContain(legacy.filename);
  });

  it('binds a fully replaced recording at upgrade before the picture moves', async () => {
    const draft = await draftWithVideo();
    const base = await take(draft, 10000);
    const child = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 10000,
      recordStartMs: 10000,
      durationMs: 500,
      replaceTakeId: base.id,
    });
    conn.runSync('UPDATE voiceover_takes SET picture_anchor=NULL WHERE draft_id=?', draft);
    conn.runSync(
      "INSERT INTO settings(key,value) VALUES ('migration.voiceoverPicture.pending','1')",
    );
    finishVoiceoverPictureMigration(expoDb);
    expect(await getVoiceoverTake(base.id)).toBeNull();
    const [source] = await segmentsForDraft(draft);
    await cutTranscriptRanges(draft, [
      {
        clipId: source.id,
        sourceKey: renderKey(source),
        captionKey: null,
        fps: 30,
        ranges: [{ startMs: 0, endMs: 6000 }],
      },
    ]);
    finishVoiceoverPictureMigration(expoDb);
    const removed = (await undoVoiceoverTake(draft, true, child.id))!;
    expect(removed.playheadMs).toBe(4000);
    const [restored] = placeVoiceoverTakes(
      (await getVoiceover(draft)).takes,
      await segmentsForDraft(draft),
    );
    expect(restored.id).toBe(base.id);
    expect(restored.parts).toEqual([
      { startMs: 4000, trimStartMs: 100, trimEndMs: 900, playbackRate: 1 },
    ]);
    await removed.discard();
  });

  it('replays a middle cut through the same recording and rebinds a legacy project with a dormant split', async () => {
    const draft = await draftWithVideo();
    const [source] = await segmentsForDraft(draft);
    const recording = await take(draft, 3000);
    const clipCut = await cutTranscriptRanges(draft, [
      {
        clipId: source.id,
        sourceKey: renderKey(source),
        captionKey: null,
        fps: 30,
        ranges: [{ startMs: 3200, endMs: 3500 }],
      },
    ]);
    const audible = async (id: string) =>
      placeVoiceoverTakes((await getVoiceover(id)).takes, await segmentsForDraft(id)).map(
        (t) => t.parts,
      );
    const original = [[{ startMs: 3000, trimStartMs: 100, trimEndMs: 900, playbackRate: 1 }]];
    const cut = [
      [
        { startMs: 3000, trimStartMs: 100, trimEndMs: 300, playbackRate: 1 },
        { startMs: 3200, trimStartMs: 600, trimEndMs: 900, playbackRate: 1 },
      ],
    ];
    expect(await audible(draft)).toEqual(cut);
    const undo = (await takeOutSegments(clipCut.ids, clipCut.splits))!;
    expect(await audible(draft)).toEqual(original);
    await restoreSegments(undo);
    expect(await audible(draft)).toEqual(cut);
    expect((await getVoiceover(draft)).takes).toEqual([recording]);
    const doc = buildProject(expoDb, {
      draftIds: [draft],
      now: 1,
      byteLength: (p) => (exists(p) ? readFileSync(join(env.docDir, p)).length : null),
    });
    let next = 0;
    const copy = planCopy(checkProject(doc), () => `placed-copy-${++next}`);
    commitCopy(expoDb, copy);
    expect(await audible(copy.draftIds[0])).toEqual(cut);

    // Older archives stored only timeline placement. Bind to their current picture on import,
    // keeping even the unsplit row held in history linked to both newly identified descendants.
    doc.schemaVersion = migrations.journal.entries[26].when;
    for (const row of doc.tables.segments) delete row.voiceoverLineage;
    for (const row of doc.tables.voiceover_takes) delete row.pictureAnchor;
    const archived = doc.tables.drafts[0];
    archived.undoHistory = JSON.stringify(
      JSON.parse(archived.undoHistory as string),
      (key, value) => (key === 'voiceoverLineage' ? undefined : value),
    );
    const legacy = planCopy(checkProject(doc), () => `legacy-picture-${++next}`);
    commitCopy(expoDb, legacy);
    const [legacyId] = legacy.draftIds;
    expect(await audible(legacyId)).toEqual(original);
    const history = parsePersistedHistory(legacy.rows.drafts[0].undoHistory as string, legacyId);
    const step = history?.past.at(-1);
    if (step?.kind !== 'added' || !step.splits) throw new Error('Missing cut history');
    const legacyUndo = (await takeOutSegments(step.ids, step.splits))!;
    expect(await audible(legacyId)).toEqual([
      [
        { startMs: 3000, trimStartMs: 100, trimEndMs: 300, playbackRate: 1 },
        { startMs: 3500, trimStartMs: 300, trimEndMs: 900, playbackRate: 1 },
      ],
    ]);
    await restoreSegments(legacyUndo);
    expect(await audible(legacyId)).toEqual(original);
  });

  it('rejects a changed picture at save and cuts the original source after an earlier beat is removed', async () => {
    const draft = await draftWithVideo();
    const [source] = await segmentsForDraft(draft);
    const base = await take(draft, 10000);
    const signature = voiceoverPictureSignature([source]);
    await cutTranscriptRanges(draft, [
      {
        clipId: source.id,
        sourceKey: renderKey(source),
        captionKey: null,
        fps: 30,
        ranges: [{ startMs: 0, endMs: 6000 }],
      },
    ]);
    const cacheUri = cache();
    const input = {
      draftId: draft,
      cacheUri,
      startMs: 4400,
      recordStartMs: 4400,
      durationMs: 600,
      replaceTakeId: base.id,
      replaceSnapshot: base,
      replaceSourceMs: 500,
    };
    await expect(addVoiceoverTake({ ...input, pictureSignature: signature })).rejects.toMatchObject(
      { code: 'invalid_options' },
    );
    expect(existsSync(cacheUri)).toBe(true);
    const child = await addVoiceoverTake(input);
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(500);
    const correction = (await undoVoiceoverTake(draft, true, child.id))!;
    expect(correction.playheadMs).toBe(4400);
    const parent = (await undoVoiceoverTake(draft, true, base.id))!;
    expect(parent.playheadMs).toBe(4000);
    expect(await parent.redo()).toEqual(base);
    expect(await correction.redo()).toEqual(child);

    const [kept] = await segmentsForDraft(draft);
    await cutTranscriptRanges(draft, [
      {
        clipId: kept.id,
        sourceKey: renderKey(kept),
        captionKey: null,
        fps: 30,
        ranges: [{ startMs: 6000, endMs: 7000 }],
      },
    ]);
    const later = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 3600,
      recordStartMs: 3600,
      durationMs: 300,
      replaceTakeId: child.id,
      replaceSourceMs: 200,
      replaceSnapshot: child,
    });
    const middle = (await undoVoiceoverTake(draft, true, child.id))!;
    expect(middle.playheadMs).toBe(3400);
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(700);
    expect((await getVoiceoverTake(later.id))?.replacedSequence).toBe(base.sequence);
    expect(await middle.redo()).toMatchObject({ id: child.id, trimEndMs: 200 });
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(500);
    expect((await getVoiceoverTake(later.id))?.replacedSequence).toBe(child.sequence);
  });
});

describe('existing voiceover library upgrade', () => {
  it('preserves older takes and restores their own audio start when no recording position exists', async () => {
    const path = join(env.docDir, 'voiceover-library.db');
    const previous = new SQLiteDatabase(path);
    const original = { node: conn.node, path: conn.databasePath };
    conn.node = previous.node;
    conn.databasePath = path;
    const prior = migrations.journal.entries.filter((entry) => entry.idx <= 23);
    try {
      conn.execSync('PRAGMA foreign_keys=ON');
      await migrate(db, { ...migrations, journal: { ...migrations.journal, entries: prior } });
      const draft = 'legacy-narration';
      conn.runSync('INSERT INTO drafts(id) VALUES (?)', draft);
      await draftWithVideo(draft);
      for (const [id, start, sequence] of [
        ['prior', 15000, 1],
        ['latest', 2000.25, 2],
      ] as const) {
        const filename = `drafts/${draft}/voiceovers/${id}.caf`;
        mkdirSync(dirname(join(env.docDir, filename)), { recursive: true });
        writeFileSync(join(env.docDir, filename), id);
        conn.runSync(
          'INSERT INTO voiceover_takes(id,draft_id,filename,start_ms,duration_ms,trim_start_ms,trim_end_ms,sequence) VALUES(?,?,?,?,1000,0,1000,?)',
          id,
          draft,
          filename,
          start,
          sequence,
        );
      }
      const before = conn.getAllSync('SELECT * FROM voiceover_takes ORDER BY sequence');
      const beforeVideo = videoRows(draft);
      conn.node.close();
      conn.node = new SQLiteDatabase(path).node;
      conn.execSync('PRAGMA foreign_keys=ON');
      await migrate(db, migrations);
      finishVoiceoverPictureMigration(expoDb);
      expect(conn.getAllSync('SELECT * FROM voiceover_takes ORDER BY sequence')).toEqual(
        before.map((row) => ({
          ...row,
          record_start_ms: null,
          muted: 0,
          recording_id: null,
          name: null,
          picture_anchor: expect.any(String),
          playback_rate: 1,
          transcript_model: null,
          transcript_status: null,
          transcript_words: null,
          caption_edit: null,
          replaced_sequence: null,
          replaced_trim_end_ms: null,
        })),
      );
      expect(videoRows(draft)).toEqual(
        beforeVideo.map((r) => ({
          ...r,
          stabilization: null,
          stabilization_source: null,
          is_hook: null,
          source_draft_id: null,
          source_segment_id: null,
          voiceover_lineage: null,
          callouts: null,
          title: null,
          still_image: null,
          hold_end_ms: null,
        })),
      );
      const takes = (await getVoiceover(draft)).takes;
      expect(takes.every((take) => exists(take.filename))).toBe(true);
      expect(await undoVoiceoverTake(draft)).toEqual({ removed: takes[1], playheadMs: 2000.25 });
      expect(await undoVoiceoverTake(draft)).toEqual({ removed: takes[0], playheadMs: 15000 });
    } finally {
      conn.node.close();
      conn.node = original.node;
      conn.databasePath = original.path;
    }
  });
});

describe('Voiceover take Redo', () => {
  it('replays multiple takes in order with their original IDs, source files, words and placement', async () => {
    const draft = await draftWithVideo();
    const picture = videoRows(draft);
    const first = await take(draft, 5000.25, 5000);
    const second = await take(draft, 90.5, 90);
    await renameVoiceoverTake(draft, second.id, 'Pickup');
    const words = [{ text: 'two', t0: 10, t1: 20 }];
    await saveVoiceoverTranscript(second.id, 'base', second.filename, words);
    await setVoiceoverCaptionEdit(
      draft,
      second.id,
      JSON.stringify({ file: second.filename, words }),
    );
    await setVoiceoverPlaybackRate(draft, second.id, 1.2);
    const before = await getVoiceover(draft);
    const secondUndo = (await undoVoiceoverTake(draft, true))!;
    const firstUndo = (await undoVoiceoverTake(draft, true))!;

    expect((await getVoiceover(draft)).takes).toEqual([]);
    expect(exists(first.filename) && exists(second.filename)).toBe(true);
    expect(secondUndo.playheadMs).toBe(90.5);
    expect(await firstUndo.redo()).toEqual(before.takes[0]);
    expect(await secondUndo.redo()).toEqual(before.takes[1]);
    expect(await secondUndo.redo()).toBeNull();
    expect(await getVoiceover(draft)).toEqual(before);
    expect(videoRows(draft)).toEqual(picture);
    const undoneAgain = (await undoVoiceoverTake(draft, true))!;
    await undoneAgain.discard();
    expect(exists(second.filename)).toBe(false);
    expect(exists(first.filename)).toBe(true);
  });

  it.each([0, 400])(
    'reapplies a correction %i ms into a fitted take and retries a rolled-back Redo',
    async (offset) => {
      const draft = await draftWithVideo();
      const earlier = await take(draft, 200);
      await setVoiceoverPlaybackRate(draft, earlier.id, 1.25);
      const replacement = await addVoiceoverTake({
        draftId: draft,
        cacheUri: cache(),
        startMs: 200 + offset + 0.25,
        recordStartMs: 200 + offset,
        durationMs: 1200,
        replaceTakeId: earlier.id,
      });
      const redo = (await undoVoiceoverTake(draft, true))!;
      const words = [{ text: 'earlier', t0: 10, t1: 20 }];
      await saveVoiceoverTranscript(earlier.id, 'base', earlier.filename, words);
      const captionEdit = JSON.stringify({ file: earlier.filename, words });
      await setVoiceoverCaptionEdit(draft, earlier.id, captionEdit);
      conn.execSync(
        "CREATE TEMP TRIGGER fail_redo BEFORE INSERT ON voiceover_takes BEGIN SELECT RAISE(ABORT,'failed redo'); END",
      );
      try {
        await expect(redo.redo()).rejects.toThrow();
      } finally {
        conn.execSync('DROP TRIGGER fail_redo');
      }
      expect(await getVoiceoverTake(earlier.id)).toMatchObject({
        trimEndMs: earlier.trimEndMs,
        captionEdit,
      });
      expect(await getVoiceoverTake(replacement.id)).toBeNull();
      expect(exists(replacement.filename)).toBe(true);
      expect(await redo.redo()).toEqual(replacement);
      expect(
        conn.getFirstSync(
          'SELECT trim_end_ms AS endMs, caption_edit AS edit FROM voiceover_takes WHERE id=?',
          earlier.id,
        ),
      ).toEqual({ endMs: earlier.trimStartMs + offset * 1.25, edit: captionEdit });
      expect((await getVoiceover(draft)).takes.at(-1)).toEqual(replacement);
    },
  );

  it('undoes a chosen older recording and preserves the newer one through Redo', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 1000);
    const second = await take(draft, 5000);
    const receipt = (await undoVoiceoverTake(draft, true, first.id))!;
    expect(receipt.removed).toEqual(first);
    expect((await getVoiceover(draft)).takes).toEqual([second]);
    expect(await undoVoiceoverTake(draft, true, first.id)).toBeNull();
    const otherDraft = await draftWithVideo();
    expect(await undoVoiceoverTake(otherDraft, true, second.id)).toBeNull();
    expect(await receipt.redo()).toEqual(first);
    expect((await getVoiceover(draft)).takes).toEqual([first, second]);
  });

  it('keeps later corrections audible and replays their exact links when removing a middle take', async () => {
    const draft = await draftWithVideo();
    const base = await take(draft, 100);
    await setVoiceoverPlaybackRate(draft, base.id, 1.25);
    const correct = (replaceTakeId: string, recordStartMs: number) =>
      addVoiceoverTake({
        draftId: draft,
        replaceTakeId,
        cacheUri: cache(),
        startMs: recordStartMs + 0.25,
        recordStartMs,
        durationMs: 1200,
      });
    const middle = await correct(base.id, 200);
    const child = await correct(middle.id, 520);
    const sibling = await correct(base.id, 180);
    const original = (await getVoiceover(draft)).takes;
    const undoMiddle = (await undoVoiceoverTake(draft, true, middle.id))!;
    expect(undoMiddle.playheadMs).toBe(200.25);
    // Child now cuts the restored base at its 520ms press, then the later sibling cuts at 180ms.
    // Both new ends use the base's source trim and 1.25x speed.
    expect((await getVoiceover(draft)).takes).toEqual([
      original[0],
      { ...child, replacedSequence: base.sequence, replacedTrimEndMs: 900 },
      { ...sibling, replacedTrimEndMs: 625 },
    ]);
    const undoSibling = (await undoVoiceoverTake(draft, true, sibling.id))!;
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(625);
    const undoChild = (await undoVoiceoverTake(draft, true, child.id))!;
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(900);
    await undoChild.redo();
    await undoSibling.redo();
    expect(await undoMiddle.redo()).toEqual(original[1]);
    expect((await getVoiceover(draft)).takes).toEqual(original);

    const undoChildAfterRedo = (await undoVoiceoverTake(draft, true, child.id))!;
    expect((await getVoiceoverTake(middle.id))?.trimEndMs).toBe(1200);
    expect((await getVoiceoverTake(base.id))?.trimEndMs).toBe(200);
    await undoChildAfterRedo.discard();
  });

  it('detaches child corrections outside the restored source and when removing a root take', async () => {
    const draft = await draftWithVideo();
    const root = await take(draft, 100);
    const middle = await addVoiceoverTake({
      draftId: draft,
      replaceTakeId: root.id,
      cacheUri: cache(),
      startMs: 200,
      recordStartMs: 200,
      durationMs: 3000,
    });
    const child = await addVoiceoverTake({
      draftId: draft,
      replaceTakeId: middle.id,
      cacheUri: cache(),
      startMs: 1200,
      recordStartMs: 1200,
      durationMs: 900,
    });
    const original = (await getVoiceover(draft)).takes;
    const undoMiddle = (await undoVoiceoverTake(draft, true, middle.id))!;
    expect((await getVoiceover(draft)).takes).toEqual([
      root,
      { ...child, replacedSequence: null, replacedTrimEndMs: null },
    ]);
    expect(() =>
      checkProject(
        buildProject(expoDb, {
          draftIds: [draft],
          now: 1,
          byteLength: (rel) => (exists(rel) ? readFileSync(join(env.docDir, rel)).length : null),
        }),
      ),
    ).not.toThrow();
    await undoMiddle.redo();
    const undoRoot = (await undoVoiceoverTake(draft, true, root.id))!;
    expect((await getVoiceover(draft)).takes).toEqual([
      { ...original[1], replacedSequence: null, replacedTrimEndMs: null },
      child,
    ]);
    expect(await undoRoot.redo()).toEqual(original[0]);
    expect((await getVoiceover(draft)).takes).toEqual(original);
  });

  it('drops a stale branch when another recording reuses the original sequence', async () => {
    const draft = await draftWithVideo();
    const original = await take(draft, 1000);
    const receipt = (await undoVoiceoverTake(draft, true))!;
    const newTake = await take(draft, 2000);
    expect(newTake.sequence).toBe(original.sequence);
    expect(await receipt.redo()).toBeNull();
    expect(exists(original.filename)).toBe(false);
    expect((await getVoiceover(draft)).takes).toEqual([newTake]);
  });

  it('rejects a correction whose original take changed speed while undone', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 80);
    const correction = await addVoiceoverTake({
      draftId: draft,
      cacheUri: cache(),
      startMs: 200,
      recordStartMs: 200,
      durationMs: 400,
      replaceTakeId: first.id,
    });
    const receipt = (await undoVoiceoverTake(draft, true))!;
    await setVoiceoverPlaybackRate(draft, first.id, 1.2);
    expect(await receipt.redo()).toBeNull();
    expect((await getVoiceover(draft)).takes).toEqual([{ ...first, playbackRate: 1.2 }]);
    expect(exists(correction.filename)).toBe(false);
  });

  it('honors upload and archive ownership and releases a discarded receipt once', async () => {
    const draft = await draftWithVideo();
    const first = await take(draft, 1000);
    const receipt = (await undoVoiceoverTake(draft, true))!;
    conn.runSync("UPDATE drafts SET upload_status='uploading' WHERE id=?", draft);
    await expect(receipt.redo()).rejects.toThrow('uploading');
    expect(exists(first.filename)).toBe(true);
    conn.runSync('UPDATE drafts SET upload_status=NULL WHERE id=?', draft);
    const archiveDone = holdMediaPaths([first.filename]);
    try {
      const pendingRedo = receipt.redo();
      await receipt.discard();
      // Discard and a previously initiated write cannot resurrect the take.
      expect(await pendingRedo).toBeNull();
      await receipt.discard();
      expect(await receipt.redo()).toBeNull();
      expect((await getVoiceover(draft)).takes).toEqual([]);
      expect(exists(first.filename)).toBe(true);
    } finally {
      archiveDone();
    }
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(exists(first.filename)).toBe(false);
  });
});

describe('phone persistent-Undo library upgrade', () => {
  it('appends voiceover after shipped0022 without altering Undo, retained media or active video', async () => {
    const path = join(env.docDir, 'phone-library.db');
    const phone = new SQLiteDatabase(path);
    const original = { node: conn.node, path: conn.databasePath };
    conn.node = phone.node;
    conn.databasePath = path;
    const prior = migrations.journal.entries.filter((entry) => entry.idx <= 22);
    const phoneMigration = prior.at(-1)!;
    expect(phoneMigration.tag).toBe('0022_persistent_undo');
    try {
      conn.execSync('PRAGMA foreign_keys=ON');
      await migrate(db, { ...migrations, journal: { ...migrations.journal, entries: prior } });
      const columns = conn.getAllSync('PRAGMA table_info(drafts)').map((row) => row.name);
      expect(columns).toContain('undo_history');
      expect(columns).not.toContain('source_audio_muted');
      conn.runSync(
        'INSERT INTO drafts(id,name,last_clip_number,caption_y) VALUES(?,?,?,?)',
        'phone-draft',
        'Existing phone project',
        2,
        0.3,
      );
      const live = 'drafts/phone-draft/segments/active.mp4';
      const retained = 'drafts/phone-draft/segments/retained.mp4';
      const obsolete = 'drafts/phone-draft/segments/obsolete.mp4';
      for (const relative of [live, retained, obsolete]) {
        mkdirSync(dirname(join(env.docDir, relative)), { recursive: true });
        writeFileSync(join(env.docDir, relative), relative);
      }
      conn.runSync(
        'INSERT INTO segments(id,draft_id,sort_order,original_filename,duration_ms,label,added_at) VALUES(?,?,0,?,1000,?,1234)',
        'active',
        'phone-draft',
        live,
        '1',
      );
      const retainedRow = {
        id: 'retained',
        draftId: 'phone-draft',
        order: 1,
        addedAt: 1234,
        label: '2',
        originalFilename: retained,
        durationMs: 1000,
        editedFilename: null,
        editedDurationMs: null,
        editState: null,
        thumbnail: null,
        captionEdit: null,
      };
      const history = JSON.stringify({
        version: 1,
        checkpoint: historyCheckpoint(expoDb, 'phone-draft', false),
        past: [
          {
            kind: 'state',
            snapshot: {
              order: ['active'],
              edits: { active: null },
              captions: { active: null },
              captionY: 0.3,
            },
          },
        ],
        future: [
          {
            kind: 'added',
            ids: ['retained'],
            taken: {
              draftId: 'phone-draft',
              order: ['active', 'retained'],
              rows: [retainedRow],
              transcripts: [],
            },
          },
        ],
      });
      expect(parsePersistedHistory(history, 'phone-draft')).not.toBeNull();
      conn.runSync('UPDATE drafts SET undo_history=? WHERE id=?', history, 'phone-draft');
      conn.runSync(
        'INSERT INTO settings(key,value) VALUES(?,?)',
        'drafts.heldForRedo',
        JSON.stringify([retained, obsolete]),
      );
      const beforeVideo = videoRows('phone-draft');
      // Reopen the on-disk phone0022 database, then run the same migrator as app launch.
      conn.node.close();
      conn.node = new SQLiteDatabase(path).node;
      conn.execSync('PRAGMA foreign_keys=ON');
      await migrate(db, migrations);
      finishVoiceoverPictureMigration(expoDb);
      const picture = migrations.journal.entries[27];
      expect(picture).toMatchObject({
        idx: 27,
        tag: '0027_voiceover_picture',
      });
      expect(picture.when).toBeGreaterThan(phoneMigration.when);
      expect(
        conn.getFirstSync('SELECT max(created_at) AS "when" FROM __drizzle_migrations')?.when,
      ).toBe(migrations.journal.entries.at(-1)!.when);
      const savedHistory = () =>
        conn.getFirstSync('SELECT undo_history AS undo FROM drafts WHERE id=?', 'phone-draft')
          ?.undo;
      expect(savedHistory()).toBe(history);
      expect(videoRows('phone-draft')).toEqual(
        beforeVideo.map((r) => ({
          ...r,
          stabilization: null,
          stabilization_source: null,
          is_hook: null,
          source_draft_id: null,
          source_segment_id: null,
          voiceover_lineage: null,
          callouts: null,
          title: null,
          still_image: null,
          hold_end_ms: null,
        })),
      );
      expect(await getVoiceover('phone-draft')).toEqual({
        takes: [],
        sourceMuted: false,
        voiceoverMuted: false,
      });
      const needed = referencedMediaPaths(expoDb);
      expect(needed.has(live)).toBe(true);
      expect(needed.has(retained)).toBe(true);
      expect(dropHeldFiles(needed)).toBe(1);
      expect(exists(retained)).toBe(true);
      expect(exists(obsolete)).toBe(false);
      const first = await take('phone-draft', 400);
      const second = await take('phone-draft', 1200);
      expect(await undoVoiceoverTake('phone-draft')).toEqual({ removed: second, playheadMs: 1200 });
      await setVoiceoverTakeMuted('phone-draft', first.id, true);
      conn.node.close();
      conn.node = new SQLiteDatabase(path).node;
      conn.execSync('PRAGMA foreign_keys=ON');
      expect(await getVoiceover('phone-draft')).toEqual({
        takes: [{ ...first, muted: true }],
        sourceMuted: false,
        voiceoverMuted: false,
      });
      expect(savedHistory()).toBe(history);
      expect(videoRows('phone-draft')).toEqual(
        beforeVideo.map((r) => ({
          ...r,
          stabilization: null,
          stabilization_source: null,
          is_hook: null,
          source_draft_id: null,
          source_segment_id: null,
          voiceover_lineage: null,
          callouts: null,
          title: null,
          still_image: null,
          hold_end_ms: null,
        })),
      );
      expect(exists(live)).toBe(true);
      expect(exists(retained)).toBe(true);
      expect(exists(first.filename)).toBe(true);
      expect(exists(second.filename)).toBe(false);
      const doc = checkProject(
        buildProject(expoDb, {
          draftIds: ['phone-draft'],
          now: 1,
          byteLength: (relative) =>
            exists(relative) ? readFileSync(join(env.docDir, relative)).length : null,
        }),
      );
      expect(new Set(doc.media.map((file) => file.path))).toEqual(
        new Set([live, retained, first.filename]),
      );
      expect(doc.tables.drafts[0].undoHistory).toBe(history);
      expect(doc.tables.voiceover_takes).toEqual([
        { ...first, recordingId: undefined, muted: true },
      ]);
    } finally {
      conn.node.close();
      conn.node = original.node;
      conn.databasePath = original.path;
    }
  });
});
