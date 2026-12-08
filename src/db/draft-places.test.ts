import { beforeEach, describe, expect, it, jest } from '@jest/globals';
jest.mock('expo-sqlite', () => jest.requireActual('@/test-support/expo-sqlite-node'));
jest.mock('./addition-history', () => ({
  additionHistoryBefore: () => null,
  checkpointInsertedClips: () => ({ stacks: { past: [], future: [] }, removed: [] }),
}));
jest.mock('./media-refs', () => ({ referencedMediaPaths: () => new Set<string>() }));

// The real queries against the real schema: an in-memory SQLite with every migration applied,
// behind the Expo driver so draft registration and creation use a real transaction. Files and secure-store are
// stand-ins: none of these queries touches them.
jest.mock('./client', () => {
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join } = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  const sqlite = conn.node;
  const dir = join(__dirname, '../../drizzle');
  for (const file of readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    for (const statement of readFileSync(join(dir, file), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      if (statement.trim()) sqlite.exec(statement);
    }
  }
  const db = drizzle(conn as never);
  return { db, sqlite };
});
jest.mock('@/utils/file-store', () => ({
  absolutize: (p: string) => `file:///docs/${p}`,
  copyRelFile: jest.fn(),
  deleteDraftDir: jest.fn(),
  deleteSegmentFile: jest.fn(),
  segmentFileDeletionPaths: (path: string) => [path],
  editCoverRelPath: jest.fn(),
  editedThumbRelPath: jest.fn(),
  thumbRelPath: jest.fn(),
}));
jest.mock('@/utils/video', () => ({
  coverFailed: jest.fn(),
  generateThumbnailFile: jest.fn(async () => true),
  markCoverInFlight: jest.fn(),
}));
jest.mock('./secure-token', () => ({ deleteSavedLink: jest.fn(async () => {}) }));
let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `draft-${++mockUuid}` }));

/* eslint-disable import/first -- the mocks above must be registered before these load */
import type { DatabaseSync } from 'node:sqlite';

import { hasNativeReturnForPlace } from './destinations';
import * as client from './client';
import {
  burnUploadPairing,
  createDraft,
  draftDescriptionQuery,
  draftListQuery,
  draftPlaceQuery,
  findOpenDraftForContext,
  fillDraftDescription,
  getUploadingDraftIds,
  markUploaded,
  saveProjectDetails,
  segmentsForDraft,
  setUploadDestination,
  setDraftDescription,
} from './drafts';
/* eslint-enable import/first */

const sqlite = (client as unknown as { sqlite: DatabaseSync }).sqlite;
const SERVER = 'https://vault.example.test/pulsevault';
// A key with the characters a route would have mangled: it is only ever compared, as it is.
const REF = 'ticket%3A12:a/b';
const HUDDLE = { server: SERVER, ref: REF };

/** Give a draft a clip, so it isn't an empty one about to be dropped. */
const addClip = (draftId: string) =>
  sqlite
    .prepare(
      `INSERT INTO segments (id, draft_id, sort_order, original_filename, duration_ms) VALUES (?, ?, 0, ?, 1000)`,
    )
    .run(`${draftId}-clip`, draftId, `drafts/${draftId}/segments/clip.mp4`);
const touch = (draftId: string, at: number) =>
  sqlite.prepare('UPDATE drafts SET last_modified = ? WHERE id = ?').run(at, draftId);
/** A draft recorded for `context` (or for no place), with a clip. */
async function recorded(context: typeof HUDDLE | null, name: string | null = null) {
  const id = await createDraft({ name, context });
  addClip(id);
  return id;
}

beforeEach(() => {
  sqlite.exec('DELETE FROM segments; DELETE FROM drafts; DELETE FROM upload_destinations;');
});

