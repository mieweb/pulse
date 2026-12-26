import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/expo-sqlite';
import type { SQLiteDatabase } from 'expo-sqlite';

import { SQLiteDatabase as TestDatabase } from '@/test-support/expo-sqlite-node';
import {
  documentConnection,
  installDocumentWriter,
  withDocumentProjection,
} from './document-transactions';
import { migrateSchema } from './migrate-schema';
import { commitCopy } from './project';
import {
  clipTranscripts,
  drafts,
  draftTranscripts,
  localSettings,
  segments,
  voiceoverTakes,
} from './schema';

jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);

function setup() {
  const sqlite = new TestDatabase(':memory:');
  const conn = sqlite as unknown as SQLiteDatabase;
  conn.execSync('PRAGMA foreign_keys = ON');
  const db = drizzle(documentConnection(conn));
  return { sqlite, conn, db };
}

let fixture: ReturnType<typeof setup>;
let seen: string[];
const clip = { id: 'clip', draftId: 'a', order: 0, originalFilename: 'a.mov', durationMs: 500 };
const transcript = { segmentId: clip.id, file: 'a.mov', model: 'test', status: 'done' as const };

beforeEach(async () => {
  fixture = setup();
  const { conn, db } = fixture;
  await migrateSchema(conn);
  db.insert(drafts)
    .values([{ id: 'a' }, { id: 'b' }])
    .run();
  seen = [];
  installDocumentWriter(conn, (id) => seen.push(id));
});

afterEach(() => fixture.conn.closeSync());

it('publishes final uncommitted rows once per draft and permits a local checkpoint', () => {
  const { conn, db, sqlite } = fixture;
  installDocumentWriter(conn, (id) => {
    expect(sqlite.node.isTransaction).toBe(true);
    const draft = db.select().from(drafts).where(eq(drafts.id, id)).get();
    expect(draft?.name).toBe('final');
    expect(db.select().from(clipTranscripts).all()).toHaveLength(1);
    db.insert(localSettings).values({ key: id, value: 'saved' }).run();
    seen.push(id);
  });
  db.transaction((tx) => {
    tx.insert(segments).values(clip).run();
    tx.transaction((nested) => nested.insert(clipTranscripts).values(transcript).run());
    tx.update(drafts).set({ name: 'final' }).run();
    expect(seen).toEqual([]);
  });
  expect(seen).toEqual(['a', 'b']);
  expect(db.select().from(localSettings).all()).toHaveLength(2);
  expect(sqlite.node.isTransaction).toBe(false);
});

it('includes implicit, awaited, prepared, and RETURNING writes, skipping untouched rows', async () => {
  const { db } = fixture;
  const prepared = db.update(drafts).set({ name: 'test' }).where(eq(drafts.id, 'a')).prepare();
  prepared.run();
  await db.update(drafts).set({ name: 'next' }).where(eq(drafts.id, 'b'));
  expect(db.update(drafts).set({ name: 'all' }).returning({ id: drafts.id }).all()).toEqual([
    { id: 'a' },
    { id: 'b' },
  ]);
  db.delete(drafts).where(eq(drafts.id, 'missing')).run();
  db.insert(localSettings).values({ key: 'setting', value: 'local' }).run();
  expect(seen).toEqual(['a', 'b', 'a', 'b']);
});

it('ignores thumbnail, upload, export, and local bookkeeping updates but records history', () => {
  const { conn, db } = fixture;
  withDocumentProjection(conn, () => db.insert(segments).values(clip).run());
  db.update(segments).set({ thumbnail: 'a.jpg' }).run();
  db.transaction((tx) => {
    tx.update(drafts).set({ uploadStatus: 'uploaded', sentAt: 1, lastModified: 2 }).run();
    tx.update(drafts).set({ mergedSignature: 'abc', mergedDurationMs: 500 }).run();
    tx.update(drafts).set({ contextLabel: 'destination', voiceoverLayout: '{}' }).run();
  });
  expect(seen).toEqual([]);
  db.update(drafts).set({ undoHistory: 'changed' }).where(eq(drafts.id, 'a')).run();
  expect(seen).toEqual(['a']);
});

