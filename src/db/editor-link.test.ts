import { beforeEach, expect, it } from '@jest/globals';
import { eq } from 'drizzle-orm';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import type { SQLiteDatabase } from 'expo-sqlite';

import { fileA } from '@/test-support/project-cut-fixture';
import { env } from '@/test-support/expo-fs-node';
import { SQLiteDatabase as TestDatabase } from '@/test-support/expo-sqlite-node';
import { db, expoDb } from './client';
import { deleteDraft } from './drafts';
import { findLinkedProject, readEditorLink, saveEditorLink, type EditorLink } from './editor-link';
import { buildProject, carryLocalTables, restoreProject } from './project';
import { drafts, EDITOR_LINK_PREFIX, localSettings } from './schema';

const link: EditorLink = {
  draftId: 'test',
  writerId: 'local-writer',
  history: ['version-1'],
  stamp: 'view-1',
  files: [[fileA, 'a.mov']],
  clips: [['a', 'beat-A']],
  takes: [['vo', 'narration']],
};
const setting = { key: 'installationId', value: 'device-1' };

beforeEach(() => {
  db.delete(localSettings).run();
  db.insert(localSettings).values(setting).run();
});

it.each([
  { draftId: '../escape' },
  { files: [['drafts/test/segments/../../private.mov', 'a.mov']] },
  { files: [['drafts/test/voiceovers/%2foutside.caf', 'mic.caf']] },
  { files: [['drafts/test/history/a.mov', 'a.mov']] },
  { files: [[fileA, '../escape.mov']] },
  { clips: [['beat', '../escape']] },
])('rejects unsafe checkpoint data %j before it can name a local file', (change) => {
  db.insert(localSettings)
    .values({ key: EDITOR_LINK_PREFIX + 'pulse', value: JSON.stringify({ ...link, ...change }) })
    .run();
  expect(() => readEditorLink('pulse')).toThrow();
});

it('commits or rolls back the checkpoint and editor rows together', () => {
  expect(readEditorLink('pulse')).toBeUndefined();
  db.transaction((tx) => {
    tx.update(drafts).set({ name: 'First' }).run();
    saveEditorLink('pulse', link);
  });
  expect(() =>
    db.transaction((tx) => {
      tx.update(drafts).set({ name: 'Second' }).run();
      saveEditorLink('pulse', {
        ...link,
        draftId: 'other',
        history: ['version-2'],
        stamp: 'view-2',
      });
      throw new Error('Interrupted');
    }),
  ).toThrow('Interrupted');
  expect(db.select().from(drafts).get()?.name).toBe('First');
  expect(readEditorLink('pulse')).toEqual(link);
  expect(findLinkedProject('other')).toBeUndefined();
  expect(findLinkedProject('test')).toBe('pulse');
});

it('isolates an unreadable checkpoint without releasing its shared draft', async () => {
  saveEditorLink('pulse', link);
  db.update(localSettings)
    .set({ value: '{' })
    .where(eq(localSettings.key, EDITOR_LINK_PREFIX + 'pulse'))
    .run();
  saveEditorLink('healthy', { ...link, draftId: 'another' });
  db.insert(drafts).values({ id: 'private' }).run();
  expect(findLinkedProject('private')).toBeUndefined();
  expect(findLinkedProject('another')).toBe('healthy');
  await deleteDraft('private');
  expect(findLinkedProject('test')).toBe('pulse');
  await expect(deleteDraft('test')).rejects.toThrow('shared Pulse');
  expect(existsSync(join(env.docDir, fileA))).toBe(true);
  expect(() => readEditorLink('pulse')).toThrow();
});

it.each([JSON.stringify(link), '{"draftId":"test","writerId":', '{"draftId":"test","left":"bad"}'])(
  'retains identifiable legacy checkpoints without blocking unrelated drafts (%s)',
  (value) => {
    db.insert(localSettings)
      .values({ key: EDITOR_LINK_PREFIX + 'pulse', value })
      .run();
    expect(findLinkedProject('test')).toBe('pulse');
    expect(findLinkedProject('tes')).toBeUndefined();
  },
);

it('does not infer a legacy link from an unrelated field or an unidentified record', () => {
  db.insert(localSettings)
    .values([
      { key: EDITOR_LINK_PREFIX + 'unknown', value: '{' },
      { key: EDITOR_LINK_PREFIX + 'damaged', value: '{"draftId":"other","writerId":"test",' },
      { key: EDITOR_LINK_PREFIX + 'former', value: JSON.stringify({ ...link, left: true }) },
    ])
    .run();
  expect(findLinkedProject('test')).toBeUndefined();
});

it('protects both rows and files until the editor leaves the shared project', async () => {
  saveEditorLink('pulse', link);
  await expect(deleteDraft('test')).rejects.toThrow('shared Pulse');
  expect(db.select().from(drafts).get()?.id).toBe('test');
  expect(existsSync(join(env.docDir, fileA))).toBe(true);
  saveEditorLink('pulse', { ...link, left: true });
  expect(findLinkedProject('test')).toBeUndefined();
  await deleteDraft('test');
  expect(db.select().from(drafts).get()).toBeUndefined();
  expect(existsSync(join(env.docDir, fileA))).toBe(false);
});

it('keeps a restored draft with the same ID independent of the live document', () => {
  saveEditorLink('pulse', link);
  const backup = buildProject(expoDb, { now: 1, byteLength: () => null });
  expect(backup.tables.local_settings).toBeUndefined();
  db.update(drafts).set({ name: 'Newer edit' }).run();
  restoreProject(expoDb, backup);
  expect(db.select().from(drafts).get()?.name).toBe('Original');
  expect(readEditorLink('pulse')).toBeUndefined();
  expect(db.select().from(localSettings).all()).toEqual([setting]);
});

it('carries preferences but neither installation’s editor checkpoints into a staged restore', () => {
  saveEditorLink('pulse', link);
  const staged = new TestDatabase(':memory:');
  try {
    staged.execSync(
      "CREATE TABLE local_settings(key text PRIMARY KEY, value text); INSERT INTO local_settings VALUES ('foreign', 'value')",
    );
    carryLocalTables(expoDb, staged as unknown as SQLiteDatabase);
    expect(staged.getAllSync('SELECT * FROM local_settings')).toEqual([setting]);
    expect(readEditorLink('pulse')).toEqual(link);
  } finally {
    staged.closeSync();
  }
});