describe('project descriptions', () => {
  it('updates a generated description as the mix changes and preserves the library order', async () => {
    const id = await createDraft({ name: 'Status', description: '  ' });
    touch(id, 1000);
    const read = () => draftDescriptionQuery(id).get();
    expect(fillDraftDescription(id, '  ')).toBe(false);
    expect(fillDraftDescription(id, null)).toBe(false);
    expect(fillDraftDescription(id, '  From camera speech.  ')).toBe(true);
    expect(read()).toEqual({ id, description: 'From camera speech.', descriptionGenerated: true });
    expect(fillDraftDescription(id, 'From camera speech.')).toBe(false);
    expect(fillDraftDescription(id, 'New narration.')).toBe(true);
    expect(read()?.description).toBe('New narration.');
    expect(fillDraftDescription(id, null)).toBe(true);
    expect(read()).toEqual({ id, description: null, descriptionGenerated: false });
    expect(fillDraftDescription(id, 'Speech after unmuting.')).toBe(true);
    expect(
      sqlite.prepare('SELECT last_modified FROM drafts WHERE id = ?').get(id)?.last_modified,
    ).toBe(1000);

    await setDraftDescription(id, 'Speech after unmuting.');
    expect(read()?.descriptionGenerated).toBe(false);
    expect(fillDraftDescription(id, 'Later narration.')).toBe(false);
    expect(fillDraftDescription(id, null)).toBe(false);
    expect(read()?.description).toBe('Speech after unmuting.');
    expect(
      sqlite.prepare('SELECT last_modified FROM drafts WHERE id = ?').get(id)?.last_modified,
    ).toBeGreaterThan(1000);
  });

  it('keeps supplied, edited and deliberately cleared text', async () => {
    const supplied = await createDraft({ description: 'A project update.' });
    const empty = await createDraft({ name: 'Status', description: '  ' });
    expect(fillDraftDescription(supplied, 'From speech')).toBe(false);
    expect(fillDraftDescription(empty, '  From speech.  ')).toBe(true);
    await setDraftDescription(empty, ' A more precise description. ');
    expect(fillDraftDescription(empty, 'Stale speech.')).toBe(false);
    expect(draftDescriptionQuery(empty).get()?.description).toBe('A more precise description.');
    await setDraftDescription(empty, ' ');
    expect(fillDraftDescription(empty, 'Stale speech.')).toBe(false);
    expect(draftDescriptionQuery(empty).get()?.description).toBe('');
    expect(fillDraftDescription(empty, null)).toBe(false);
    expect(draftDescriptionQuery(supplied).get()?.description).toBe('A project update.');
    expect(fillDraftDescription('missing', 'Stale speech.')).toBe(false);
    await expect(setDraftDescription('missing', 'Gone')).rejects.toMatchObject({
      code: 'not_found',
    });
  });

  it('locks a standalone description during upload and resumes generation after delivery', async () => {
    const sending = await createDraft();
    await setUploadDestination(sending, { server: SERVER, artifactId: 'active' });
    expect(fillDraftDescription(sending, 'From speech.')).toBe(false);
    await expect(setDraftDescription(sending, 'Manual')).rejects.toThrow(/uploading/);
    expect(draftDescriptionQuery(sending).get()?.description).toBeNull();
    expect(await markUploaded(sending, 'active')).toBe(true);
    expect(fillDraftDescription(sending, 'From speech.')).toBe(true);
    expect(fillDraftDescription(sending, 'Later narration.')).toBe(true);
    expect(draftDescriptionQuery(sending).get()?.description).toBe('Later narration.');
  });

  it('respects active host upload locks and preserves waiting jobs when the local description changes', async () => {
    const queued = await createDraft({ createdVia: 'host' });
    sqlite
      .prepare(
        "INSERT INTO upload_jobs (draft_id, state, client_key, draft_key, merged_signature, sent_at) VALUES (?, 'queued', 'client', 'draft', 'sig', 1)",
      )
      .run(queued);
    const stateQuery = sqlite.prepare('SELECT state FROM upload_jobs WHERE draft_id = ?');
    const setState = sqlite.prepare('UPDATE upload_jobs SET state = ? WHERE draft_id = ?');
    for (const state of ['queued', 'needs_credentials', 'failed']) {
      setState.run(state, queued);
      expect(fillDraftDescription(queued, `Speech while ${state}.`)).toBe(true);
      expect(stateQuery.get(queued)).toEqual({ state });
    }
    for (const state of ['preparing', 'uploading', 'delivering']) {
      setState.run(state, queued);
      expect(fillDraftDescription(queued, 'Locked')).toBe(false);
      await expect(setDraftDescription(queued, 'Manual')).rejects.toMatchObject({
        code: 'draft.locked',
      });
      expect(stateQuery.get(queued)).toEqual({ state });
      expect(draftDescriptionQuery(queued).get()?.description).toBe('Speech while failed.');
    }
    setState.run('queued', queued);
    await setDraftDescription(queued, 'Manual');
    expect(stateQuery.get(queued)).toEqual({ state: 'queued' });
    expect(draftDescriptionQuery(queued).get()?.description).toBe('Manual');
  });
});

