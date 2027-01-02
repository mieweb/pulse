import { followSamples, makeFollowTrack, sliceFollowTrack } from '@/core/media/callout-follow';
import { afterAll, afterEach, describe, expect, it, jest } from '@jest/globals';
import { existsSync, mkdirSync, mkdtempSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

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
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('PRAGMA foreign_keys = ON');
  const dir = join(__dirname, '../../../drizzle');
  for (const file of readdirSync(dir)
    .filter((name) => /^\d{4}_.*\.sql$/.test(name))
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
  __esModule: true,
  generateThumbnailFile: async () => false,
  extendStillVideo: jest.fn(),
}));
jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: () => {} }));
jest.mock('@/db/secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `undo-draft-${++n}` };
});

/* eslint-disable import/first -- Register native stand-ins before loading the real persistence. */
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { isMediaHeld } from '@/core/media-holds';
import { evaluateCut } from '@/core/tutor';
import { expectClipsAdded, takeClipsAdded } from '@/core/clip-anchor';
import { clearUndoAdditionBatch, markUndoAdditionBatch } from '@/core/undo-additions';
import { trackDraftWrite, writeEdit, writeOrder } from '@/features/editor/draft-writes';
import type { Present, SnapshotDiff } from '@/features/editor/editor-history';
import {
  HISTORY_MAX_JSON_BYTES,
  HISTORY_MAX_MEDIA_BYTES,
  HISTORY_MAX_STEPS,
  parsePersistedHistory,
} from '@/db/persisted-history';
import { env } from '@/test-support/expo-fs-node';
import { dropBakedEdits } from '@/db/baked-edits-migration';
import { setCaptionEdits, setCaptionY } from '@/db/captions';
import { adoptMergedCaptionEdit } from '@/db/transcripts';
import { editCallout, getBurnCaptions, loadCallouts, setBurnCaptions } from '@/db/callouts';
import { db, expoDb } from '@/db/client';
import { savePictureLayout } from '@/core/media/voiceover-layout';
import {
  readTitleCard,
  readTitleCardPreview,
  resolveTitleCard,
  titleCardCutKey,
  titleCardQuery,
  titleCardStatusQuery,
} from '@/db/title-card';
import { sampleCard } from '@/test-support/title-card-fixture';
import { segments } from '@/db/schema';
import {
  addSegment,
  createDraft,
  cutTranscriptRanges,
  deleteSegment,
  segmentsForDraft,
} from '@/db/drafts';
import * as draftFunctions from '@/db/drafts';
import * as fileStore from '@/utils/file-store';
import * as video from '@/utils/video';
import { makeExportOverlays } from '@/features/export/export-overlays';
import { canonicalEdit, renderKey, segmentSignature } from '@/utils/segment-window';
import { composeCaptions } from '@/features/transcription/compose';
import { runRecorderHistory } from '@/features/recorder/recorder-history';
import { dropHeldFiles } from '@/db/held-files';
import { referencedMediaPaths } from '@/db/media-refs';
import { historyCheckpoint } from '@/db/undo-history';
import {
  canProjectEditor,
  checkpointEditorProjection,
  editorProjectionBaseline,
  deleteTimelineClip,
  editorUndoSession,
  hasRetainedUndo,
  saveTitleCard,
  restoreDeletedBeat,
} from './persistent-editor-history';
import { addVoiceoverTake, rememberVoiceoverLayout } from '@/db/voiceovers';
/* eslint-enable import/first */

const root = mkdtempSync(join(tmpdir(), 'pulse-persistent-undo-'));
Object.assign(env, { docDir: join(root, 'Documents'), cacheDir: join(root, 'Caches') });
mkdirSync(env.docDir, { recursive: true });
mkdirSync(env.cacheDir, { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const conn = expoDb as unknown as {
  execSync: (sql: string) => void;
  runSync: (sql: string, ...params: unknown[]) => unknown;
  getAllSync: <T>(sql: string, ...params: unknown[]) => T[];
  getFirstSync: <T>(sql: string, ...params: unknown[]) => T | null;
};
const speedEdit = JSON.stringify({
  startMs: 0,
  endMs: 1000,
  rotation: 0,
  flipped: false,
  crop: null,
  muted: false,
  speed: 2,
});
const saved = (draftId: string) =>
  parsePersistedHistory(
    conn.getFirstSync<{ value: string | null }>(
      'SELECT undo_history AS value FROM drafts WHERE id = ?',
      draftId,
    )?.value,
    draftId,
  );
const clipRows = (draftId: string) =>
  conn.getAllSync<{
    id: string;
    editState: string | null;
    captionEdit: string | null;
  }>(
    'SELECT id, edit_state AS editState, caption_edit AS captionEdit FROM segments WHERE draft_id = ? ORDER BY sort_order',
    draftId,
  );
function present(draftId: string): Present {
  const rows = clipRows(draftId);
  return {
    clips: rows.map((row) => ({ id: row.id, editKey: row.editState })),
    captions: new Map(rows.map((row) => [row.id, row.captionEdit])),
    captionY:
      conn.getFirstSync<{ value: number | null }>(
        'SELECT caption_y AS value FROM drafts WHERE id = ?',
        draftId,
      )?.value ?? null,
  };
}
function apply(draftId: string, diff: SnapshotDiff) {
  for (const [id, value] of diff.edits) writeEdit(id, value, draftId);
  if (diff.order) writeOrder(diff.order, draftId);
  if (diff.captions.size) void trackDraftWrite(draftId, setCaptionEdits(diff.captions));
  if (diff.captionY !== undefined)
    void trackDraftWrite(draftId, setCaptionY(draftId, diff.captionY));
}
function file(draftId: string, id: string) {
  const relative = `drafts/${draftId}/segments/${id}.mp4`;
  const absolute = join(env.docDir, relative);
  mkdirSync(dirname(absolute), { recursive: true });
  writeFileSync(absolute, id);
  return { relative, absolute };
}
async function add(draftId: string, suffix: string) {
  const id = `${draftId}-${suffix}`;
  const media = file(draftId, id);
  await addSegment(draftId, { id, originalFilename: media.relative, durationMs: 1000 });
  return { id, ...media };
}
const closeCallbacks = new Set<() => void>();
function open(draftId: string) {
  const session = editorUndoSession(draftId);
  const failed = jest.fn();
  const close = session.open(failed);
  closeCallbacks.add(close);
  return {
    session,
    store: session.store,
    failed,
    close: async () => {
      closeCallbacks.delete(close);
      close();
      await waitForUndoHistory();
      await Promise.resolve();
    },
  };
}
afterEach(async () => {
  jest.restoreAllMocks();
  conn.execSync('DROP TRIGGER IF EXISTS reject_undo_checkpoint');
  for (const close of closeCallbacks) close();
  closeCallbacks.clear();
  await waitForUndoHistory();
});

describe('title card history', () => {
  it('refuses a stale frame when a peer reorders clips with the same duration', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const cutKey = titleCardCutKey(await segmentsForDraft(id));
    const frame = { kind: 'frame' as const, timeMs: 300 };
    const layout = { starts: [0, 1000], totalMs: 2000 };
    await saveTitleCard(id, frame, layout, cutKey);
    await draftFunctions.reorderSegments([b.id, a.id]);
    await expect(saveTitleCard(id, frame, layout, cutKey)).rejects.toThrow('cut changed');
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1300 });
    await saveTitleCard(id, null, layout, cutKey);
    expect(await readTitleCard(id)).toBeNull();
    expect(await readTitleCardPreview(id)).toBeNull();
    expect((await draftFunctions.draftListQuery).find((row) => row.id === id)?.hasTitleCard).toBe(
      false,
    );
  });

  it('preserves the source moment through native slot truncation and restoring normal speed', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    conn.runSync('UPDATE segments SET duration_ms = 2100 WHERE id = ?', a.id);
    await draftFunctions.setEditState(
      a.id,
      JSON.stringify({ ...JSON.parse(speedEdit), endMs: 1033, speed: 4 }),
    );
    await saveTitleCard(
      id,
      { kind: 'frame', timeMs: 166.667 },
      { starts: [0], totalMs: 258, frameMs: [1000 / 30] },
    );
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      timeMs: 666.668,
      segment: { id: a.id },
    });
    await draftFunctions.resetEdit(a.id);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 666.668 });
  });

  it('keeps the snapped first frame after reorder until a trim removes it', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const trim = (startMs: number) =>
      draftFunctions.setEditState(
        a.id,
        JSON.stringify({ ...JSON.parse(speedEdit), startMs, speed: 1 }),
      );
    await trim(110);
    await saveTitleCard(
      id,
      { kind: 'frame', timeMs: 0 },
      { starts: [0, 900], totalMs: 1900, frameMs: [1000 / 30, 1000 / 30] },
    );
    const preview = { kind: 'frame', segment: { id: a.id }, timeMs: 100 };
    expect(await readTitleCardPreview(id)).toMatchObject(preview);
    await draftFunctions.reorderSegments([b.id, a.id]);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1000 });
    expect(await readTitleCardPreview(id)).toMatchObject(preview);

    await trim(140);
    expect(await readTitleCard(id)).toEqual({ kind: 'cut' });
    expect(await readTitleCardPreview(id)).toBeNull();
  });

  it('honors the snapped trim origin and the latest measured slots for a frame-only draft', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    await draftFunctions.setEditState(
      a.id,
      JSON.stringify({ ...JSON.parse(speedEdit), startMs: 110, speed: 1 }),
    );
    await saveTitleCard(
      id,
      { kind: 'frame', timeMs: 100 },
      { starts: [0, 900], totalMs: 1900, frameMs: [1000 / 30, 1000 / 30] },
    );
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      segment: { id: a.id },
      timeMs: 200,
    });
    await draftFunctions.reorderSegments([b.id, a.id]);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1100 });
    const rows = await segmentsForDraft(id);
    rememberVoiceoverLayout(
      id,
      savePictureLayout(rows, { starts: [0, 980], totalMs: 1880, frameMs: [1000 / 30, 1000 / 30] }),
    );
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1080 });
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      segment: { id: a.id },
      timeMs: 200,
    });
  });

  it('keeps the source moment through reorder, speed, split, deletion and Undo across reopen', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const initial = open(id);
    await saveTitleCard(id, { kind: 'frame', timeMs: 1750 });
    expect(initial.store.getState().past.at(-1)?.kind).toBe('titleCard');
    await initial.close();
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1750 });
    const active = open(id);
    const replay = async (direction: 'undo' | 'redo') => {
      active.store[direction](present(id), (diff) => apply(id, diff));
      await waitForUndoHistory();
      expect(active.failed).not.toHaveBeenCalled();
    };
    await replay('undo');
    expect(await readTitleCard(id)).toBeNull();
    await replay('redo');
    await draftFunctions.reorderSegments([b.id, a.id]);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 750 });
    await draftFunctions.setEditState(b.id, speedEdit);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 375 });
    const [row] = await segmentsForDraft(id);
    await draftFunctions.splitSegment(id, {
      before: b.id,
      split: { sourceMs: 500, offsetMs: 250, rightId: id + '-right', sourceKey: renderKey(row) },
    });
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 375 });
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      timeMs: 750,
      segment: { id: id + '-right' },
    });
    await deleteTimelineClip(id, id + '-right');
    expect(await readTitleCard(id)).toEqual({ kind: 'cut' });
    expect(await readTitleCardPreview(id)).toBeNull();
    await replay('undo');
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 375 });
    await saveTitleCard(id, null);
    expect(await readTitleCard(id)).toBeNull();
    await replay('undo');
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 375 });
    await active.close();
  });

  it('keeps a title frame on the cropped copy of a split beat through reorder and Undo', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const [row] = await segmentsForDraft(id);
    const rightId = id + '-right';
    await draftFunctions.splitSegment(id, {
      before: a.id,
      split: { sourceMs: 500, offsetMs: 500, rightId, sourceKey: renderKey(row) },
    });
    const clipboard = await draftFunctions.copyBeat(id, rightId);
    const [copyId] = await clipboard.paste({ at: 'end' });
    clipboard.dispose();
    const copy = (await segmentsForDraft(id))[2];
    const editState = JSON.stringify({
      ...JSON.parse(copy.editState!),
      crop: { x: 0, y: 0, w: 0.75, h: 1 },
    });
    await draftFunctions.setEditState(copyId, editState);
    const preview = { kind: 'frame', timeMs: 750, segment: { id: copyId, editState } };
    await saveTitleCard(id, { kind: 'frame', timeMs: 1250 });
    expect(await readTitleCardPreview(id)).toMatchObject(preview);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 1250 });
    await draftFunctions.reorderSegments([copyId, a.id, rightId]);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 250 });

    const initial = open(id);
    await deleteTimelineClip(id, copyId);
    await initial.close();
    expect(await readTitleCard(id)).toEqual({ kind: 'cut' });
    const reopened = open(id);
    reopened.store.undo(present(id), (diff) => apply(id, diff));
    await reopened.close();
    expect(await readTitleCardPreview(id)).toMatchObject(preview);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 250 });
  });

  it('keeps the selected frame inside the clip after a speed change at a fractional boundary', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    await add(id, 'b');
    await saveTitleCard(id, { kind: 'frame', timeMs: 999 });
    await draftFunctions.setEditState(a.id, speedEdit);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 499 });
    await saveTitleCard(id, { kind: 'frame', timeMs: 500 });
    const raw = titleCardQuery(id).get()!.titleCard;
    const layout = { starts: [0, 500.333], totalMs: 1501 };
    expect(resolveTitleCard(raw, await segmentsForDraft(id), layout)).toEqual({
      kind: 'frame',
      timeMs: 501,
    });
  });

  it('keeps the final source frame when slow motion truncates the slot, until a trim removes it', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    await add(id, 'b');
    const frameMs = [1000 / 30, 1000 / 30];
    await saveTitleCard(
      id,
      { kind: 'frame', timeMs: 999.8 },
      {
        starts: [0, 1000],
        totalMs: 2000,
        frameMs,
      },
    );
    const slow = { ...JSON.parse(speedEdit), speed: 0.75 };
    await draftFunctions.setEditState(a.id, JSON.stringify(slow));
    const expected = { kind: 'frame', timeMs: 1332 };
    expect(await readTitleCard(id)).toEqual(expected);
    rememberVoiceoverLayout(
      id,
      savePictureLayout(await segmentsForDraft(id), {
        starts: [0, 1333],
        totalMs: 2333,
        frameMs,
      }),
    );
    expect(await readTitleCard(id)).toEqual(expected);
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      segment: { id: a.id },
      timeMs: 999.8,
    });
    await draftFunctions.setEditState(a.id, JSON.stringify({ ...slow, endMs: 967 }));
    expect(await readTitleCard(id)).toEqual({ kind: 'cut' });
    expect(await readTitleCardPreview(id)).toBeNull();
  });

  it('preserves a fractional video timestamp until the native thumbnail request', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    conn.runSync('UPDATE segments SET duration_ms = 7000 WHERE id = ?', a.id);
    const frame = { kind: 'frame' as const, timeMs: 4966.666 };
    await saveTitleCard(id, frame, { starts: [0], totalMs: 7000 });
    expect(await readTitleCard(id)).toEqual(frame);
  });

  it('distinguishes a measured slot boundary, a trimmed frame, and a removed hold', async () => {
    const id = await createDraft();
    await add(id, 'a');
    const b = await add(id, 'b');
    await saveTitleCard(id, { kind: 'frame', timeMs: 980 }, { starts: [0, 980], totalMs: 1980 });
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 980 });
    const rows = await segmentsForDraft(id);
    const raw = titleCardQuery(id).get()!.titleCard;
    expect(
      resolveTitleCard(raw, [
        { ...rows[1], editState: JSON.stringify({ ...JSON.parse(speedEdit), startMs: 100 }) },
      ]),
    ).toEqual({ kind: 'cut' });
    conn.runSync('UPDATE segments SET hold_end_ms = 500 WHERE id = ?', b.id);
    await saveTitleCard(id, { kind: 'frame', timeMs: 2250 });
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 2250 });
    expect(await readTitleCardPreview(id)).toMatchObject({
      kind: 'frame',
      segment: { id: b.id },
      timeMs: expect.closeTo(966.667, 2),
    });
    conn.runSync('UPDATE segments SET hold_end_ms = NULL WHERE id = ?', b.id);
    expect(await readTitleCard(id)).toEqual({ kind: 'cut' });
  });

  it('keeps the imported JPEG across replacement and Undo but omits its bytes from the live editor query', async () => {
    const id = await createDraft();
    await add(id, 'a');
    expect(titleCardStatusQuery(id).get()).toEqual({ frame: null, image: false });
    const image = { kind: 'image' as const, jpegBase64: sampleCard.toString('base64') };
    await saveTitleCard(id, image);
    expect(titleCardStatusQuery(id).get()).toEqual({ frame: null, image: true });
    const row = (await draftFunctions.draftListQuery).find((draft) => draft.id === id);
    expect(row?.hasTitleCard).toBe(true);
    expect(JSON.stringify(row)).not.toContain(image.jpegBase64);
    expect(await readTitleCardPreview(id)).toEqual(image);
    await saveTitleCard(id, { kind: 'frame', timeMs: 520 });
    expect(titleCardStatusQuery(id).get()).toEqual({
      frame: titleCardQuery(id).get()!.titleCard,
      image: false,
    });
    await waitForUndoHistory();
    const active = open(id);
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(await readTitleCard(id)).toEqual(image);
  });

  it('keeps the saved frame, Undo and a waiting Send on invalid or unchanged input', async () => {
    const id = await createDraft();
    await add(id, 'a');
    await saveTitleCard(id, { kind: 'frame', timeMs: 250 });
    await waitForUndoHistory();
    const prior = saved(id);
    conn.runSync(
      "INSERT INTO upload_jobs (draft_id, state, client_key, draft_key, merged_signature, sent_at) VALUES (?, 'queued', 'card-client', 'draft', 'sig', 1)",
      id,
    );
    await saveTitleCard(id, { kind: 'frame', timeMs: 250 });
    await expect(
      saveTitleCard(id, { kind: 'image', jpegBase64: 'bm90IGFuIGltYWdl' }),
    ).rejects.toThrow('title card');
    expect(conn.getFirstSync('SELECT state FROM upload_jobs WHERE draft_id = ?', id)).toEqual({
      state: 'queued',
    });
    conn.runSync("UPDATE upload_jobs SET state = 'uploading' WHERE draft_id = ?", id);
    await expect(saveTitleCard(id, null)).rejects.toMatchObject({ code: 'draft.locked' });
    await waitForUndoHistory();
    expect(saved(id)).toEqual(prior);
    expect(await readTitleCard(id)).toEqual({ kind: 'frame', timeMs: 250 });
  });
});

