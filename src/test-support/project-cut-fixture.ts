import { afterAll, afterEach, beforeEach, jest } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { db } from '@/db/client';
import { drafts, segments, clipTranscripts, voiceoverTakes } from '@/db/schema';
import { env } from './expo-fs-node';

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
  const { documentConnection } = jest.requireActual<typeof import('@/db/document-transactions')>(
    '@/db/document-transactions',
  );
  return { expoDb: connection, db: drizzle(documentConnection(connection as never)) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({ generateThumbnailFile: async () => false }));
jest.mock('@/db/secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => ({
  randomUUID: () => jest.requireActual<typeof import('node:crypto')>('node:crypto').randomUUID(),
}));

const temp = mkdtempSync(join(tmpdir(), 'pulse-project-cut-'));
export const fileA = 'drafts/test/segments/a.mov';
export const fileB = 'drafts/test/segments/b.baked.mp4';
export const mic = 'drafts/test/voiceovers/vo.caf';
export const words = [{ text: 'beep', t0: 244, t1: 258 }];
export const edit = {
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