describe('saving project details', () => {
  it('saves titles by beat ID and keeps an untouched description following the narration', async () => {
    const id = await recorded(null, 'Original');
    const first = `${id}-clip`;
    const second = `${id}-second`;
    sqlite
      .prepare(
        'INSERT INTO segments (id, draft_id, sort_order, original_filename, duration_ms) VALUES (?, ?, 1, ?, 1000)',
      )
      .run(second, id, `drafts/${id}/segments/second.mp4`);
    fillDraftDescription(id, 'From narration.');
    await saveProjectDetails(id, {
      name: 'Weekend trip',
      beatTitles: [
        { segmentId: second, title: '橋 crossing' },
        { segmentId: first, title: 'Arrival' },
      ],
    });
    expect(sqlite.prepare('SELECT name FROM drafts WHERE id = ?').get(id)?.name).toBe(
      'Weekend trip',
    );
    expect((await segmentsForDraft(id)).map((beat) => beat.title)).toEqual([
      'Arrival',
      '橋 crossing',
    ]);
    expect(draftDescriptionQuery(id).get()).toMatchObject({
      description: 'From narration.',
      descriptionGenerated: true,
    });
    expect(fillDraftDescription(id, 'Revised narration.')).toBe(true);

    await saveProjectDetails(id, {
      name: null,
      description: 'Handwritten description.',
      beatTitles: [{ segmentId: first, title: '' }],
    });
    expect(sqlite.prepare('SELECT name FROM drafts WHERE id = ?').get(id)?.name).toBeNull();
    expect((await segmentsForDraft(id)).map((beat) => beat.title)).toEqual([null, '橋 crossing']);
    expect(draftDescriptionQuery(id).get()).toMatchObject({
      description: 'Handwritten description.',
      descriptionGenerated: false,
    });
    expect(fillDraftDescription(id, 'Later narration.')).toBe(false);
  });

  it('leaves the project timestamp alone when the submitted values already match', async () => {
    const id = await recorded(null, 'Trail');
    await setDraftDescription(id, 'Authored.');
    touch(id, 1234);
    await saveProjectDetails(id, {});
    await saveProjectDetails(id, {
      name: 'Trail',
      description: 'Authored.',
      beatTitles: [{ segmentId: `${id}-clip`, title: '' }],
    });
    expect(
      sqlite.prepare('SELECT last_modified FROM drafts WHERE id = ?').get(id)?.last_modified,
    ).toBe(1234);
  });
});

describe('findOpenDraftForContext', () => {
  it('finds the unsent draft recorded for the place, by its key exactly as it was read', async () => {
    const draft = await recorded(HUDDLE);
    expect(await findOpenDraftForContext(HUDDLE)).toBe(draft);
    // A key that only looks the same once decoded is another place.
    expect(await findOpenDraftForContext({ server: SERVER, ref: 'ticket:12:a/b' })).toBeNull();
    expect(await findOpenDraftForContext({ server: 'https://other.test', ref: REF })).toBeNull();
  });

  it('never finds a draft recorded for no place', async () => {
    await recorded(null);
    expect(await findOpenDraftForContext(HUDDLE)).toBeNull();
  });

  it('is the newest of the place’s unsent drafts', async () => {
    const older = await recorded(HUDDLE);
    const newer = await recorded(HUDDLE);
    touch(older, 1000);
    touch(newer, 2000);
    expect(await findOpenDraftForContext(HUDDLE)).toBe(newer);
    touch(older, 3000);
    expect(await findOpenDraftForContext(HUDDLE)).toBe(older);
  });

  it('passes over an empty draft, which the recorder that made it is about to drop', async () => {
    await createDraft({ context: HUDDLE });
    expect(await findOpenDraftForContext(HUDDLE)).toBeNull();
  });

  it('passes over a draft while it uploads and once it is uploaded', async () => {
    const draft = await recorded(HUDDLE);
    await setUploadDestination(draft, { server: SERVER, artifactId: 'art-1' });
    expect(await findOpenDraftForContext(HUDDLE)).toBeNull();

    expect(await markUploaded(draft, 'art-1')).toBe(true);
    expect(await findOpenDraftForContext(HUDDLE)).toBeNull();
  });

  it('comes back to the same draft after its upload failed or was cancelled', async () => {
    const draft = await recorded(HUDDLE, 'Huddle update');
    await setUploadDestination(draft, { server: SERVER, artifactId: 'art-1' });
    // The upload fails: the draft is unpaired, and keeps its place and its name.
    expect(await burnUploadPairing(draft, 'art-1')).toBe(true);

    expect(await findOpenDraftForContext(HUDDLE)).toBe(draft);
    expect(await draftPlaceQuery(draft)).toEqual([
      {
        server: SERVER,
        ref: REF,
        name: 'Huddle update',
        uploadStatus: null,
        nativeReturnUrl: null,
        uploadedToOwnPlace: false,
      },
    ]);
  });
});