describe('remote editor projection', () => {
  function project(draftId: string, replace: () => void, restoredClipId?: string) {
    const publish = db.transaction((tx) => {
      const before = editorProjectionBaseline(draftId);
      replace();
      return checkpointEditorProjection(tx, draftId, before, restoredClipId);
    });
    publish();
  }

  function reorder(draftId: string, ids: string[]) {
    conn.runSync('UPDATE segments SET sort_order = -sort_order - 1 WHERE draft_id = ?', draftId);
    ids.forEach((id, i) => conn.runSync('UPDATE segments SET sort_order = ? WHERE id = ?', i, id));
  }

  it('drops stale title card Undo after a peer clears the selection', async () => {
    const id = await createDraft();
    const clip = await add(id, 'a');
    const active = open(id);
    await saveTitleCard(id, { kind: 'frame', timeMs: 250 });
    await waitForUndoHistory();
    project(id, () => conn.runSync('UPDATE drafts SET title_card = NULL WHERE id = ?', id));
    expect(active.store.getState().past).toEqual([{ kind: 'added', ids: [clip.id], taken: null }]);
    await active.close();
    expect(saved(id)?.past).toHaveLength(1);
    expect(await readTitleCard(id)).toBeNull();
  });

  async function makeCut(kind: 'split' | 'compound cut') {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const c = await add(id, 'c');
    const originals = await segmentsForDraft(id);
    if (kind === 'split')
      await draftFunctions.splitSegment(id, {
        before: a.id,
        split: {
          sourceMs: 500,
          offsetMs: 500,
          rightId: id + '-right',
          sourceKey: renderKey(originals[0]),
        },
      });
    else
      await cutTranscriptRanges(
        id,
        originals.slice(0, 2).map((row) => ({
          clipId: row.id,
          sourceKey: renderKey(row),
          captionKey: row.captionEdit,
          fps: 30,
          ranges: row.id === b.id ? [{ startMs: 0, endMs: 1000 }] : [{ startMs: 400, endMs: 600 }],
        })),
      );
    await waitForUndoHistory();
    const applied = clipRows(id).map((row) => row.id);
    return { id, a, b, c, applied };
  }

  it('keeps a split and older Undo steps when Restore renumbers its pieces', async () => {
    const id = await createDraft();
    await add(id, 'interview');
    await add(id, 'opening');
    const [interview, opening] = await segmentsForDraft(id);
    await deleteTimelineClip(id, interview.id);
    const rightId = id + '-right';
    await draftFunctions.splitSegment(id, {
      before: opening.id,
      split: { sourceMs: 500, offsetMs: 500, rightId, sourceKey: renderKey(opening) },
    });
    await waitForUndoHistory();
    const before = saved(id)!.past;
    project(
      id,
      () => {
        reorder(id, [interview.id, opening.id, rightId]);
        db.insert(segments).values(interview).run();
      },
      interview.id,
    );
    expect(saved(id)?.past).toEqual([
      ...before,
      { kind: 'added', ids: [interview.id], taken: null },
    ]);
    const active = open(id);
    for (const expected of [[opening.id, rightId], [opening.id], [interview.id, opening.id]]) {
      active.store.undo(present(id), (diff) => apply(id, diff));
      await waitForUndoHistory();
      expect(clipRows(id).map((row) => row.id)).toEqual(expected);
    }
    expect(active.failed).not.toHaveBeenCalled();
  });

  it('stops at a split when a peer actually reorders the remaining beats', async () => {
    const { id, applied } = await makeCut('split');
    const moved = [applied[0], applied[1], applied[3], applied[2]];
    project(id, () => reorder(id, moved));
    expect(saved(id)).toBeNull();
    expect(clipRows(id).map((row) => row.id)).toEqual(moved);
  });

  it.each(['split', 'compound cut'] as const)(
    'retains a %s and older steps across a peer rename and a peer edit on an unrelated beat',
    async (kind) => {
      const { id, a, b, c, applied } = await makeCut(kind);
      const active = open(id);
      await waitForUndoHistory();
      project(id, () =>
        conn.runSync('UPDATE segments SET title = ? WHERE id = ?', 'Closing', c.id),
      );
      expect(saved(id)?.past).toHaveLength(4);
      active.store.undo(present(id), (diff) => apply(id, diff));
      await active.close();
      expect(await segmentsForDraft(id)).toMatchObject([
        { id: a.id },
        { id: b.id },
        { id: c.id, title: 'Closing' },
      ]);
      // A second projection arrives while the cut is dormant on disk.
      project(id, () =>
        conn.runSync(
          'UPDATE segments SET edit_state = ?, edited_duration_ms = 500 WHERE id = ?',
          speedEdit,
          c.id,
        ),
      );
      expect(saved(id)?.future).toHaveLength(1);
      const reopened = open(id);
      reopened.store.redo(present(id), (diff) => apply(id, diff));
      await reopened.close();
      expect(clipRows(id).map((row) => row.id)).toEqual(applied);
      expect((await segmentsForDraft(id)).at(-1)).toMatchObject({
        id: c.id,
        title: 'Closing',
        editState: speedEdit,
      });
      expect(saved(id)?.past[0]).toMatchObject({ kind: 'added', ids: [a.id] });
    },
  );

  it.each(['split', 'compound cut'] as const)(
    'stops before a %s if a peer renames a generated piece',
    async (kind) => {
      const { id, applied } = await makeCut(kind);
      project(id, () =>
        conn.runSync('UPDATE segments SET title = ? WHERE id = ?', 'Peer title', applied[1]),
      );
      expect(saved(id)).toBeNull();
      expect((await segmentsForDraft(id))[1].title).toBe('Peer title');
    },
  );

  it('prevents a compound Redo replacing a peer-edited original that the cut fully removes', async () => {
    const { id, b } = await makeCut('compound cut');
    const active = open(id);
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(saved(id)?.future).toHaveLength(1);
    project(id, () =>
      conn.runSync(
        'UPDATE segments SET edit_state = ?, edited_duration_ms = 500 WHERE id = ?',
        speedEdit,
        b.id,
      ),
    );
    expect(saved(id)?.future).toEqual([]);
    expect(clipRows(id)[1]).toMatchObject({ id: b.id, editState: speedEdit });
  });

  it.each([
    ['one place', 'bacd', 'badc', 'abdc'],
    ['across another move', 'acbde', 'eacbd', 'eabcd'],
    ['to the end', 'acbde', 'cbdea', 'bcdea'],
  ])(
    'preserves an independent Undo and Redo when a collaborator moves a beat %s',
    async (_, local, remote, undone) => {
      const id = await createDraft();
      const ids = (order: string) => [...order].map((suffix) => `${id}-${suffix}`);
      for (const suffix of [...local].sort()) await add(id, suffix);
      const active = open(id);
      active.store.record(present(id), null);
      writeOrder(ids(local), id);
      await waitForUndoHistory();
      project(id, () => reorder(id, ids(remote)));
      active.store.undo(present(id), (diff) => apply(id, diff));
      await active.close();
      expect(clipRows(id).map((row) => row.id)).toEqual(ids(undone));
      // A second remote move arrives while Redo is dormant on disk.
      const moveLastToFront = (order: string) => order.slice(-1) + order.slice(0, -1);
      project(id, () => reorder(id, ids(moveLastToFront(undone))));
      const reopened = open(id);
      reopened.store.redo(present(id), (diff) => apply(id, diff));
      await reopened.close();
      expect(clipRows(id).map((row) => row.id)).toEqual(ids(moveLastToFront(remote)));
    },
  );

  it('drops an overlapping inverse that would have to displace another beat', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const c = await add(id, 'c');
    const active = open(id);
    active.store.record(present(id), null);
    writeOrder([b.id, a.id, c.id], id);
    await waitForUndoHistory();
    // Restoring A before B would now undo the remote C before A or also move C before B.
    project(id, () => reorder(id, [b.id, c.id, a.id]));
    expect(active.store.getState().past.map((step) => step.kind)).toEqual([
      'added',
      'added',
      'added',
    ]);
    await active.close();
  });

  it('takes out a recording and restores its collaborator-assigned title and position on Redo', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const active = open(id);
    await waitForUndoHistory();
    project(id, () => {
      reorder(id, [b.id, a.id]);
      conn.runSync(
        'UPDATE segments SET title = ?, voiceover_lineage = id WHERE id = ?',
        'Bridge',
        b.id,
      );
    });
    expect(active.store.getState().past.at(-1)).toMatchObject({ kind: 'added', ids: [b.id] });
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    const reopened = open(id);
    reopened.store.redo(present(id), (diff) => apply(id, diff));
    await reopened.close();
    expect(await segmentsForDraft(id)).toMatchObject([{ id: b.id, title: 'Bridge' }, { id: a.id }]);
  });

  it('keeps local Undo and Redo while preserving a collaborator’s order, captions and edits', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const active = open(id);
    active.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await waitForUndoHistory();
    const remote = canonicalEdit(speedEdit)!;
    const caption = JSON.stringify({ file: a.relative, words: [] });
    project(id, () => {
      conn.runSync('UPDATE segments SET sort_order = -1 WHERE id = ?', a.id);
      conn.runSync(
        'UPDATE segments SET sort_order = 0, edit_state = ?, edited_duration_ms = 500 WHERE id = ?',
        remote,
        b.id,
      );
      conn.runSync(
        'UPDATE segments SET sort_order = 1, caption_edit = ? WHERE id = ?',
        caption,
        a.id,
      );
      conn.runSync('UPDATE drafts SET caption_y = 0.7 WHERE id = ?', id);
    });
    expect(saved(id)?.checkpoint).toBe(historyCheckpoint(expoDb, id));
    expect(active.store.getState().past).toHaveLength(1);
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(clipRows(id)).toEqual([
      { id: b.id, editState: remote, captionEdit: null },
      { id: a.id, editState: null, captionEdit: caption },
    ]);
    expect(present(id).captionY).toBe(0.7);
    const reopened = open(id);
    reopened.store.redo(present(id), (diff) => apply(id, diff));
    await reopened.close();
    expect(clipRows(id)[0]).toMatchObject({ id: b.id, editState: remote });
    expect(clipRows(id)[1]).toMatchObject({ id: a.id, captionEdit: caption });
    expect(canonicalEdit(clipRows(id)[1].editState)).toBe(canonicalEdit(speedEdit));
    expect(present(id).captionY).toBe(0.7);
  });

  it('undoes and redoes speed across a peer mute and reset on the same beat after reopening', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const active = open(id);
    active.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await waitForUndoHistory();

    const muted = (speed: number) =>
      canonicalEdit(JSON.stringify({ ...JSON.parse(speedEdit), speed, muted: true }));
    project(id, () =>
      conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', muted(2), a.id),
    );
    expect(active.store.getState().past.at(-1)).toMatchObject({
      kind: 'state',
      snapshot: { edits: { [a.id]: muted(1) } },
    });
    await active.close();
    const undo = open(id);
    undo.store.undo(present(id), (diff) => apply(id, diff));
    await undo.close();
    expect(clipRows(id)[0].editState).toBe(muted(1));

    // The peer clears the mute while our Redo exists only on disk.
    project(id, () =>
      conn.runSync(
        'UPDATE segments SET edit_state = NULL, edited_duration_ms = NULL WHERE id = ?',
        a.id,
      ),
    );
    const redo = open(id);
    redo.store.redo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect(clipRows(id)[0].editState).toBe(canonicalEdit(speedEdit));
    redo.store.undo(present(id), (diff) => apply(id, diff));
    await redo.close();
    expect(clipRows(id)[0].editState).toBeNull();
  });

  it('keeps both endpoints of a peer trim when undoing another transform on that beat', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const active = open(id);
    const trimmed = (startMs: number, speed: number) =>
      canonicalEdit(JSON.stringify({ ...JSON.parse(speedEdit), startMs, endMs: 900, speed }));
    active.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await waitForUndoHistory();
    active.store.record(present(id), null);
    writeEdit(a.id, trimmed(100, 2), id);
    await waitForUndoHistory();
    project(id, () =>
      conn.runSync(
        'UPDATE segments SET edit_state = ?, edited_duration_ms = 350 WHERE id = ?',
        trimmed(200, 2),
        a.id,
      ),
    );
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(clipRows(id)[0].editState).toBe(trimmed(200, 1));
    const redo = open(id);
    redo.store.redo(present(id), (diff) => apply(id, diff));
    await redo.close();
    expect(clipRows(id)[0].editState).toBe(trimmed(200, 2));
  });

  it.each([
    { change: 'a crop on the rotated picture', patch: { crop: { x: 0, y: 0, w: 0.75, h: 1 } } },
    { change: 'a flip on the rotated picture', patch: { flipped: true } },
    {
      change: 'a new split window',
      patch: { startMs: 300, baseWindow: { startMs: 300, endMs: 1000 } },
    },
  ])('does not replay an earlier rotation across $change', async ({ patch }) => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const active = open(id);
    const rotated = { ...JSON.parse(speedEdit), speed: 1, rotation: 1 };
    active.store.record(present(id), null);
    writeEdit(a.id, canonicalEdit(JSON.stringify(rotated)), id);
    await waitForUndoHistory();
    const remote = canonicalEdit(JSON.stringify({ ...rotated, ...patch }));
    project(id, () =>
      conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', remote, a.id),
    );
    expect(active.store.getState().past).toEqual([]);
    await active.close();
    expect(saved(id)).toBeNull();
  });

  it('does not publish a rolled-back projection and removes Redo of the same remote field on commit', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const active = open(id);
    active.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await waitForUndoHistory();
    active.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    const state = active.store.getState();
    expect(state.future).toHaveLength(1);
    const remote = canonicalEdit(JSON.stringify({ ...JSON.parse(speedEdit), speed: 3 }))!;
    const update = () =>
      conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', remote, a.id);
    expect(() =>
      db.transaction((tx) => {
        const before = editorProjectionBaseline(id);
        update();
        checkpointEditorProjection(tx, id, before);
        throw new Error('rollback');
      }),
    ).toThrow('rollback');
    expect(active.store.getState()).toBe(state);
    expect(saved(id)?.future).toHaveLength(1);
    expect(clipRows(id)[0].editState).toBeNull();
    project(id, update);
    expect(active.store.getState()).toMatchObject({ past: [], future: [] });
    expect(saved(id)).toBeNull();
    await active.close();
    expect(open(id).store.getState().future).toEqual([]);
    expect(clipRows(id)[0].editState).toBe(remote);
  });

  it('defers across open batches, queued editor writes and asynchronous Undo', async () => {
    const id = await createDraft();
    await add(id, 'a');
    const active = open(id);
    await active.store.beginBatch('photos');
    await waitForUndoHistory();
    expect(canProjectEditor(id)).toBe(false);
    expect(() => editorProjectionBaseline(id)).toThrow('pending');
    active.store.endBatch('photos');
    await waitForUndoHistory();
    expect(canProjectEditor(id)).toBe(true);
    const write = trackDraftWrite(id, Promise.resolve());
    expect(canProjectEditor(id)).toBe(false);
    await write;
    active.store.undo(present(id), (diff) => apply(id, diff));
    expect(canProjectEditor(id)).toBe(false);
    await waitForUndoHistory();
    expect(canProjectEditor(id)).toBe(true);
  });

  it('never binds an interrupted checkpoint to fresh rows while the editor is closed', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    expect(saved(id)?.past).toHaveLength(1);
    conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', speedEdit, a.id);
    project(id, () => conn.runSync('UPDATE drafts SET caption_y = 0.6 WHERE id = ?', id));
    expect(saved(id)).toBeNull();
    expect(open(id).store.getState().past).toEqual([]);
    expect(clipRows(id)[0].editState).toBe(speedEdit);
  });

  it('keeps dormant media on the closed editor’s Redo stack through an unrelated remote edit', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const active = open(id);
    active.store.undo(present(id), (diff) => apply(id, diff));
    await active.close();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    project(id, () =>
      conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', speedEdit, a.id),
    );
    expect(saved(id)?.future).toHaveLength(1);
    expect(existsSync(b.absolute)).toBe(true);
    const reopened = open(id);
    reopened.store.redo(present(id), (diff) => apply(id, diff));
    await reopened.close();
    expect(clipRows(id)).toMatchObject([{ id: a.id, editState: speedEdit }, { id: b.id }]);
    expect(existsSync(b.absolute)).toBe(true);
  });
});

