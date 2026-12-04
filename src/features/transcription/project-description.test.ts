import { afterAll, beforeAll, beforeEach, expect, it, jest } from '@jest/globals';
import { eq } from 'drizzle-orm';
import { migrate } from 'drizzle-orm/expo-sqlite/migrator';

import migrations from '../../../drizzle/migrations';
import { db, expoDb } from '@/db/client';
import { saveClipTranscript, saveClipTranscriptFailure } from '@/db/clip-transcripts';
import { draftDescriptionQuery } from '@/db/drafts';
import { drafts, segments, voiceoverTakes } from '@/db/schema';
import { setSelectedModel } from '@/db/settings';
import { MODELS } from './models';
import { generateProjectDescription } from './project-description';

jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('expo-crypto', () => ({}));
jest.mock('@/utils/video', () => ({}));
jest.mock('@/db/secure-token', () => ({}));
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
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('PRAGMA foreign_keys = ON');
  return { expoDb: conn, db: drizzle(conn as never) };
});

const draftId = 'project';
const clipId = 'clip';
const file = 'source.mp4';
const model = MODELS[0].id;
const description = () => draftDescriptionQuery(draftId).get()?.description;
const words = (text: string) =>
  text.split(' ').map((text, i) => ({ text, t0: i * 10, t1: i * 10 + 9 }));

beforeAll(() => migrate(db, migrations));
afterAll(() => expoDb.closeSync());
beforeEach(async () => {
  db.delete(drafts).run();
  db.insert(drafts).values({ id: draftId }).run();
  db.insert(segments)
    .values({ id: clipId, draftId, order: 0, originalFilename: file, durationMs: 60_000 })
    .run();
  await setSelectedModel(model);
});

it('waits for audible narration, then uses the trimmed and corrected words even when source recognition failed', async () => {
  await saveClipTranscript(clipId, model, file, words('Speech in the background.'));
  expect(generateProjectDescription(draftId)).toBe(true);
  db.insert(voiceoverTakes)
    .values({
      id: 'narration',
      draftId,
      filename: 'take.caf',
      sequence: 1,
      durationMs: 3000,
      startMs: 0,
      trimStartMs: 100,
      trimEndMs: 3000,
    })
    .run();
  expect(generateProjectDescription(draftId)).toBe(false);
  expect(description()).toBe('Speech in the background.');

  await saveClipTranscriptFailure(clipId, model, file);
  db.update(voiceoverTakes)
    .set({
      captionEdit: JSON.stringify({
        file: 'take.caf',
        words: words('Discarded. Hello everyone! Inspect the bicycle brakes before riding.'),
      }),
    })
    .run();
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toBe('Inspect the bicycle brakes before riding.');
  expect(generateProjectDescription(draftId)).toBe(false);
  db.update(drafts).set({ voiceoverMuted: true }).run();
  expect(generateProjectDescription(draftId)).toBe(false);
  expect(description()).toBe('Inspect the bicycle brakes before riding.');
  db.update(drafts).set({ sourceAudioMuted: true }).run();
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toBeNull();
});

it('preserves generated text until speech for a newly selected model is complete', async () => {
  await saveClipTranscript(clipId, model, file, words('Known speech.'));
  expect(generateProjectDescription(draftId)).toBe(true);
  await setSelectedModel(null);
  expect(generateProjectDescription(draftId)).toBe(false);
  await setSelectedModel(MODELS[1].id);
  expect(generateProjectDescription(draftId)).toBe(false);
  await saveClipTranscriptFailure(clipId, MODELS[1].id, file);
  expect(generateProjectDescription(draftId)).toBe(false);
  expect(description()).toBe('Known speech.');
  await saveClipTranscript(clipId, MODELS[1].id, file, words('Revised speech.'));
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toBe('Revised speech.');
});

it.each(['mute', 'delete'])(
  'clears generated text after a %s leaves no audible sources with the model deselected',
  async (edit) => {
    await saveClipTranscript(clipId, model, file, words('Previously audible.'));
    expect(generateProjectDescription(draftId)).toBe(true);
    await setSelectedModel(null);
    expect(generateProjectDescription(draftId)).toBe(false);
    expect(description()).toBe('Previously audible.');

    if (edit === 'mute') db.update(drafts).set({ sourceAudioMuted: true }).run();
    else db.delete(segments).where(eq(segments.id, clipId)).run();
    expect(generateProjectDescription(draftId)).toBe(true);
    expect(description()).toBeNull();
  },
);

it('uses the recorded clip speech when narration is muted and ignores another project and a stale transcript', async () => {
  db.update(drafts).set({ voiceoverMuted: true }).run();
  db.insert(voiceoverTakes)
    .values({
      id: 'muted',
      draftId,
      filename: 'take.caf',
      sequence: 1,
      durationMs: 1000,
      startMs: 0,
      trimStartMs: 0,
      trimEndMs: 1000,
      transcriptModel: model,
      transcriptStatus: 'done',
      transcriptWords: JSON.stringify(words('Muted narration.')),
    })
    .run();
  db.insert(drafts).values({ id: 'other' }).run();
  db.insert(segments)
    .values({
      id: 'other-clip',
      draftId: 'other',
      order: 0,
      originalFilename: file,
      durationMs: 1000,
    })
    .run();
  await saveClipTranscript('other-clip', model, file, words('Another project.'));
  await saveClipTranscript(clipId, model, 'old-file.mp4', words('An obsolete version.'));
  expect(generateProjectDescription(draftId)).toBe(false);
  await saveClipTranscript(clipId, model, file, words('同步设置。 检查连接。'));
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toBe('同步设置。检查连接。');
  expect(draftDescriptionQuery('other').get()?.description).toBeNull();
});

it('leaves silence empty and preserves both a supplied description and an intentional clear', async () => {
  await saveClipTranscript(clipId, model, file, []);
  expect(generateProjectDescription(draftId)).toBe(false);
  expect(description()).toBeNull();
  await saveClipTranscript(clipId, model, file, words('Transcribed words.'));
  for (const value of ['Written in advance', '']) {
    db.update(drafts).set({ description: value }).where(eq(drafts.id, draftId)).run();
    expect(generateProjectDescription(draftId)).toBe(false);
    expect(description()).toBe(value);
  }
});

it('bounds an unpunctuated transcript at a whole word', async () => {
  await saveClipTranscript(clipId, model, file, words('sample '.repeat(40).trim()));
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toMatch(/^(sample )+sample…$/);
  expect(description()!.length).toBeLessThanOrEqual(180);
});

it('finds the recurring subject after unrelated introductory remarks', async () => {
  await saveClipTranscript(
    clipId,
    model,
    file,
    words(
      'I will move the camera closer. ' +
        'The bicycle brakes need new pads. ' +
        'Inspect the brakes for worn pads. ' +
        'You can see the wear near the wheel.',
    ),
  );
  expect(generateProjectDescription(draftId)).toBe(true);
  expect(description()).toBe('The bicycle brakes need new pads. Inspect the brakes for worn pads.');
});