it('tracks transcript and narration writes including upserts, moved clips and cascades', () => {
  const { db } = fixture;
  db.insert(segments).values(clip).run();
  db.insert(clipTranscripts).values(transcript).run();
  db.insert(clipTranscripts)
    .values(transcript)
    .onConflictDoUpdate({
      target: [clipTranscripts.segmentId, clipTranscripts.model],
      set: { words: '[]' },
    })
    .run();
  db.delete(clipTranscripts).run();
  db.insert(draftTranscripts).values({ draftId: 'a', signature: 'one' }).run();
  db.update(draftTranscripts).set({ signature: 'two' }).run();
  db.delete(draftTranscripts).run();
  expect(seen).toEqual(Array(7).fill('a'));
  seen = [];
  db.insert(voiceoverTakes)
    .values({
      id: 'vo',
      draftId: 'a',
      filename: 'vo.caf',
      startMs: 0,
      durationMs: 500,
      trimStartMs: 0,
      trimEndMs: 500,
      sequence: 1,
    })
    .run();
  db.update(voiceoverTakes).set({ muted: true }).run();
  db.delete(voiceoverTakes).run();
  db.insert(clipTranscripts).values(transcript).run();
  db.update(segments).set({ draftId: 'b' }).run();
  db.delete(drafts).where(eq(drafts.id, 'b')).run();
  expect(seen).toEqual(['a', 'a', 'a', 'a', 'a', 'b', 'b']);
  expect(db.select().from(clipTranscripts).all()).toEqual([]);
});

it('rolls back touches at savepoints, at the outer boundary and on a failed writer', () => {
  const { conn, db } = fixture;
  db.transaction((tx) => {
    tx.update(drafts).set({ name: 'keep' }).where(eq(drafts.id, 'b')).run();
    expect(() =>
      tx.transaction((nested) => {
        nested.insert(segments).values(clip).run();
        nested.rollback();
      }),
    ).toThrow();
  });
  expect(seen).toEqual(['b']);
  expect(() =>
    db.transaction((tx) => {
      tx.insert(segments).values(clip).run();
      tx.rollback();
    }),
  ).toThrow();
  expect(seen).toEqual(['b']);
  const stop = installDocumentWriter(conn, () => {
    db.insert(localSettings).values({ key: 'failed', value: 'ignored' }).run();
    throw new Error('disk full');
  });
  expect(() => db.insert(segments).values(clip).run()).toThrow();
  expect(() => db.transaction((tx) => tx.insert(segments).values(clip).run())).toThrow();
  expect(db.select().from(localSettings).all()).toEqual([]);
  expect(db.select().from(segments).all()).toEqual([]);
  stop();
  db.insert(segments).values(clip).run();
  installDocumentWriter(conn, (id) => seen.push(id));
  db.delete(drafts).where(eq(drafts.id, 'b')).run();
  expect(seen).toEqual(['b', 'b']);
});

it('suppresses incoming projections without losing surrounding edits or leaking into later writes', () => {
  const { conn, db } = fixture;
  withDocumentProjection(conn, () =>
    db.transaction((tx) => tx.insert(segments).values(clip).run()),
  );
  db.transaction((tx) => {
    tx.update(drafts).set({ name: 'before' }).where(eq(drafts.id, 'b')).run();
    expect(() =>
      withDocumentProjection(conn, () => {
        withDocumentProjection(conn, () => tx.update(segments).set({ title: 'peer' }).run());
        throw new Error('interrupted');
      }),
    ).toThrow('interrupted');
    tx.update(drafts).set({ name: 'after' }).where(eq(drafts.id, 'b')).run();
  });
  conn.execSync("UPDATE drafts SET name='raw' WHERE id='a'");
  db.run(sql`UPDATE drafts SET name='local' WHERE id='b'`);
  expect(seen).toEqual(['b', 'b']);
  expect(db.select().from(segments).get()?.title).toBe('peer');
});

it('commits a portable copy after its child rows have been installed', () => {
  const { conn, db } = fixture;
  installDocumentWriter(conn, (id) => {
    expect(db.select().from(segments).get()?.draftId).toBe(id);
    seen.push(id);
  });
  commitCopy(conn, {
    draftIds: ['copy'],
    files: new Map(),
    rows: { drafts: [{ id: 'copy' }], segments: [{ ...clip, draftId: 'copy' }] },
  });
  expect(seen).toEqual(['copy']);
});