describe('persistent editor Undo on a migrated library', () => {
  async function deleteForRestore(id: string, clipId: string) {
    await deleteTimelineClip(id, clipId);
    await waitForUndoHistory();
    const step = saved(id)?.past.at(-1);
    if (step?.kind !== 'added' || !step.splits?.[0]?.fullyRemoved)
      throw new Error('Missing saved deletion');
    return step.splits[0].rightId;
  }

  function addInterviewTranscript(clip: { id: string; relative: string }) {
    conn.runSync(
      'INSERT INTO clip_transcripts (segment_id, model, file, status, words, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      clip.id,
      'tiny',
      clip.relative,
      'done',
      '[{"text":"hello"}]',
      1,
    );
  }

  it('restores a deleted beat after a speed change and another addition, with independent Undo and Redo after reopening', async () => {
    const id = await createDraft();
    const a = await add(id, 'opening');
    const b = await add(id, 'interview');
    const c = await add(id, 'closing');
    await draftFunctions.setBeatTitle(id, b.id, 'Interview');
    addInterviewTranscript(b);
    const transcript = () =>
      conn.getAllSync('SELECT * FROM clip_transcripts WHERE segment_id = ?', b.id);
    const words = transcript();
    const original = (await segmentsForDraft(id))[1];
    const first = open(id);
    const receipt = await deleteForRestore(id, b.id);
    first.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    const d = await add(id, 'credits');
    await first.close();
    const before = saved(id)!;
    expect(before.past).toMatchObject([
      { ids: [a.id] },
      { ids: [b.id] },
      { ids: [c.id] },
      { splits: [{ rightId: receipt }] },
      { kind: 'state' },
      { ids: [d.id] },
    ]);
    const without = clipRows(id);
    expect(without).toMatchObject([{ id: a.id, editState: speedEdit }, { id: c.id }, { id: d.id }]);
    expect(transcript()).toEqual([]);

    const reopened = open(id);
    await restoreDeletedBeat(id, receipt);
    await reopened.close();
    const restored = await segmentsForDraft(id);
    expect(restored.map((row) => row.id)).toEqual([a.id, b.id, c.id, d.id]);
    expect(restored[1]).toEqual(original);
    expect(clipRows(id).filter((row) => row.id !== b.id)).toEqual(without);
    expect(transcript()).toEqual(words);
    expect(saved(id)?.past).toEqual([...before.past, { kind: 'added', ids: [b.id], taken: null }]);

    const undo = open(id);
    undo.store.undo(present(id), (diff) => apply(id, diff));
    await undo.close();
    expect(clipRows(id)).toEqual(without);
    expect(transcript()).toEqual([]);
    expect(saved(id)?.past).toEqual(before.past);
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(b.absolute)).toBe(true);

    const redo = open(id);
    redo.store.redo(present(id), (diff) => apply(id, diff));
    await redo.close();
    expect(await segmentsForDraft(id)).toEqual(restored);
    expect(transcript()).toEqual(words);
    expect(saved(id)?.checkpoint).toBe(historyCheckpoint(expoDb, id));
    expect(redo.failed).not.toHaveBeenCalled();
  });

  it('rejects repeated and superseded restores of the same beat without changing its newer deletion', async () => {
    const id = await createDraft();
    const beat = await add(id, 'interview');
    const first = await deleteForRestore(id, beat.id);
    await restoreDeletedBeat(id, first);
    await waitForUndoHistory();
    const restored = saved(id);
    await expect(restoreDeletedBeat(id, first)).rejects.toThrow(/no longer available/);
    await waitForUndoHistory();
    expect(saved(id)).toEqual(restored);
    expect(clipRows(id)).toMatchObject([{ id: beat.id }]);

    await draftFunctions.setBeatTitle(id, beat.id, 'Revised interview');
    const second = await deleteForRestore(id, beat.id);
    const deleted = saved(id);
    await expect(restoreDeletedBeat(id, first)).rejects.toThrow(/no longer available/);
    await waitForUndoHistory();
    expect(saved(id)).toEqual(deleted);
    expect(clipRows(id)).toEqual([]);
    await restoreDeletedBeat(id, second);
    await waitForUndoHistory();
    expect(await segmentsForDraft(id)).toMatchObject([{ id: beat.id, title: 'Revised interview' }]);
  });

  it('rolls back a failed Restore checkpoint and clears Redo only when the retry commits', async () => {
    const id = await createDraft();
    const a = await add(id, 'opening');
    const b = await add(id, 'interview');
    const editor = open(id);
    const receipt = await deleteForRestore(id, b.id);
    await add(id, 'credits');
    editor.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    const before = saved(id)!;
    expect(before.future).toHaveLength(1);
    conn.execSync(`CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts
      WHEN OLD.id = '${id}' AND EXISTS (SELECT 1 FROM segments WHERE id = '${b.id}')
      BEGIN SELECT RAISE(ABORT, 'checkpoint failed'); END`);
    await expect(restoreDeletedBeat(id, receipt)).rejects.toThrow();
    await waitForUndoHistory();
    expect(clipRows(id)).toMatchObject([{ id: a.id }]);
    expect(saved(id)).toEqual(before);
    expect(editor.store.getState()).toMatchObject({
      past: before.past,
      future: before.future,
      batchOpen: false,
    });
    conn.execSync('DROP TRIGGER reject_undo_checkpoint');
    await restoreDeletedBeat(id, receipt);
    await editor.close();
    expect(clipRows(id)).toMatchObject([{ id: a.id }, { id: b.id }]);
    expect(saved(id)?.future).toEqual([]);
    expect(editor.failed).not.toHaveBeenCalled();
  });

  it('undoes Delete before a pending speed edit and keeps the same clip on Redo and reopen', async () => {
    const id = await createDraft();
    const a = await add(id, 'opening');
    const b = await add(id, 'interview');
    const c = await add(id, 'closing');
    const caption = JSON.stringify({ file: b.relative, words: [{ text: 'hello', t0: 0, t1: 40 }] });
    conn.runSync(
      'UPDATE segments SET title = ?, caption_edit = ?, added_at = ? WHERE id = ?',
      'Interview',
      caption,
      123456789,
      b.id,
    );
    addInterviewTranscript(b);
    const original = (await segmentsForDraft(id))[1];
    const first = open(id);
    first.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await deleteTimelineClip(id, b.id);
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id, c.id]);
    first.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id, b.id, c.id]);
    expect(clipRows(id)[0].editState).toBe(speedEdit);
    expect((await segmentsForDraft(id))[1]).toEqual(original);
    expect(
      conn.getFirstSync('SELECT words FROM clip_transcripts WHERE segment_id = ?', b.id),
    ).toEqual({ words: '[{"text":"hello"}]' });
    await first.close();

    const second = open(id);
    second.store.redo(present(id), (diff) => apply(id, diff));
    await second.close();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id, c.id]);
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(b.absolute)).toBe(true);

    const third = open(id);
    third.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect((await segmentsForDraft(id))[1]).toEqual(original);
    third.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect(clipRows(id)[0].editState).toBeNull();
    expect(third.failed).not.toHaveBeenCalled();
  });

  it('retains a deleted last clip across cleanup and restores it from the recorder', async () => {
    const id = await createDraft();
    const a = await add(id, 'only');
    await deleteTimelineClip(id, a.id);
    await waitForUndoHistory();
    expect(clipRows(id)).toEqual([]);
    expect(hasRetainedUndo(id)).toBe(true);
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(a.absolute)).toBe(true);
    const recorder = open(id);
    expect(await runRecorderHistory(id, recorder.store, 'undo', recorder.failed)).toBe(true);
    await waitForUndoHistory();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    await deleteTimelineClip(id, a.id);
    await waitForUndoHistory();
    expect(saved(id)?.future).toEqual([]);
    expect(recorder.store.getState().keepEmptyOpen).toBe(true);
  });

  it('refuses an unretainable deletion without losing the recording or earlier history', async () => {
    const id = await createDraft();
    const a = await add(id, 'large');
    truncateSync(a.absolute, HISTORY_MAX_MEDIA_BYTES + 1);
    const editor = open(id);
    await waitForUndoHistory();
    const before = saved(id);
    conn.runSync(
      "INSERT INTO upload_jobs (draft_id, state, client_key, draft_key, merged_signature, sent_at) VALUES (?, 'queued', 'client', 'draft', 'sig', 1)",
      id,
    );
    await expect(deleteTimelineClip(id, a.id)).rejects.toThrow(/Undo/);
    expect(conn.getFirstSync('SELECT state FROM upload_jobs WHERE draft_id = ?', id)).toEqual({
      state: 'queued',
    });
    await waitForUndoHistory();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    expect(saved(id)).toEqual(before);
    expect(editor.store.getState().batchOpen).toBe(false);
    expect(existsSync(a.absolute)).toBe(true);
  });

  it('keeps the live clip if a failed edit is about to invalidate history', async () => {
    const id = await createDraft();
    const a = await add(id, 'only');
    const editor = open(id);
    await waitForUndoHistory();
    // The owner's failure reset waits on all drafts. A Delete only waits for its own draft.
    let release!: () => void;
    const pending = trackDraftWrite(
      'other',
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      editor.store.record(present(id), null);
      await expect(trackDraftWrite(id, Promise.reject(new Error('failed edit')))).rejects.toThrow(
        'failed edit',
      );
      await expect(deleteTimelineClip(id, a.id)).rejects.toThrow(/try again/i);
    } finally {
      release();
      await pending;
      await waitForUndoHistory();
    }
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    expect(existsSync(a.absolute)).toBe(true);
    await deleteTimelineClip(id, a.id);
    await waitForUndoHistory();
    expect(clipRows(id)).toEqual([]);
    expect(hasRetainedUndo(id)).toBe(true);
  });

  it('rolls back a failed Delete checkpoint and preserves the previous Redo', async () => {
    const id = await createDraft();
    const a = await add(id, 'opening');
    const b = await add(id, 'closing');
    const editor = open(id);
    editor.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    const before = saved(id);
    expect(before?.future).toHaveLength(1);
    conn.execSync(`CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts
      WHEN OLD.id = '${id}' AND NOT EXISTS (SELECT 1 FROM segments WHERE draft_id = OLD.id)
      BEGIN SELECT RAISE(ABORT, 'checkpoint failed'); END`);
    await expect(deleteTimelineClip(id, a.id)).rejects.toThrow();
    await waitForUndoHistory();
    expect(saved(id)).toEqual(before);
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
    editor.store.redo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id, b.id]);
    expect(editor.failed).not.toHaveBeenCalled();
  });

  it('makes room for Delete at the step limit and rejects a clip from another draft', async () => {
    const id = await createDraft();
    const a = await add(id, 'only');
    const other = await createDraft();
    const b = await add(other, 'unrelated');
    const editor = open(id);
    const now = present(id);
    for (let i = 0; i < HISTORY_MAX_STEPS; i++) editor.store.record(now, null);
    await waitForUndoHistory();
    expect(saved(id)?.past).toHaveLength(HISTORY_MAX_STEPS);
    await expect(deleteTimelineClip(id, b.id)).rejects.toThrow(/no longer in the project/);
    expect(clipRows(other).map((row) => row.id)).toEqual([b.id]);
    await deleteTimelineClip(id, a.id);
    await waitForUndoHistory();
    expect(saved(id)?.past).toHaveLength(HISTORY_MAX_STEPS);
    editor.store.undo(present(id), (diff) => apply(id, diff));
    await waitForUndoHistory();
    expect(clipRows(id).map((row) => row.id)).toEqual([a.id]);
  });

  it.each(['whole beat', 'first piece deleted'] as const)(
    'keeps a restored title when Redo leaves no matching first piece (%s), including after reopening',
    async (kind) => {
      const draft = await createDraft();
      const original = await add(draft, 'bridge');
      await draftFunctions.setBeatTitle(draft, original.id, 'Bridge');
      const [row] = await segmentsForDraft(draft);
      const cut = await cutTranscriptRanges(draft, [
        {
          clipId: row.id,
          sourceKey: renderKey(row),
          captionKey: row.captionEdit,
          fps: 30,
          ranges:
            kind === 'whole beat' ? [{ startMs: 0, endMs: 1000 }] : [{ startMs: 300, endMs: 500 }],
        },
      ]);
      const first = open(draft);
      if (kind === 'first piece deleted') {
        await deleteSegment(cut.ids[0]);
        await draftFunctions.setBeatTitle(draft, cut.ids[1], 'Other bank');
      }
      first.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draft))[0].id).toBe(original.id);
      await draftFunctions.setBeatTitle(draft, original.id, 'Crossing');
      first.store.redo(present(draft), (diff) => apply(draft, diff));
      await first.close();
      expect(first.failed).not.toHaveBeenCalled();
      expect(saved(draft)?.past.at(-1)).toMatchObject({
        kind: 'added',
        splits: [{ before: { rows: [{ id: original.id, title: 'Crossing' }] } }],
      });
      expect((await segmentsForDraft(draft)).map((r) => r.title)).toEqual(
        kind === 'whole beat' ? [] : ['Other bank'],
      );
      const second = open(draft);
      second.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draft))[0]).toMatchObject({
        id: original.id,
        title: 'Crossing',
      });
      await draftFunctions.setBeatTitle(draft, original.id, '');
      second.store.redo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      second.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draft))[0].title).toBeNull();
      expect(second.failed).not.toHaveBeenCalled();
    },
  );

  it.each([null, '7'])(
    'restores independent beat titles through a bulk cut with shared badge %p',
    async (badge) => {
      const draft = await createDraft();
      const a = await add(draft, 'a');
      const b = await add(draft, 'b');
      conn.runSync(
        'UPDATE segments SET label = ?, voiceover_lineage = ? WHERE draft_id = ?',
        badge,
        a.id,
        draft,
      );
      const originals = await segmentsForDraft(draft);
      const cut = await cutTranscriptRanges(
        draft,
        originals.map((row) => ({
          clipId: row.id,
          sourceKey: renderKey(row),
          captionKey: row.captionEdit,
          fps: 30,
          ranges: [{ startMs: 300, endMs: 500 }],
        })),
      );
      const [a1, a2, b1, b2] = cut.ids;
      for (const [id, title] of [
        [a1, 'Approach'],
        [a2, 'East'],
        [b1, 'Exit'],
        [b2, 'West'],
      ]) {
        await draftFunctions.setBeatTitle(draft, id, title);
      }
      const session = open(draft);
      session.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draft)).map((r) => [r.id, r.title])).toEqual([
        [a.id, 'Approach'],
        [b.id, 'Exit'],
      ]);
      await draftFunctions.setBeatTitle(draft, a.id, 'North');
      await draftFunctions.setBeatTitle(draft, b.id, 'South');
      session.store.redo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draft)).map((r) => r.title)).toEqual([
        'North',
        'East',
        'South',
        'West',
      ]);
      expect(session.failed).not.toHaveBeenCalled();
    },
  );

  async function recordedStill() {
    const draft = await createDraft();
    const id = `${draft}-still`;
    const movie = file(draft, id);
    const stillImage = movie.relative.replace('.mp4', '.jpg');
    writeFileSync(join(env.docDir, stillImage), 'photo');
    await addSegment(draft, { id, originalFilename: movie.relative, durationMs: 3000, stillImage });
    jest
      .spyOn(video, 'extendStillVideo')
      .mockImplementation(
        async (draft, _source, _still, _length, revision) => file(draft, revision).relative,
      );
    const narrate = (durationMs: number) => {
      const cacheUri = join(env.cacheDir, 'still-narration.caf');
      writeFileSync(cacheUri, 'recording');
      return addVoiceoverTake({
        draftId: draft,
        stillSegmentId: id,
        startMs: 0,
        recordStartMs: 0,
        durationMs,
        cacheUri,
      });
    };
    return { draft, id, narrate, movie };
  }

  it('keeps whole-still geometry Undo on the resized source and preserves an explicit trim across retakes', async () => {
    const { draft, id, narrate } = await recordedStill();
    const edits = (endMs: number, rotation: number, flipped = false) =>
      JSON.stringify({ startMs: 0, endMs, rotation, flipped, speed: 1 });
    const first = open(draft);
    for (const edit of [edits(2000, 0), null, edits(3000, 1), edits(3000, 1, true)]) {
      first.store.record(present(draft), null);
      writeEdit(id, edit, draft);
      await waitForUndoHistory();
    }
    const before = saved(draft);
    conn.execSync(
      "CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts BEGIN SELECT RAISE(ABORT, 'checkpoint failed'); END",
    );
    try {
      await expect(narrate(7000)).rejects.toThrow(/checkpoint failed/);
      expect(saved(draft)).toEqual(before);
      expect(first.store.getState().past).toEqual(before?.past);
      expect((await segmentsForDraft(draft))[0].durationMs).toBe(3000);
    } finally {
      conn.execSync('DROP TRIGGER reject_undo_checkpoint');
    }
    // The old two-second trim now coincides with a retake, then the source grows again.
    await narrate(2000);
    await narrate(7000);
    first.store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(JSON.parse(clipRows(draft)[0].editState!)).toMatchObject({
      rotation: 1,
      endMs: 7000,
      flipped: false,
    });
    await first.close();
    const second = open(draft);
    for (const expected of [null, { rotation: 0, endMs: 2000 }]) {
      second.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      const value = clipRows(draft)[0].editState;
      if (expected) expect(JSON.parse(value!)).toMatchObject(expected);
      else expect(value).toBeNull();
    }
    for (const expected of [
      null,
      { endMs: 7000, flipped: false },
      { endMs: 7000, flipped: true },
    ]) {
      second.store.redo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      const value = clipRows(draft)[0].editState;
      if (expected) expect(JSON.parse(value!)).toMatchObject(expected);
      else expect(value).toBeNull();
    }
    expect(second.failed).not.toHaveBeenCalled();
  });

  it('keeps a queued editor step out of the durable checkpoint when narration resizes its still', async () => {
    const { draft, narrate } = await recordedStill();
    const first = open(draft);
    await waitForUndoHistory();
    const written = saved(draft)!.past;
    let release!: () => void;
    const pending = trackDraftWrite(
      draft,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    try {
      first.store.record(present(draft), null);
      await narrate(2000);
      expect(first.store.getState().past).toHaveLength(written.length + 1);
      expect(saved(draft)?.past).toEqual(written);
      expect(saved(draft)?.checkpoint).toBe(historyCheckpoint(expoDb, draft));
    } finally {
      release();
      await pending;
      await waitForUndoHistory();
    }
  });

  it.each([true, false])(
    'retires a split redo authored for the former still movie (editor open %s)',
    async (keepOpen) => {
      const { draft, id, narrate, movie } = await recordedStill();
      const first = open(draft);
      const [row] = await segmentsForDraft(draft);
      await draftFunctions.splitSegment(draft, {
        before: id,
        split: {
          sourceMs: 1000,
          offsetMs: 1000,
          rightId: `${draft}-right`,
          sourceKey: renderKey(row),
        },
      });
      first.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      await first.store.settled();
      await waitForUndoHistory();
      expect(first.failed.mock.calls).toEqual([]);
      expect(first.store.getState().future).toHaveLength(1);
      expect(saved(draft)?.future).toHaveLength(1);
      if (!keepOpen) await first.close();
      await narrate(7000);
      await waitForUndoHistory();
      expect(saved(draft)?.future).toEqual([]);
      const editor = keepOpen ? first : open(draft);
      expect(editor.store.getState().future).toEqual([]);
      expect(editor.store.getState().past).toEqual([{ kind: 'added', ids: [id], taken: null }]);
      expect((await segmentsForDraft(draft))[0].durationMs).toBe(7000);
      expect(existsSync(movie.absolute)).toBe(false);
      expect(editor.failed).not.toHaveBeenCalled();
    },
  );

  it('records detected timing with placement, preserves each manual edit and replays it after reopening', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'screen');
    const first = open(draft);
    const placed = {
      id: 'star',
      type: 'arrow' as const,
      x: 0.32,
      y: 0.65,
      startMs: 123,
      endMs: 1000,
      frameMs: 1000 / 30,
    };
    const detected = { ...placed, endMs: 750 };
    const trimmed = { ...detected, endMs: 620 };
    const labeled = { ...trimmed, type: 'text' as const, text: 'Look here', x: 0.75 };
    expect(getBurnCaptions(draft)).toBe(false);
    await setBurnCaptions(draft, true);
    await editCallout(draft, clip.id, null, placed, 'place');
    await editCallout(draft, clip.id, placed, detected, 'refine');
    expect(saved(draft)?.past.map((s) => s.kind)).toEqual(['added', 'callout']);
    await editCallout(draft, clip.id, detected, trimmed, 'edit');
    await editCallout(draft, clip.id, trimmed, labeled, 'edit');
    await editCallout(draft, clip.id, labeled, null, 'edit');
    expect(await loadCallouts(draft)).toEqual([]);
    await first.close();
    const second = open(draft);
    for (const expected of [labeled, trimmed, detected, null]) {
      second.store.undo(present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect(await loadCallouts(draft)).toEqual(expected ? [{ ...expected, clipId: clip.id }] : []);
    }
    second.store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...detected, clipId: clip.id }]);
    expect(getBurnCaptions(draft)).toBe(true);
    expect(second.failed).not.toHaveBeenCalled();
  });

  it('guards a direct spotlight against a changed beat and replays its completed path in one step', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'one-tap');
    const session = open(draft);
    const follow = makeFollowTrack(
      {
        startMs: 20,
        endMs: 1000,
        referenceMs: 20,
        referenceX: 0.4,
        referenceY: 0.3,
        video: { width: 320, height: 240, rotation: 0 },
      },
      [
        [0, 0.4, 0.3, 1, true],
        [150, 0.42, 0.3, 1, true],
        [400, 0.42, 0.3, 0, false],
      ],
    );
    const mark = {
      id: 'new',
      type: 'arrow' as const,
      x: 0.4,
      y: 0.3,
      endMode: 'automatic' as const,
      startMs: 20,
      endMs: 400,
      follow,
    };
    const place = () =>
      editCallout(draft, clip.id, null, mark, 'edit', undefined, () => true, clip.relative);
    conn.runSync('UPDATE segments SET edit_state = ? WHERE id = ?', speedEdit, clip.id);
    await expect(place()).rejects.toThrow('changed');
    expect(await loadCallouts(draft)).toEqual([]);
    conn.runSync('UPDATE segments SET edit_state = NULL WHERE id = ?', clip.id);
    expect(await place()).toBe(true);
    expect(session.store.getState().past.at(-1)).toMatchObject({
      kind: 'callout',
      before: null,
      after: mark,
    });
    session.store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([]);
    session.store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...mark, clipId: clip.id }]);
  });

  it('reopens a follow edit and replays both the original static callout and its path', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'target');
    const first = open(draft);
    const base = { id: 'target', type: 'circle' as const, x: 0.2, y: 0.3, startMs: 0, endMs: 900 };
    const follow = makeFollowTrack(
      {
        startMs: 0,
        endMs: 900,
        referenceMs: 300,
        referenceX: 0.4,
        referenceY: 0.3,
        video: { width: 320, height: 240, rotation: 0 },
      },
      [
        [0, 0.2, 0.3, 0.8, true],
        [300, 0.4, 0.3, 1, true],
        [600, 0.4, 0.3, 0.1, false],
      ],
    );
    const tracked = { ...base, follow };
    await editCallout(draft, clip.id, null, base, 'place');
    await editCallout(draft, clip.id, base, tracked, 'edit');
    await first.close();
    const second = open(draft);
    expect(await loadCallouts(draft)).toEqual([{ ...tracked, clipId: clip.id }]);
    second.store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...base, clipId: clip.id }]);
    second.store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...tracked, clipId: clip.id }]);
    await expect(editCallout(draft, clip.id, base, { ...base, x: 0.6 }, 'edit')).rejects.toThrow(
      'changed',
    );
  });

  it('keeps a shape edit on a maximum-length moving spotlight undoable after reopening', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'long-screen');
    const endMs = 1_200_000;
    conn.runSync('UPDATE segments SET duration_ms=? WHERE id=?', endMs, clip.id);
    const follow = makeFollowTrack(
      {
        startMs: 0,
        endMs,
        referenceMs: 0,
        referenceX: 0,
        referenceY: 0.5,
        video: { width: 1080, height: 1920, rotation: 0 },
      },
      Array.from({ length: 36_000 }, (_, i) => [(i * 100) / 3, (i % 600) / 600, 0.5, 1, true]),
    );
    const arrow = { id: 'long', type: 'arrow' as const, startMs: 0, endMs, x: 0, y: 0.5, follow };
    const circle = { ...arrow, type: 'circle' as const };
    const first = open(draft);
    await editCallout(draft, clip.id, null, arrow, 'place');
    await editCallout(draft, clip.id, arrow, circle, 'edit');
    await first.close();
    const stored = conn.getFirstSync<{ n: number }>(
      'SELECT length(CAST(undo_history AS BLOB)) AS n FROM drafts WHERE id=?',
      draft,
    )!.n;
    expect(stored).toBeGreaterThan(follow.samples.length * 2);
    expect(stored).toBeLessThanOrEqual(HISTORY_MAX_JSON_BYTES);
    const second = open(draft);
    second.store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...arrow, clipId: clip.id }]);
    expect(second.failed).not.toHaveBeenCalled();
  });

  it('keeps old and bound baked-clock callouts dormant after Reset, including during Undo and Redo', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'legacy');
    const baked = file(draft, clip.id + '.edited');
    const unbound = { id: 'old', type: 'arrow' as const, x: 0.2, y: 0.7, startMs: 100, endMs: 800 };
    const arrow = { ...unbound, id: 'new', sourceLineage: clip.id };
    conn.runSync(
      'UPDATE segments SET edited_filename=?, edited_duration_ms=900, callouts=? WHERE id=?',
      baked.relative,
      JSON.stringify([unbound]),
      clip.id,
    );
    const session = open(draft);
    await editCallout(draft, clip.id, null, arrow, 'place');
    const visible = async () => {
      const clips = await segmentsForDraft(draft);
      return {
        preview: (await loadCallouts(draft)).map((c) => c.id),
        movie: makeExportOverlays(clips).callouts.map((c) => c.id),
      };
    };
    expect(await visible()).toEqual({ preview: ['old', 'new'], movie: ['old', 'new'] });
    await draftFunctions.resetEdit(clip.id);
    session.session.changed();
    await waitForUndoHistory();
    expect(await visible()).toEqual({ preview: [], movie: [] });
    expect(JSON.parse((await segmentsForDraft(draft))[0].callouts!)).toEqual([unbound, arrow]);
    session.store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(JSON.parse((await segmentsForDraft(draft))[0].callouts!)).toEqual([unbound]);
    session.store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await visible()).toEqual({ preview: [], movie: [] });
    expect(await editCallout(draft, clip.id, arrow, { ...arrow, endMs: 500 }, 'refine')).toBe(
      false,
    );
    await expect(
      editCallout(draft, clip.id, null, { ...arrow, id: 'stale' }, 'place'),
    ).rejects.toThrow('spotlight changed');
    const onOriginal = { ...arrow, id: 'original', sourceLineage: `original:${clip.id}` };
    await editCallout(draft, clip.id, null, onOriginal, 'place');
    expect(await visible()).toEqual({ preview: ['original'], movie: ['original'] });
    expect(session.failed).not.toHaveBeenCalled();
  });

  async function addBaked(draft: string, suffix: string, callouts?: string) {
    const id = `${draft}-${suffix}`;
    const baked = file(draft, id + '.edited');
    await addSegment(draft, {
      id,
      originalFilename: file(draft, id).relative,
      durationMs: 1000,
      editedFilename: baked.relative,
      editedDurationMs: 850,
      editState: speedEdit,
      callouts,
    });
    return { id, ...baked };
  }

  it.each(['undo', 'redo'] as const)(
    'keeps the whole draft checkpoint so a callout can %s after baked cleanup and relaunch',
    async (direction) => {
      const draft = await createDraft();
      const owner = await addBaked(draft, 'owner');
      const sibling = await addBaked(draft, 'sibling');
      const otherDraft = await createDraft();
      const eligible = await addBaked(otherDraft, 'eligible');
      // A library with legacy baked edits can predate persistent Undo.
      conn.runSync('UPDATE drafts SET undo_history = NULL WHERE id = ?', otherDraft);
      const arrow = {
        id: 'star',
        sourceLineage: owner.id,
        type: 'circle' as const,
        x: 0.1,
        y: 0.6,
        startMs: 0,
        endMs: 500,
      };
      const first = open(draft);
      await editCallout(draft, owner.id, null, arrow, 'place');
      if (direction === 'redo') first.store.undo(present(draft), (diff) => apply(draft, diff));
      await first.close();
      const checkpoint = saved(draft)!.checkpoint;
      await dropBakedEdits.run();
      expect(historyCheckpoint(expoDb, draft)).toBe(checkpoint);
      expect((await segmentsForDraft(draft)).map((row) => row.editedFilename)).toEqual([
        owner.relative,
        sibling.relative,
      ]);
      expect(existsSync(owner.absolute)).toBe(true);
      expect(existsSync(sibling.absolute)).toBe(true);
      expect((await segmentsForDraft(otherDraft))[0].editedFilename).toBeNull();
      expect(existsSync(eligible.absolute)).toBe(false);
      const second = open(draft);
      second.store[direction](present(draft), (diff) => apply(draft, diff));
      await waitForUndoHistory();
      expect(await loadCallouts(draft)).toEqual(
        direction === 'redo' ? [{ ...arrow, clipId: owner.id }] : [],
      );
      expect(second.failed).not.toHaveBeenCalled();
    },
  );

  it('restores a callout held only in the Redo snapshot of a removed clip after baked cleanup', async () => {
    const draft = await createDraft();
    await addBaked(draft, 'sibling');
    const arrow = { id: 'star', type: 'arrow', x: 0.3, y: 0.6, startMs: 0, endMs: 500 };
    const owner = await addBaked(draft, 'owner', JSON.stringify([arrow]));
    const first = open(draft);
    first.store.undo(present(draft), (diff) => apply(draft, diff));
    await first.close();
    const history = saved(draft)!;
    expect(history.past.every((step) => step.kind === 'added')).toBe(true);
    expect(history.future).toEqual([
      expect.objectContaining({
        kind: 'added',
        taken: expect.objectContaining({
          rows: [expect.objectContaining({ id: owner.id, callouts: JSON.stringify([arrow]) })],
        }),
      }),
    ]);
    await dropBakedEdits.run();
    const second = open(draft);
    second.store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual([{ ...arrow, clipId: owner.id }]);
    expect(second.failed).not.toHaveBeenCalled();
  });

  it('clips a crossing overlay on a beat split and reunites its original ID and duration on Undo', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'screen');
    const baked = file(draft, clip.id + '.edited');
    conn.runSync(
      'UPDATE segments SET edited_filename=?, edited_duration_ms=1000 WHERE id=?',
      baked.relative,
      clip.id,
    );
    const follow = makeFollowTrack(
      {
        startMs: 100,
        endMs: 800,
        referenceMs: 100,
        referenceX: 0.25,
        referenceY: 0.4,
        video: { width: 320, height: 240, rotation: 0 },
      },
      [
        [100, 0.25, 0.4, 1, true],
        [450, 0.5, 0.5, 0.95, true],
        [700, 0.5, 0.5, 0.1, false],
      ],
    );
    const arrow = {
      follow,
      id: 'star',
      sourceLineage: clip.id,
      type: 'arrow' as const,
      x: 0.25,
      y: 0.4,
      startMs: 100,
      endMs: 800,
    };
    const { store } = open(draft);
    await editCallout(draft, clip.id, null, arrow, 'place');
    const row = (await segmentsForDraft(draft))[0];
    await draftFunctions.splitSegment(draft, {
      before: clip.id,
      split: {
        rightId: 'split-screen',
        sourceMs: 500,
        sourceKey: renderKey(row),
        offsetMs: 500,
      },
    });
    const split = await loadCallouts(draft);
    expect(split).toEqual(
      expect.arrayContaining([
        {
          ...arrow,
          follow: sliceFollowTrack(follow, 100, 500),
          clipId: clip.id,
          endMs: 500,
          endMode: 'automatic',
        },
        {
          ...arrow,
          follow: sliceFollowTrack(follow, 500, 800),
          id: expect.any(String),
          clipId: 'split-screen',
          startMs: 500,
          endMs: 700,
          endMode: 'automatic',
        },
      ]),
    );
    expect(split.map((c) => followSamples(c.follow!).map(([ms]) => ms))).toEqual(
      expect.arrayContaining([
        [100, 450],
        [450, 700],
      ]),
    );
    expect(new Set(split.map((c) => c.id)).size).toBe(2);
    store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect((await segmentsForDraft(draft))[0].editedFilename).toBe(baked.relative);
    expect(await loadCallouts(draft)).toEqual([{ ...arrow, clipId: clip.id }]);
    store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await loadCallouts(draft)).toEqual(split);
  });

  it('ignores a delayed detection after undo and redo or a manual trim', async () => {
    const draft = await createDraft();
    const clip = await add(draft, 'screen');
    const { store } = open(draft);
    const placed = { id: 'star', type: 'arrow' as const, x: 0.2, y: 0.7, startMs: 0, endMs: 1000 };
    await editCallout(draft, clip.id, null, placed, 'place');
    store.undo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await editCallout(draft, clip.id, placed, { ...placed, endMs: 400 }, 'refine')).toBe(
      false,
    );
    store.redo(present(draft), (diff) => apply(draft, diff));
    await waitForUndoHistory();
    expect(await editCallout(draft, clip.id, placed, { ...placed, endMs: 400 }, 'refine')).toBe(
      false,
    );
    const next = { ...placed, id: 'other' };
    await editCallout(draft, clip.id, null, next, 'place');
    await editCallout(draft, clip.id, next, { ...next, endMs: 700 }, 'edit');
    expect(await editCallout(draft, clip.id, next, { ...next, endMs: 400 }, 'refine')).toBe(false);
    expect((await loadCallouts(draft)).map((c) => c.endMs)).toEqual([1000, 700]);
  });

  it('keeps earlier edits and invalidates Redo when a recorder adds clips after the editor retires', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    first.store.record(present(draftId), null);
    writeEdit(a.id, speedEdit, draftId);
    await waitForUndoHistory();
    const x = await add(draftId, 'x');
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    const before = saved(draftId)!;
    expect(before.future).toHaveLength(1);
    await first.close();

    const y = await add(draftId, 'y');
    const after = saved(draftId)!;
    expect(after.past.slice(0, -1)).toEqual(before.past);
    expect(after.past.at(-1)).toMatchObject({ kind: 'added', ids: [y.id] });
    expect(after.future).toEqual([]);
    expect(existsSync(x.absolute)).toBe(false);
    const reopened = open(draftId);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)[0].editState).toBeNull();
  });

  it('commits an armed editor’s addition before its UI journal drains or the editor closes', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    const stop = expectClipsAdded(draftId);
    const x = await add(draftId, 'x');
    // No recordAdded/takeClipsAdded call: the database owns durability before UI effects run.
    expect(saved(draftId)?.past.at(-1)).toMatchObject({ kind: 'added', ids: [x.id] });
    await first.close();
    stop();

    const reopened = open(draftId);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
    expect(existsSync(x.absolute)).toBe(true);
  });

  it('rolls back new clip rows and counters when their addition checkpoint cannot commit', async () => {
    const draftId = await createDraft();
    await add(draftId, 'a');
    const beforeRows = clipRows(draftId);
    const beforeHistory = saved(draftId);
    const beforeCounter = conn.getFirstSync(
      'SELECT last_clip_number FROM drafts WHERE id = ?',
      draftId,
    );
    conn.execSync(
      `CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts BEGIN SELECT RAISE(ABORT, 'addition checkpoint failed'); END`,
    );

    await expect(add(draftId, 'failed')).rejects.toThrow();
    expect(clipRows(draftId)).toEqual(beforeRows);
    expect(saved(draftId)).toEqual(beforeHistory);
    expect(conn.getFirstSync('SELECT last_clip_number FROM drafts WHERE id = ?', draftId)).toEqual(
      beforeCounter,
    );
  });

  it('extends an image batch below intervening edits before its journal drains, without duplicating steps', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    const key = 'atomic-images';
    await first.store.beginBatch(key);
    markUndoAdditionBatch(draftId, `${draftId}-x`, key);
    const x = await add(draftId, 'x');
    first.store.record(present(draftId), null);
    writeEdit(a.id, speedEdit, draftId);
    await waitForUndoHistory();
    markUndoAdditionBatch(draftId, `${draftId}-y`, key);
    const y = await add(draftId, 'y');

    expect(saved(draftId)?.past.map((step) => step.kind)).toEqual(['added', 'added', 'state']);
    expect(saved(draftId)?.past[1]).toMatchObject({ ids: [x.id, y.id], batchKey: key });
    first.store.recordAdded([x.id, y.id], [], key);
    expect(first.store.getState().past).toHaveLength(3);
    first.store.endBatch(key);
    clearUndoAdditionBatch(draftId, key);
    await waitForUndoHistory();
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)[0].editState).toBeNull();
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
  });

  it('keeps recorder grouping and standalone split journal delivery idempotent', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    const x = await add(draftId, 'x');
    const y = await add(draftId, 'y');
    first.store.recordAdded([x.id, y.id]);
    await waitForUndoHistory();
    expect(saved(draftId)?.past).toHaveLength(2);
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
    const [row] = await draftFunctions.segmentsForDraft(draftId);
    const receipt = await draftFunctions.splitSegment(draftId, {
      before: a.id,
      split: {
        sourceMs: 500,
        offsetMs: 500,
        rightId: `${draftId}-right`,
        sourceKey: renderKey(row),
      },
    });
    expect(saved(draftId)?.past).toHaveLength(2);
    first.store.recordAdded([], [receipt]);
    expect(first.store.getState().past).toHaveLength(2);
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
  });

  it('replays the last take on the recorder and keeps Redo across an empty-draft handoff', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const clip = await add(draftId, 'take');
    await runRecorderHistory(draftId, first.store, 'undo', first.failed);
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([]);
    expect(hasRetainedUndo(draftId)).toBe(true);
    expect(existsSync(clip.absolute)).toBe(true);
    await first.close();

    const reopened = open(draftId);
    await runRecorderHistory(draftId, reopened.store, 'redo', reopened.failed);
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([clip.id]);
    expect(reopened.store.getState().future).toEqual([]);
    expect(reopened.failed).not.toHaveBeenCalled();
  });

  it('does not let the covered editor reinsert an undone recording after the recorder branches', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const stop = expectClipsAdded(draftId);
    try {
      const old = await add(draftId, 'old');
      await runRecorderHistory(draftId, first.store, 'undo', first.failed);
      await waitForUndoHistory();
      const newer = await add(draftId, 'newer');
      expect(first.store.getState().future).toEqual([]);
      const pending = takeClipsAdded(draftId);
      expect(pending).toEqual([old.id, newer.id]);
      first.store.recordAdded(pending);
      expect(first.store.getState().past).toHaveLength(1);
      expect(first.store.getState().past[0]).toMatchObject({ ids: [newer.id] });
      expect(existsSync(old.absolute)).toBe(false);
    } finally {
      stop();
    }
  });

  it('replays editor settings, captions and order from their committed values without waiting for a UI refresh', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const b = await add(draftId, 'b');
    const editor = open(draftId);
    editor.store.record(present(draftId), null);
    const caption = JSON.stringify({ file: a.relative, words: [] });
    writeEdit(a.id, speedEdit, draftId);
    writeOrder([b.id, a.id], draftId);
    await trackDraftWrite(draftId, setCaptionEdits(new Map([[a.id, caption]])));
    await trackDraftWrite(draftId, setCaptionY(draftId, 0.7));
    await waitForUndoHistory();
    await editor.close();

    const recorder = open(draftId);
    await runRecorderHistory(draftId, recorder.store, 'undo', recorder.failed);
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id, b.id]);
    expect(clipRows(draftId)[0]).toMatchObject({ editState: null, captionEdit: null });
    expect(present(draftId).captionY).toBeNull();
    await runRecorderHistory(draftId, recorder.store, 'redo', recorder.failed);
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([b.id, a.id]);
    expect(JSON.parse(clipRows(draftId)[1].editState!)).toMatchObject({ speed: 2 });
    expect(clipRows(draftId)[1].captionEdit).toBe(caption);
    expect(present(draftId).captionY).toBe(0.7);
    expect(recorder.failed).not.toHaveBeenCalled();
  });

  it('records only successful recorder reorders and keeps intervening steps in chronological order', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const b = await add(draftId, 'b');
    const first = open(draftId);
    const run = (action: 'undo' | 'redo' | string[]) =>
      runRecorderHistory(draftId, first.store, action, first.failed);
    const past = first.store.getState().past;
    await expect(run([a.id, b.id])).resolves.toBe(true);
    expect(first.store.getState().past).toBe(past);

    const failOrder = jest
      .spyOn(draftFunctions, 'reorderSegments')
      .mockRejectedValueOnce(new Error('Draft is locked.'));
    await expect(run([b.id, a.id])).resolves.toBe(false);
    expect(first.failed).toHaveBeenCalledWith(expect.any(Error));
    expect(first.store.getState().past).toBe(past);
    failOrder.mockRestore();

    const moving = run([b.id, a.id]);
    await expect(run('undo')).resolves.toBe(false); // Same-event repeat before the toolbar redraws.
    await expect(moving).resolves.toBe(true);
    const c = await add(draftId, 'c');
    first.store.recordAdded([b.id, c.id]); // Covered editor resumes across the recorder reorder.
    await run('undo');
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([b.id, a.id]);
    await run('undo');
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id, b.id]);
  });

  it('rejects a matching saved checkpoint whose addition names another draft’s live clip', async () => {
    const draftA = await createDraft();
    const a = await add(draftA, 'a');
    const draftB = await createDraft();
    const b = await add(draftB, 'b');
    const beforeA = clipRows(draftA);
    const beforeB = clipRows(draftB);
    conn.runSync(
      'UPDATE drafts SET undo_history = ? WHERE id = ?',
      JSON.stringify({
        version: 1,
        checkpoint: historyCheckpoint(expoDb, draftA),
        past: [{ kind: 'added', ids: [b.id], taken: null }],
        future: [],
      }),
      draftA,
    );
    jest.spyOn(console, 'warn').mockImplementationOnce(() => {});

    const editorA = open(draftA);
    expect(editorA.store.getState().past).toEqual([]);
    await waitForUndoHistory();
    expect(saved(draftA)).toBeNull();
    expect(clipRows(draftA)).toEqual(beforeA);
    expect(clipRows(draftB)).toEqual(beforeB);
    expect(existsSync(a.absolute)).toBe(true);
    expect(existsSync(b.absolute)).toBe(true);
  });

  it('rejects a foreign structural clip ID introduced after a valid session hydrates', async () => {
    const draftA = await createDraft();
    const a = await add(draftA, 'a');
    const original = open(draftA);
    original.store.recordAdded([a.id]);
    await waitForUndoHistory();
    await original.close();
    const draftB = await createDraft();
    const b = await add(draftB, 'b');
    const editorA = open(draftA);
    await waitForUndoHistory();
    const step = editorA.store.getState().past.at(-1);
    if (step?.kind !== 'added') throw new Error('Expected the hydrated addition.');
    const beforeA = clipRows(draftA);
    const beforeB = clipRows(draftB);
    step.ids = [b.id];

    editorA.store.undo(present(draftA), (diff) => apply(draftA, diff));
    await editorA.store.settled();
    expect(editorA.failed).toHaveBeenCalledWith('undo', expect.anything());
    expect(clipRows(draftA)).toEqual(beforeA);
    expect(clipRows(draftB)).toEqual(beforeB);
    expect(existsSync(a.absolute)).toBe(true);
    expect(existsSync(b.absolute)).toBe(true);
    // Leave the fixture's saved state valid for the next simulated library launch.
    step.ids = [a.id];
    editorA.store.close();
    await waitForUndoHistory();
  });

  it('restores both edit stacks from disk after each editor session retires', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    first.store.record(present(draftId), null);
    writeEdit(a.id, speedEdit, draftId);
    await waitForUndoHistory();
    expect(saved(draftId)?.past).toHaveLength(2);
    await first.close();

    const reopened = open(draftId);
    expect(reopened.session).not.toBe(first.session);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)[0].editState).toBeNull();
    expect(saved(draftId)?.future).toHaveLength(1);
    await reopened.close();

    const restarted = open(draftId);
    restarted.store.redo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(JSON.parse(clipRows(draftId)[0].editState!).speed).toBe(2);
    expect(saved(draftId)?.past).toHaveLength(2);
    expect(saved(draftId)?.future).toHaveLength(0);
  });

  it('retains a completely cleaned project and its source after close/reopen and media sweep', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'cleaned');
    const first = open(draftId);
    const row = (await segmentsForDraft(draftId))[0];
    await cutTranscriptRanges(draftId, [
      {
        clipId: row.id,
        sourceKey: renderKey(row),
        captionKey: row.captionEdit,
        fps: 30,
        ranges: [{ startMs: 0, endMs: row.durationMs }],
      },
    ]);
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([]);
    expect(first.store.getState().keepEmptyOpen).toBe(true);
    expect(hasRetainedUndo(draftId)).toBe(true);
    await first.close();
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(a.absolute)).toBe(true);
    expect(hasRetainedUndo(draftId)).toBe(true);
    const reopened = open(draftId);
    expect(reopened.store.getState().keepEmptyOpen).toBe(true);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId).map((row) => row.id)).toEqual([a.id]);
    reopened.store.redo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([]);
    await reopened.close();
  });

  it('keeps ambiguous older rowless receipts and their media as recovery inputs', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'older-cleanup');
    const first = open(draftId);
    const original = (await segmentsForDraft(draftId))[0];
    await cutTranscriptRanges(draftId, [
      {
        clipId: original.id,
        sourceKey: renderKey(original),
        captionKey: original.captionEdit,
        fps: 30,
        ranges: [{ startMs: 0, endMs: 1000 }],
      },
    ]);
    await waitForUndoHistory();
    await first.close();
    const older = saved(draftId)!;
    const step = older.past.at(-1);
    if (step?.kind !== 'added' || !step.splits) throw new Error('Expected cleanup receipt.');
    for (const split of step.splits) {
      delete split.fullyRemoved;
      delete split.appliedIds;
    }
    conn.runSync('UPDATE drafts SET undo_history = ? WHERE id = ?', JSON.stringify(older), draftId);
    const reopened = open(draftId);
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(reopened.failed).toHaveBeenCalledWith(
      'undo',
      expect.objectContaining({ message: expect.stringContaining('retained for recovery') }),
    );
    expect(clipRows(draftId)).toEqual([]);
    expect(saved(draftId)).toEqual(older);
    expect(hasRetainedUndo(draftId)).toBe(true);
    await reopened.close();
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(a.absolute)).toBe(true);
    expect(saved(draftId)).toEqual(older);
  });

  it.each(['whole beat', 'interior'])(
    'keeps accepted large-caption %s cleanup Undo and Redo after separate session reloads',
    async (cut) => {
      const draftId = await createDraft();
      const a = await add(draftId, 'caption-cleanup');
      const caption = JSON.stringify({
        file: a.relative,
        words: [{ text: 'kept', t0: 0, t1: 20 }],
        customMetadata: 'x'.repeat(400 * 1024),
      });
      conn.runSync('UPDATE segments SET caption_edit = ? WHERE id = ?', caption, a.id);
      const original = (await segmentsForDraft(draftId))[0];
      const first = open(draftId);
      jest.spyOn(video, 'generateThumbnailFile').mockImplementation(async (_, output) => {
        const absolute = fileURLToPath(output);
        mkdirSync(dirname(absolute), { recursive: true });
        writeFileSync(absolute, 'generated cover');
        return true;
      });
      await cutTranscriptRanges(draftId, [
        {
          clipId: original.id,
          sourceKey: renderKey(original),
          captionKey: caption,
          fps: 30,
          ranges:
            cut === 'whole beat' ? [{ startMs: 0, endMs: 1000 }] : [{ startMs: 400, endMs: 600 }],
        },
      ]);
      await waitForUndoHistory();
      // Finish actual derived covers before Undo, so replay budgeting also covers this timing.
      await new Promise<void>((resolve) => setImmediate(resolve));
      const applied = await segmentsForDraft(draftId);
      expect(applied).toHaveLength(cut === 'whole beat' ? 0 : 2);
      expect(applied.every((row) => row.thumbnail?.includes('.cover.'))).toBe(true);
      expect(saved(draftId)?.past.at(-1)).toMatchObject({
        kind: 'added',
        ids: applied.map((row) => row.id),
      });
      await first.close();

      const undo = open(draftId);
      undo.store.undo(present(draftId), (diff) => apply(draftId, diff));
      await waitForUndoHistory();
      expect((await segmentsForDraft(draftId))[0]).toEqual(original);
      expect(saved(draftId)?.future).toHaveLength(1);
      expect(saved(draftId)?.checkpoint).toBe(historyCheckpoint(expoDb, draftId));
      const future = saved(draftId)!.future[0];
      expect(
        future.kind === 'added' && future.taken?.rows.every((row) => row.thumbnail === null),
      ).toBe(true);
      expect(Buffer.byteLength(JSON.stringify(saved(draftId)))).toBeLessThan(
        HISTORY_MAX_JSON_BYTES,
      );
      const journal = conn.getFirstSync<{ value: string }>(
        "SELECT value FROM settings WHERE key = 'drafts.heldForRedo'",
      );
      for (const row of applied) expect(JSON.parse(journal!.value)).toContain(row.thumbnail);
      expect(undo.failed).not.toHaveBeenCalled();
      await undo.close();

      const redo = open(draftId);
      expect(redo.store.getState().future).toHaveLength(1);
      redo.store.redo(present(draftId), (diff) => apply(draftId, diff));
      await waitForUndoHistory();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const redone = await segmentsForDraft(draftId);
      expect(redone.map((row) => ({ ...row, thumbnail: null }))).toEqual(
        applied.map((row) => ({ ...row, thumbnail: null })),
      );
      expect(redone.every((row) => row.thumbnail?.includes('.cover.'))).toBe(true);
      expect(saved(draftId)?.past.at(-1)).toMatchObject({
        kind: 'added',
        ids: applied.map((row) => row.id),
      });
      expect(saved(draftId)?.future).toEqual([]);
      expect(redo.failed).not.toHaveBeenCalled();
      expect(existsSync(a.absolute)).toBe(true);
      await redo.close();
    },
  );

  it('rolls Undo back when later ASR results would evict its reciprocal Redo', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'late-asr');
    const first = open(draftId);
    const original = (await segmentsForDraft(draftId))[0];
    const cut = await cutTranscriptRanges(draftId, [
      {
        clipId: original.id,
        sourceKey: renderKey(original),
        captionKey: original.captionEdit,
        fps: 30,
        ranges: [{ startMs: 400, endMs: 600 }],
      },
    ]);
    await waitForUndoHistory();
    // A background ASR job finishes after acceptance, without changing the timeline checkpoint.
    conn.runSync(
      'INSERT INTO clip_transcripts (segment_id, model, file, status, words, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      cut.ids[0],
      'base',
      a.relative,
      'done',
      JSON.stringify([{ text: 'x'.repeat(HISTORY_MAX_JSON_BYTES), t0: 0, t1: 20 }]),
      1,
    );
    const rows = await segmentsForDraft(draftId);
    const transcripts = conn.getAllSync(
      'SELECT * FROM clip_transcripts WHERE segment_id = ?',
      cut.ids[0],
    );
    const before = saved(draftId);
    const draft = conn.getFirstSync(
      'SELECT last_modified,last_clip_number FROM drafts WHERE id = ?',
      draftId,
    );
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(first.failed).toHaveBeenCalledWith(
      'undo',
      expect.objectContaining({
        message: expect.stringContaining('too large to keep Undo and Redo'),
      }),
    );
    expect(await segmentsForDraft(draftId)).toEqual(rows);
    expect(
      conn.getAllSync('SELECT * FROM clip_transcripts WHERE segment_id = ?', cut.ids[0]),
    ).toEqual(transcripts);
    expect(saved(draftId)).toEqual(before);
    expect(
      conn.getFirstSync('SELECT last_modified,last_clip_number FROM drafts WHERE id = ?', draftId),
    ).toEqual(draft);
    expect(first.store.getState().past.at(-1)).toMatchObject({ kind: 'added', splits: cut.splits });
    expect(existsSync(a.absolute)).toBe(true);
    await first.close();

    const reopened = open(draftId);
    expect(reopened.store.getState().past.at(-1)).toMatchObject({
      kind: 'added',
      splits: cut.splits,
    });
    expect(clipRows(draftId).map((row) => row.id)).toEqual(cut.ids);
    await reopened.close();
  });

  it('keeps an undone addition recoverable after deleting A and reopening an empty draft', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    const x = await add(draftId, 'x');
    const captionEdit = JSON.stringify({
      file: x.relative,
      words: [{ text: 'kept', t0: 0, t1: 40 }],
    });
    conn.runSync(
      'UPDATE segments SET edit_state = ?, caption_edit = ?, added_at = ? WHERE id = ?',
      speedEdit,
      captionEdit,
      123456789,
      x.id,
    );
    conn.runSync(
      'INSERT INTO clip_transcripts (segment_id, model, file, status, words, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      x.id,
      'tiny',
      x.relative,
      'done',
      '[{"text":"transcript"}]',
      1,
    );
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    await deleteSegment(a.id);
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([]);
    expect(hasRetainedUndo(draftId)).toBe(true);
    const dormant = saved(draftId)?.future.at(-1);
    if (dormant?.kind !== 'added' || !dormant.taken) throw new Error('Expected dormant addition.');
    expect(dormant.taken.rows[0].addedAt).toBe(123456789);
    await first.close();
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(x.absolute)).toBe(true);

    const reopened = open(draftId);
    expect(reopened.store.getState().keepEmptyOpen).toBe(true);
    reopened.store.redo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([{ id: x.id, editState: speedEdit, captionEdit }]);
    expect(
      conn.getFirstSync<{ addedAt: number }>(
        'SELECT added_at AS addedAt FROM segments WHERE id = ?',
        x.id,
      )?.addedAt,
    ).toBe(123456789);
    expect(
      conn.getFirstSync<{ words: string }>(
        'SELECT words FROM clip_transcripts WHERE segment_id = ?',
        x.id,
      )?.words,
    ).toBe('[{"text":"transcript"}]');
    expect(existsSync(x.absolute)).toBe(true);
  });

  it.each(['undo', 'redo'] as const)(
    'rolls back addition %s if its atomic checkpoint fails',
    async (direction) => {
      const draftId = await createDraft();
      const first = open(draftId);
      const x = await add(draftId, 'x');
      first.store.recordAdded([x.id]);
      await waitForUndoHistory();
      if (direction === 'redo') {
        first.store.undo(present(draftId), (diff) => apply(draftId, diff));
        await waitForUndoHistory();
      }
      const beforeRows = clipRows(draftId);
      const beforeHistory = saved(draftId);
      conn.execSync(
        `CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts BEGIN SELECT RAISE(ABORT, 'checkpoint failed'); END`,
      );
      first.store[direction](present(draftId), (diff) => apply(draftId, diff));
      await first.store.settled();
      expect(clipRows(draftId)).toEqual(beforeRows);
      expect(saved(draftId)).toEqual(beforeHistory);
      expect(first.failed).toHaveBeenCalledWith(direction, expect.anything());
      expect(existsSync(x.absolute)).toBe(true);
      conn.execSync('DROP TRIGGER reject_undo_checkpoint');
      await waitForUndoHistory();
    },
  );

  it('discards an interrupted ordinary-write checkpoint without changing current rows', async () => {
    const draftId = await createDraft();
    const a = await add(draftId, 'a');
    const first = open(draftId);
    first.store.record(present(draftId), null);
    writeEdit(a.id, speedEdit, draftId);
    await waitForUndoHistory();
    await first.close();
    conn.runSync('UPDATE segments SET edit_state = NULL WHERE id = ?', a.id);

    const reopened = open(draftId);
    expect(reopened.store.getState().past).toEqual([]);
    await waitForUndoHistory();
    expect(clipRows(draftId)[0].editState).toBeNull();
    expect(saved(draftId)).toBeNull();
  });

  it('does not checkpoint optimistic stacks after a queued caption write fails', async () => {
    const draftId = await createDraft();
    await add(draftId, 'a');
    const first = open(draftId);
    await waitForUndoHistory();
    first.store.record(present(draftId), null);
    await trackDraftWrite(draftId, Promise.reject(new Error('caption disk failure'))).catch(
      () => {},
    );
    await waitForUndoHistory();
    expect(first.store.getState().past).toEqual([]);
    expect(saved(draftId)).toBeNull();
  });

  it.each(['edit', 'order', 'caption', 'position'] as const)(
    'invalidates only draft A when its %s fails, preserving draft B’s saved Redo and video',
    async (operation) => {
      const draftA = await createDraft();
      const a = await add(draftA, 'a');
      const a2 = await add(draftA, 'a2');
      const editorA = open(draftA);
      const draftB = await createDraft();
      const editorB = open(draftB);
      const b = await add(draftB, 'b');
      editorB.store.recordAdded([b.id]);
      await waitForUndoHistory();
      editorB.store.undo(present(draftB), (diff) => apply(draftB, diff));
      await waitForUndoHistory();
      const beforeB = saved(draftB);
      expect(beforeB?.future).toHaveLength(1);

      editorA.store.record(present(draftA), null);
      switch (operation) {
        case 'edit':
          writeEdit(a.id, 'unusable edit', draftA);
          break;
        case 'order':
          conn.execSync(
            `CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF sort_order ON segments WHEN OLD.draft_id = '${draftA}' BEGIN SELECT RAISE(ABORT, 'order write failed'); END`,
          );
          writeOrder([a2.id, a.id], draftA);
          break;
        case 'caption':
          conn.execSync(
            `CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF caption_edit ON segments WHEN OLD.draft_id = '${draftA}' BEGIN SELECT RAISE(ABORT, 'caption write failed'); END`,
          );
          await trackDraftWrite(
            draftA,
            setCaptionEdits(new Map([[a.id, JSON.stringify({ file: a.relative, words: [] })]])),
          ).catch(() => {});
          break;
        case 'position':
          conn.execSync(
            `CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF caption_y ON drafts WHEN OLD.id = '${draftA}' BEGIN SELECT RAISE(ABORT, 'caption position write failed'); END`,
          );
          await trackDraftWrite(draftA, setCaptionY(draftA, 0.7)).catch(() => {});
          break;
      }
      await waitForUndoHistory();
      expect(editorA.store.getState().past).toEqual([]);
      expect(saved(draftA)).toBeNull();
      // Closing B forces another checkpoint after A's failure, where a global failure epoch
      // would have discarded B's unrelated dormant addition and its media.
      await editorB.close();
      expect(saved(draftB)).toEqual(beforeB);
      expect(existsSync(b.absolute)).toBe(true);

      const reopenedB = open(draftB);
      expect(reopenedB.store.getState().future).toHaveLength(1);
      reopenedB.store.redo(present(draftB), (diff) => apply(draftB, diff));
      await waitForUndoHistory();
      expect(clipRows(draftB).map((row) => row.id)).toEqual([b.id]);
      expect(existsSync(b.absolute)).toBe(true);
    },
  );

  it('evicts a dormant redo whose source video is missing on reopen', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const x = await add(draftId, 'x');
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    await first.close();
    rmSync(x.absolute);

    const reopened = open(draftId);
    expect(reopened.store.getState().future).toEqual([]);
    await waitForUndoHistory();
    expect(saved(draftId)).toBeNull();
    expect(clipRows(draftId)).toEqual([]);
  });

  it('reuses an in-flight Undo when the editor closes and immediately reopens', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const x = await add(draftId, 'x');
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    let complete!: () => void;
    const pending = new Promise<void>((resolve) => {
      complete = resolve;
    });
    const original = draftFunctions.takeOutSegments;
    jest.spyOn(draftFunctions, 'takeOutSegments').mockImplementation(async (...args) => {
      await pending;
      return original(...args);
    });

    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    const closing = first.close();
    const reopened = open(draftId);
    expect(reopened.session).toBe(first.session);
    complete();
    await closing;
    await waitForUndoHistory();

    expect(clipRows(draftId)).toEqual([]);
    expect(saved(draftId)?.future).toHaveLength(1);
    expect(reopened.store.getState().future).toHaveLength(1);
    expect(existsSync(x.absolute)).toBe(true);
  });

  it('releases redo-only files after a new addition invalidates a reopened redo stack', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const x = await add(draftId, 'x');
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    await first.close();

    const reopened = open(draftId);
    const y = await add(draftId, 'y');
    reopened.store.recordAdded([y.id]);
    await waitForUndoHistory();

    expect(existsSync(x.absolute)).toBe(false);
    expect(existsSync(y.absolute)).toBe(true);
    expect(saved(draftId)?.future).toHaveLength(0);
    expect(clipRows(draftId).map((row) => row.id)).toEqual([y.id]);
  });

  it('journals evicted redo media again if a launch already cleared its original cleanup note', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const x = await add(draftId, 'x');
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    await first.close();

    // Launch retains saved Redo's file but consumes the earlier take-out cleanup journal.
    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(x.absolute)).toBe(true);
    expect(
      conn.getFirstSync('SELECT value FROM settings WHERE key = ?', 'drafts.heldForRedo'),
    ).toBeNull();
    const reopened = open(draftId);
    await waitForUndoHistory();
    // Simulate stopping after the replacement checkpoint and before either cleanup runs.
    const dropTaken = jest.spyOn(draftFunctions, 'dropTakenOut').mockResolvedValue();
    const dropFiles = jest.spyOn(draftFunctions, 'dropHistoryFiles').mockResolvedValue();
    const deleteFile = jest.spyOn(fileStore, 'deleteSegmentFile').mockImplementation(() => {});
    const y = await add(draftId, 'y');
    reopened.store.recordAdded([y.id]);
    await waitForUndoHistory();

    expect(saved(draftId)?.future).toHaveLength(0);
    expect(existsSync(x.absolute)).toBe(true);
    const journal = conn.getFirstSync<{ value: string }>(
      'SELECT value FROM settings WHERE key = ?',
      'drafts.heldForRedo',
    );
    expect(JSON.parse(journal?.value ?? '[]')).toContain(x.relative);
    dropTaken.mockRestore();
    dropFiles.mockRestore();
    deleteFile.mockRestore();

    dropHeldFiles(referencedMediaPaths(expoDb));
    expect(existsSync(x.absolute)).toBe(false);
    expect(existsSync(y.absolute)).toBe(true);
  });

  it('evicts oversized dormant video and releases its hold after the replacement checkpoint', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const x = await add(draftId, 'x');
    // Sparse fixture: exercise real file sizes without allocating or reading a large video.
    truncateSync(x.absolute, HISTORY_MAX_MEDIA_BYTES + 1);
    first.store.recordAdded([x.id]);
    await waitForUndoHistory();
    expect(existsSync(x.absolute)).toBe(true);

    first.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();

    expect(first.store.getState().future).toEqual([]);
    expect(saved(draftId)).toBeNull();
    expect(hasRetainedUndo(draftId)).toBe(false);
    expect(existsSync(x.absolute)).toBe(false);
  });

  it('retains a closed image batch until its final commit, then checkpoints and retires it', async () => {
    const draftId = await createDraft();
    const first = open(draftId);
    const batch = 'import-images';
    await first.store.beginBatch(batch);
    const x = await add(draftId, 'x');
    first.store.recordAdded([x.id], [], batch);
    await waitForUndoHistory();
    await first.close();

    expect(editorUndoSession(draftId)).toBe(first.session);
    expect(first.store.getState().batchOpen).toBe(true);
    // An image already preparing can finish after React closes the editor.
    const y = await add(draftId, 'y');
    first.store.recordAdded([y.id], [], batch);
    first.store.endBatch(batch);
    await waitForUndoHistory();

    const reopened = open(draftId);
    expect(reopened.session).not.toBe(first.session);
    expect(reopened.store.getState().batchOpen).toBe(false);
    expect(saved(draftId)?.past).toHaveLength(1);
    expect(saved(draftId)?.past[0]).toMatchObject({ kind: 'added', ids: [x.id, y.id] });
    reopened.store.undo(present(draftId), (diff) => apply(draftId, diff));
    await waitForUndoHistory();
    expect(clipRows(draftId)).toEqual([]);
    expect(existsSync(x.absolute)).toBe(true);
    expect(existsSync(y.absolute)).toBe(true);
  });

  it.each(['caption', 'transcript'] as const)(
    'keeps history cleanup from deleting a file referenced only by a live %s',
    async (reference) => {
      const draftId = await createDraft();
      const a = await add(draftId, 'a');
      const retained = file(draftId, `${draftId}-earlier-source`);
      if (reference === 'caption') {
        await setCaptionEdits(
          new Map([[a.id, JSON.stringify({ file: retained.relative, words: [] })]]),
        );
      } else {
        conn.runSync(
          'INSERT INTO clip_transcripts (segment_id, model, file, status, words, created_at) VALUES (?, ?, ?, ?, ?, ?)',
          a.id,
          'tiny',
          retained.relative,
          'done',
          '[]',
          1,
        );
      }

      await draftFunctions.dropHistoryFiles([retained.relative]);
      expect(existsSync(retained.absolute)).toBe(true);

      if (reference === 'caption') await setCaptionEdits(new Map([[a.id, null]]));
      else conn.runSync('DELETE FROM clip_transcripts WHERE segment_id = ?', a.id);
      await draftFunctions.dropHistoryFiles([retained.relative]);
      expect(existsSync(retained.absolute)).toBe(false);
      expect(existsSync(a.absolute)).toBe(true);
    },
  );
});