describe('a project’s native return registration', () => {
  const branch = 'timehuddle-dev-work-aabbccddee://open/app/tickets/42?team=one';
  const release = 'timehuddle://open/app/tickets/42?team=one';
  const pending = (url: string, context = HUDDLE) =>
    sqlite
      .prepare(
        `INSERT INTO upload_destinations (id,server,ref,artifact_id,native_return_url)
      VALUES ('link',?,?,'art',?) ON CONFLICT(id) DO UPDATE SET native_return_url=excluded.native_return_url`,
      )
      .run(context.server, context.ref, url);

  it('moves the confirmed callback to one project, including after renewal or a failed upload', async () => {
    pending(branch);
    expect(await hasNativeReturnForPlace(SERVER, REF)).toBe(true);
    expect(await hasNativeReturnForPlace(SERVER, 'other')).toBe(false);
    expect(await hasNativeReturnForPlace('https://other.test', REF)).toBe(false);
    const id = await recorded(HUDDLE);
    expect(sqlite.prepare('SELECT native_return_url FROM upload_destinations').get()).toEqual({
      native_return_url: null,
    });
    pending(release);
    expect(await findOpenDraftForContext(HUDDLE)).toBe(id);
    expect((await draftPlaceQuery(id))[0].nativeReturnUrl).toBe(branch);
    await setUploadDestination(id, { server: SERVER, ref: REF, artifactId: 'failed' });
    await burnUploadPairing(id, 'failed');
    expect((await draftPlaceQuery(id))[0]).toMatchObject({
      nativeReturnUrl: branch,
      uploadedToOwnPlace: false,
    });
    expect(await hasNativeReturnForPlace(SERVER, REF)).toBe(true);
    expect(await hasNativeReturnForPlace(SERVER, 'other')).toBe(false);
    const fresh = await recorded(HUDDLE);
    expect((await draftPlaceQuery(fresh))[0].nativeReturnUrl).toBeNull();
  });

  it('registers a matching legacy project only when reopened and delivered to its own place', async () => {
    const legacy = await recorded(HUDDLE);
    const other = await recorded({ server: SERVER, ref: 'other' });
    pending(branch);
    expect(await findOpenDraftForContext(HUDDLE)).toBe(legacy);
    expect((await draftPlaceQuery(other))[0].nativeReturnUrl).toBeNull();
    for (const destination of [
      { server: 'https://other.test', ref: REF },
      { server: SERVER, ref: 'other' },
      { server: SERVER, ref: null },
      HUDDLE,
    ]) {
      await setUploadDestination(legacy, { ...destination, artifactId: 'video' });
      expect((await draftPlaceQuery(legacy))[0].uploadedToOwnPlace).toBe(false);
      await markUploaded(legacy, 'video');
      expect((await draftPlaceQuery(legacy))[0]).toMatchObject({
        nativeReturnUrl: branch,
        uploadedToOwnPlace: destination === HUDDLE,
      });
    }
    expect(await hasNativeReturnForPlace(SERVER, REF)).toBe(false);
  });
});

describe('draftPlaceQuery', () => {
  it('says the draft’s place, name and upload state', async () => {
    const draft = await recorded(HUDDLE, 'Huddle update');
    expect(await draftPlaceQuery(draft)).toEqual([
      {
        server: SERVER,
        ref: REF,
        name: 'Huddle update',
        uploadStatus: null,
        nativeReturnUrl: null,
        uploadedToOwnPlace: false,
      },
    ]);
    await setUploadDestination(draft, { server: SERVER, artifactId: 'art-1' });
    expect((await draftPlaceQuery(draft))[0].uploadStatus).toBe('uploading');
  });

  it('has no place for a draft recorded for none, and no row for a draft that is gone', async () => {
    const plain = await recorded(null);
    expect(await draftPlaceQuery(plain)).toEqual([
      {
        server: null,
        ref: null,
        name: null,
        uploadStatus: null,
        nativeReturnUrl: null,
        uploadedToOwnPlace: false,
      },
    ]);
    expect(await draftPlaceQuery('no-such-draft')).toEqual([]);
  });
});

describe('draftListQuery', () => {
  it('lists each draft with the place it was recorded for', async () => {
    const forPlace = await recorded(HUDDLE);
    const plain = await recorded(null, 'My video');
    touch(forPlace, 2000);
    touch(plain, 1000);

    expect(await draftListQuery).toMatchObject([
      { id: forPlace, name: null, contextServer: SERVER, contextRef: REF, segmentCount: 1 },
      { id: plain, name: 'My video', contextServer: null, contextRef: null, segmentCount: 1 },
    ]);
  });
});

describe('getUploadingDraftIds', () => {
  it('is the drafts a killed app left uploading, whatever they were recorded for', async () => {
    const forPlace = await recorded(HUDDLE);
    const plain = await recorded(null);
    const idle = await recorded(HUDDLE);
    await setUploadDestination(forPlace, { server: SERVER, artifactId: 'art-1' });
    await setUploadDestination(plain, { server: SERVER, artifactId: 'art-2' });

    expect((await getUploadingDraftIds()).sort()).toEqual([forPlace, plain].sort());
    expect(await getUploadingDraftIds()).not.toContain(idle);
  });
});
