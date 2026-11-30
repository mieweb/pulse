import { afterAll, afterEach, beforeEach, expect, it, jest } from '@jest/globals';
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

import { db } from './client';
import { drafts, segments, clipTranscripts, voiceoverTakes } from './schema';
import { eq } from 'drizzle-orm';
import { env, File } from '@/test-support/expo-fs-node';
import { placeVoiceoverTakes } from '@/core/media/voiceover-placement';
import { clipRender } from '@/utils/segment-window';
import { createProjectCut, readProjectCutSource } from './project-cut';
import { undoVoiceoverTake } from './voiceovers';

jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join } = jest.requireActual<typeof import('node:path')>('node:path');
  const connection = new SQLiteDatabase(':memory:');
  connection.execSync('PRAGMA foreign_keys = ON');
  const dir = join(__dirname, '../../drizzle');
  for (const file of readdirSync(dir)
    .filter((n) => n.endsWith('.sql'))
    .sort())
    connection.execSync(readFileSync(join(dir, file), 'utf8'));
  return { expoDb: connection, db: drizzle(connection as never) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({ generateThumbnailFile: async () => false }));
jest.mock('./secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));

const temp = mkdtempSync(join(tmpdir(), 'pulse-project-cut-'));
const fileA = 'drafts/test/segments/a.mov';
const fileB = 'drafts/test/segments/b.baked.mp4';
const mic = 'drafts/test/voiceovers/vo.caf';
const words = [{ text: 'beep', t0: 244, t1: 258 }];
const edit = {
  v: 1,
  startMs: 1000,
  endMs: 3000,
  speed: 2,
  rotation: 1,
  flipped: true,
  muted: true,
  crop: { x: 0.1, y: 0.1, w: 0.5, h: 0.5 },
};
beforeEach(() => {
  db.delete(drafts).run();
  env.docDir = mkdtempSync(join(temp, 'run-'));
  for (const file of [fileA, fileB, mic]) {
    const path = join(env.docDir, file);
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, file);
  }
  db.insert(drafts).values({ id: 'test', name: 'Original', captionY: 0.43 }).run();
  db.insert(segments)
    .values([
      {
        id: 'a',
        draftId: 'test',
        order: 0,
        originalFilename: fileA,
        durationMs: 5000,
        editedDurationMs: 1000,
        editState: JSON.stringify(edit),
        captionEdit: JSON.stringify({ file: fileA, words }),
      },
      {
        id: 'b',
        draftId: 'test',
        order: 1,
        originalFilename: 'drafts/test/segments/legacy.mov',
        durationMs: 8000,
        editedFilename: fileB,
        editedDurationMs: 4000,
      },
    ])
    .run();
  db.insert(clipTranscripts)
    .values({
      segmentId: 'a',
      model: 'existing',
      file: fileA,
      status: 'done',
      words: JSON.stringify(words),
    })
    .run();
  db.insert(voiceoverTakes)
    .values({
      id: 'vo',
      draftId: 'test',
      filename: mic,
      startMs: 500,
      durationMs: 4000,
      trimStartMs: 250,
      trimEndMs: 2750,
      playbackRate: 1.25,
      sequence: 4,
      transcriptModel: 'existing',
      transcriptStatus: 'done',
      transcriptWords: JSON.stringify(words),
      captionEdit: JSON.stringify({ file: mic, words }),
    })
    .run();
});
afterEach(() => {
  jest.restoreAllMocks();
});
afterAll(() => rmSync(temp, { recursive: true, force: true }));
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
    sourceAudioMuted: true,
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
  expect(clipRender(second)).toMatchObject({ inMs: 0, outMs: 500, speed: 1, muted: false });
  expect(clipRender(third)).toMatchObject({ inMs: 1200, outMs: 1400 });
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
it('preserves the original channel mutes for cue edits', async () => {
  db.update(drafts).set({ voiceoverMuted: true }).where(eq(drafts.id, 'test')).run();
  const copy = readProjectCutSource((await save('cue')).draftId);
  expect(copy.draft).toMatchObject({ sourceAudioMuted: false, voiceoverMuted: true });
  expect(copy.takes).toHaveLength(2);
});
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