describe('choose a hook', () => {
  it.each(['whole beat', 'excerpt'])(
    'preserves hand-edited merged captions on direct Export (%s)',
    async (kind) => {
      const id = await createDraft();
      for (const [suffix, durationMs] of [
        ['context', 16000],
        ['demo', 8000],
      ] as const) {
        const clip = id + '-' + suffix;
        await addSegment(id, { id: clip, originalFilename: file(id, clip).relative, durationMs });
      }
      const before = await segmentsForDraft(id);
      const lines = [
        { text: 'Context', t0: 15, t1: 55 },
        { text: 'Setup', t0: 1610, t1: 1650 },
        { text: 'Proof', t0: 1850, t1: 1890 },
        { text: 'Close', t0: 2250, t1: 2290 },
      ];
      const excerpt = kind === 'excerpt';
      conn.runSync(
        'INSERT INTO draft_transcripts (draft_id, signature, edited_lines) VALUES (?, ?, ?)',
        id,
        (excerpt ? '2|' : '') + segmentSignature(before),
        JSON.stringify(lines),
      );
      const captions = async () =>
        composeCaptions(await segmentsForDraft(id), new Map()).lines.map(({ text, t0 }) => [
          text,
          t0,
        ]);
      await expect(
        draftFunctions.promoteHook(id, before[1].id, undefined, 'stale preview'),
      ).rejects.toThrow('changed');
      expect(await segmentsForDraft(id)).toEqual(before);
      expect(
        conn.getFirstSync('SELECT edited_lines FROM draft_transcripts WHERE draft_id = ?', id),
      ).toEqual({ edited_lines: JSON.stringify(lines) });
      await draftFunctions.promoteHook(
        id,
        before[1].id,
        excerpt ? { startMs: 2000, endMs: 5000 } : undefined,
      );
      // Export mounts the captions reader only after the hook gate has cleared.
      await adoptMergedCaptionEdit(id);
      expect(await captions()).toEqual(
        excerpt
          ? [
              ['Proof', 50],
              ['Context', 315],
              ['Setup', 1910],
              ['Close', 2250],
            ]
          : [
              ['Setup', 10],
              ['Proof', 250],
              ['Close', 650],
              ['Context', 815],
            ],
      );
      expect(saved(id)?.past).toHaveLength(3);
      const undo = open(id);
      expect(await runRecorderHistory(id, undo.store, 'undo', undo.failed)).toBe(true);
      await undo.close();
      expect(await captions()).toEqual(lines.map(({ text, t0 }) => [text, t0]));
    },
  );

  it.each([false, true])(
    'releases hook media for draft deletion (editor open: %s)',
    async (editing) => {
      const id = await createDraft();
      const first = await add(id, 'first');
      const demo = await add(id, 'demo');
      const active = editing ? open(id) : null;
      await draftFunctions.promoteHook(id, first.id);
      await draftFunctions.promoteHook(id, demo.id, { startMs: 250, endMs: 750 });
      await active?.close();
      expect(saved(id)?.past).toHaveLength(4);
      expect(isMediaHeld(first.relative)).toBe(false);
      expect(isMediaHeld(demo.relative)).toBe(false);
      expect(existsSync(demo.absolute)).toBe(true);
      await draftFunctions.deleteDraft(id);
      expect(existsSync(first.absolute)).toBe(false);
      expect(existsSync(demo.absolute)).toBe(false);
    },
  );

  it('accepts a ten-second excerpt at fractional speed after projecting back to the source clock', async () => {
    const id = await createDraft();
    const source = id + '-clip';
    await addSegment(id, {
      id: source,
      originalFilename: file(id, source).relative,
      durationMs: 35000,
      editedDurationMs: 30000,
      editState: JSON.stringify({
        ...JSON.parse(speedEdit),
        startMs: 2000,
        endMs: 35000,
        speed: 1.1,
      }),
    });
    await draftFunctions.promoteHook(id, source, { startMs: 13500, endMs: 23500 });
    const promoted = await segmentsForDraft(id);
    expect(promoted[0].editedDurationMs).toBe(10000);
    expect(evaluateCut(promoted).openingHook).toBe(promoted[0]);
    expect(evaluateCut(promoted).needsHook).toBe(false);
    await draftFunctions.promoteHook(id, promoted[0].id, { startMs: 0, endMs: 10000 });
    expect(await segmentsForDraft(id)).toEqual(promoted);
  });

  it('replaces the opening with a whole long beat and replays both choices after reopening', async () => {
    const id = await createDraft({ tutorFormat: 'pull-request' });
    const a = await add(id, 'a');
    const b = await add(id, 'b');
    const source = id + '-c';
    await addSegment(id, {
      id: source,
      originalFilename: file(id, source).relative,
      durationMs: 46000,
      editedDurationMs: 21000,
      editState: JSON.stringify({ ...JSON.parse(speedEdit), startMs: 2000, endMs: 44000 }),
    });
    const c = (await segmentsForDraft(id))[2];
    const order = async () => (await segmentsForDraft(id)).map((s) => [s.id, s.isHook]);
    const active = open(id);
    await draftFunctions.promoteHook(id, a.id);
    const first = [
      [a.id, true],
      [b.id, null],
      [c.id, null],
    ];
    expect(await order()).toEqual(first);
    await draftFunctions.promoteHook(id, c.id, undefined, renderKey(c));
    await active.close();
    const promoted = await segmentsForDraft(id);
    expect(promoted[0]).toEqual({ ...c, order: 0, isHook: true });
    expect(evaluateCut(promoted)).toMatchObject({ durationMs: 23000, needsHook: false });
    const second = [
      [c.id, true],
      [a.id, null],
      [b.id, null],
    ];
    expect(await order()).toEqual(second);
    expect(saved(id)?.past).toHaveLength(5);
    const replay = async (direction: 'undo' | 'redo') => {
      const next = open(id);
      expect(await runRecorderHistory(id, next.store, direction, next.failed)).toBe(true);
      await next.close();
      expect(next.failed).not.toHaveBeenCalled();
    };
    await replay('undo');
    expect(await order()).toEqual(first);
    await replay('undo');
    expect(await order()).toEqual([
      [a.id, null],
      [b.id, null],
      [c.id, null],
    ]);
    await replay('redo');
    await replay('redo');
    expect(await order()).toEqual(second);
    await deleteTimelineClip(id, c.id);
    expect(await order()).toEqual([
      [a.id, null],
      [b.id, null],
    ]);
    await replay('undo');
    expect(await order()).toEqual(second);
  });

  it('moves a middle excerpt in playback time exactly once, preserving trims, speed, captions and order', async () => {
    const id = await createDraft();
    const a = await add(id, 'opening');
    const sourceId = id + '-demo';
    const media = file(id, sourceId);
    const captionEdit = JSON.stringify({
      file: media.relative,
      words: [{ text: 'proof', t0: 800, t1: 900 }],
    });
    await addSegment(id, {
      id: sourceId,
      originalFilename: media.relative,
      durationMs: 32000,
      editedDurationMs: 14000,
      editState: JSON.stringify({ ...JSON.parse(speedEdit), startMs: 2000, endMs: 30000 }),
      captionEdit,
    });
    const c = await add(id, 'end');
    const before = await segmentsForDraft(id);
    await draftFunctions.promoteHook(id, sourceId, { startMs: 3000, endMs: 7000 });
    const applied = await segmentsForDraft(id);
    expect(applied.map((r) => r.id)).toEqual([
      expect.any(String),
      a.id,
      sourceId,
      expect.any(String),
      c.id,
    ]);
    const pieces = applied.filter((r) => r.originalFilename === media.relative);
    expect(
      pieces.map((r) => {
        const { startMs, endMs, speed } = JSON.parse(r.editState!);
        return [startMs, endMs, speed, r.editedDurationMs, r.isHook];
      }),
    ).toEqual([
      [8000, 16000, 2, 4000, true],
      [2000, 8000, 2, 3000, null],
      [16000, 30000, 2, 7000, null],
    ]);
    expect(
      pieces.every((r) => r.captionEdit === captionEdit && r.voiceoverLineage === sourceId),
    ).toBe(true);
    expect(saved(id)?.past).toHaveLength(4);
    const undo = open(id);
    expect(await runRecorderHistory(id, undo.store, 'undo', undo.failed)).toBe(true);
    await undo.close();
    // Replay preserves relative order. SQLite slots can have gaps after Undo.
    const timeline = async () => (await segmentsForDraft(id)).map((s, order) => ({ ...s, order }));
    expect(await timeline()).toEqual(before);
    const redo = open(id);
    expect(await runRecorderHistory(id, redo.store, 'redo', redo.failed)).toBe(true);
    await redo.close();
    expect(await timeline()).toEqual(applied);
  });

  it('rejects a stale preview even when the source still fits the selected range', async () => {
    const id = await createDraft();
    const a = await add(id, 'a');
    const [preview] = await segmentsForDraft(id);
    const active = open(id);
    active.store.record(present(id), null);
    writeEdit(a.id, speedEdit, id);
    await expect(
      draftFunctions.promoteHook(id, a.id, { startMs: 0, endMs: 300 }, renderKey(preview)),
    ).rejects.toThrow('Preview the hook again');
    await active.close();
    expect((await segmentsForDraft(id)).map((s) => [s.isHook, s.editedDurationMs])).toEqual([
      [null, 500],
    ]);
  });

  it('refuses a whole beat with no playback time or an upload lock without changing Undo', async () => {
    const id = await createDraft();
    const source = id + '-empty';
    await addSegment(id, {
      id: source,
      originalFilename: file(id, source).relative,
      durationMs: 0,
    });
    const playable = await add(id, 'playable');
    const before = await segmentsForDraft(id);
    const history = saved(id);
    await expect(draftFunctions.promoteHook(id, source)).rejects.toThrow('changed');
    conn.runSync(
      "INSERT INTO upload_jobs (draft_id, state, client_key, draft_key, merged_signature, sent_at) VALUES (?, 'uploading', 'hook-client', 'draft', 'sig', 1)",
      id,
    );
    await expect(draftFunctions.promoteHook(id, playable.id)).rejects.toMatchObject({
      code: 'draft.locked',
    });
    expect(await segmentsForDraft(id)).toEqual(before);
    expect(saved(id)).toEqual(history);
  });

  it('refuses overlong or stale excerpts and rolls back a failed checkpoint before touching the cut', async () => {
    const id = await createDraft();
    const source = id + '-clip';
    await addSegment(id, {
      id: source,
      originalFilename: file(id, source).relative,
      durationMs: 14000,
    });
    const before = await segmentsForDraft(id);
    const history = saved(id);
    await expect(
      draftFunctions.promoteHook(id, source, { startMs: 0, endMs: 10001 }),
    ).rejects.toThrow('10 seconds');
    await expect(
      draftFunctions.promoteHook(id, source, { startMs: 6000, endMs: 14001 }),
    ).rejects.toThrow('changed');
    conn.execSync(
      "CREATE TRIGGER reject_undo_checkpoint BEFORE UPDATE OF undo_history ON drafts BEGIN SELECT RAISE(ABORT, 'Unavailable'); END",
    );
    await expect(
      draftFunctions.promoteHook(id, source, { startMs: 0, endMs: 10000 }),
    ).rejects.toThrow();
    expect(await segmentsForDraft(id)).toEqual(before);
    expect(saved(id)).toEqual(history);
    conn.execSync('DROP TRIGGER reject_undo_checkpoint');
    await draftFunctions.promoteHook(id, source, { startMs: 0, endMs: 10000 });
    expect((await segmentsForDraft(id)).map((s) => [s.isHook, s.editedDurationMs])).toEqual([
      [true, 10000],
      [null, 4000],
    ]);
  });
});
