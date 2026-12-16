import { afterAll, afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const fs = jest.requireActual<typeof import('node:fs')>('node:fs');
  const path = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('PRAGMA foreign_keys = ON');
  const dir = path.join(__dirname, '../../drizzle');
  for (const file of fs
    .readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    for (const statement of fs
      .readFileSync(path.join(dir, file), 'utf8')
      .split('--> statement-breakpoint')) {
      if (statement.trim()) conn.execSync(statement);
    }
  }
  return { expoDb: conn, db: drizzle(conn as never) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({ __esModule: true, generateThumbnailFile: async () => true }));
jest.mock('./secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `split-draft-${++n}` };
});
jest.mock('@mieweb/pulse-editor', () => ({}), { virtual: true });

/* eslint-disable import/first -- native stand-ins must load before the database */
import {
  expectClipsAdded,
  onClipsAdded,
  takeClipsAdded,
  takeClipSplits,
  type ClipAnchor,
  type ClipsAdded,
} from '@/core/clip-anchor';
import { env, File } from '@/test-support/expo-fs-node';
import {
  clearUndoAdditionBatch,
  markUndoAdditionBatch,
  registerUndoAdditionOwner,
} from '@/core/undo-additions';
import { heldMediaPaths } from '@/core/media-holds';
import { setClipWriteBarrier } from '@/core/draft-write-barrier';
// eslint-disable-next-line import/no-restricted-paths -- exercise the real DB/history integration
import { createEditorHistory } from '@/features/editor/editor-history-store';
// eslint-disable-next-line import/no-restricted-paths -- Split's availability over stored halves
import { canSplitAtPlayhead, clipSplitAnchor } from '@/features/editor/clip-split';
import { engineLayout } from '@/test-support/engine-layout';
// eslint-disable-next-line import/no-restricted-paths -- verify caption projection after a stored cut
import { composeCaptions } from '@/features/transcription/compose';
// eslint-disable-next-line import/no-restricted-paths -- exercise the transcript screen's word operations
import { removeWords, replaceWordText } from '@/features/transcription/caption-edits';
// eslint-disable-next-line import/no-restricted-paths -- verify the real native export contract
import { toMergeClip } from '@/features/export/editor-merge';
// eslint-disable-next-line import/no-restricted-paths -- check what the native export paints after the split
import { makeExportOverlays } from '@/features/export/export-overlays';
// eslint-disable-next-line import/no-restricted-paths -- sample the painted state as the compositor does
import { sampleAt } from '@/features/transcription/overlay-timing';
import { makeFollowTrack } from '@/core/media/callout-follow';
import { stabilizationGeometry } from '@/core/media/stabilization-follow';
import { editCallout } from './callouts';
import { clipRender, effMs, parseEdit, renderKey } from '@/utils/segment-window';
import * as video from '@/utils/video';
import { expoDb } from './client';
import { parseCaptionEdit, serializeCaptionEdit, setCaptionEdits } from './captions';
import {
  addSegment,
  createDraft,
  cutSegmentRange,
  cutTranscriptRanges,
  deleteSegment,
  dropTakenOut,
  editBeatTranscripts,
  insertSegments,
  reorderSegments,
  replaceBeatPicture,
  resetEdit,
  restoreSegments,
  saveBeatTrackingDetails,
  segmentsForDraft,
  setBeatTitle,
  setClipEdit,
  setEditState,
  splitSegment,
  takeOutSegments,
  type TakenOutClips,
} from './drafts';
import type { Segment } from './schema';
import { getClipTranscripts } from './clip-transcripts';
import {
  HISTORY_MAX_JSON_BYTES,
  HISTORY_MAX_MEDIA_BYTES,
  parsePersistedHistory,
} from './persisted-history';
/* eslint-enable import/first */

const conn = expoDb as unknown as {
  runSync: (sql: string, ...params: unknown[]) => unknown;
  getAllSync: <T>(sql: string, ...params: unknown[]) => T[];
  getFirstSync: <T>(sql: string, ...params: unknown[]) => T | null;
};
const ROOT = mkdtempSync(join(tmpdir(), 'pulse-split-insert-'));
let sequence = 0;
const cleanups: (() => void)[] = [];
const retained: TakenOutClips[] = [];
beforeEach(() => {
  env.docDir = join(ROOT, String(++sequence));
  env.cacheDir = join(env.docDir, 'Caches');
  mkdirSync(env.docDir, { recursive: true });
});
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const taken of retained.splice(0)) await dropTakenOut(taken);
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));
const put = (rel: string, contents: string) => {
  const file = join(env.docDir, rel);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, contents);
};
const bytes = (rel: string) => readFileSync(join(env.docDir, rel), 'utf8');
const has = (rel: string) => existsSync(join(env.docDir, rel));
// Covers are derived asynchronously; undo/redo preserves the content rows independently of them.
const contentRows = (rows: readonly Segment[]) => rows.map((row) => ({ ...row, thumbnail: null }));
const edit = {
  startMs: 500,
  endMs: 3500,
  rotation: 1,
  flipped: true,
  crop: null,
  muted: false,
  speed: 2,
};
const transcript = (id: string) =>
  conn.getAllSync<{ model: string; file: string; words: string }>(
    'SELECT model, file, words FROM clip_transcripts WHERE segment_id = ? ORDER BY model',
    id,
  );
async function setup(legacy = false) {
  const d = await createDraft();
  const a = `${d}-a`;
  const video = `drafts/${d}/segments/${a}.mp4`;
  const cover = `drafts/${d}/segments/${a}.cover.1.jpg`;
  put(video, 'original video bytes');
  put(cover, 'original cover bytes');
  const baked = `drafts/${d}/segments/${a}.edited.1.mp4`;
  if (legacy) put(baked, 'baked video bytes');
  const file = legacy ? baked : video;
  await addSegment(d, {
    id: a,
    originalFilename: video,
    durationMs: 4000,
    thumbnail: cover,
    editedFilename: legacy ? baked : null,
    editedDurationMs: legacy ? 3000 : 1500,
    editState: legacy ? null : JSON.stringify(edit),
    captionEdit: JSON.stringify({ file, words: [{ text: 'hello', t0: 100, t1: 200 }] }),
  });
  const b = `${d}-b`;
  await addSegment(d, {
    id: b,
    originalFilename: `drafts/${d}/segments/${b}.mp4`,
    durationMs: 500,
  });
  conn.runSync(
    "INSERT INTO clip_transcripts (segment_id, model, file, status, words) VALUES (?, 'base', ?, 'done', ?)",
    a,
    file,
    '[{"text":"hello","t0":100,"t1":200}]',
  );
  const before = (await segmentsForDraft(d))[0];
  const anchor = (row: Segment = before, sourceMs = 1500, rightId = `${d}-right`): ClipAnchor => ({
    before: row.id,
    split: {
      sourceMs,
      sourceKey: renderKey(row),
      rightId,
      offsetMs: (sourceMs - clipRender(row).inMs) / clipRender(row).speed,
    },
  });
  const heard: ClipsAdded[] = [];
  cleanups.push(
    expectClipsAdded(d),
    onClipsAdded((event) => {
      if (event.draftId === d) {
        heard.push(event);
        if (event.split) retained.push(event.split.before);
      }
    }),
  );
  const object = (suffix = 'x') => {
    const id = `${d}-${suffix}`;
    const originalFilename = `drafts/${d}/segments/${id}.mp4`;
    put(originalFilename, `${suffix} video bytes`);
    return { id, originalFilename, durationMs: 1000 };
  };
  return { d, a, b, before, anchor, heard, object, video, cover, baked };
}

const presentRows = (rows: readonly Segment[]) => ({
  clips: rows.map((row) => ({ id: row.id, editKey: row.editState })),
  captions: new Map(rows.map((row) => [row.id, row.captionEdit])),
  captionY: null,
});

/** Run actual row mutations for both addition steps and the intervening edit snapshots. */
function databaseHistory(
  draftId: string,
  initial?: Parameters<typeof createEditorHistory>[0]['initial'],
) {
  const writes: Promise<void>[] = [];
  const flush = async () => {
    await Promise.all(writes.splice(0));
  };
  const failed = jest.fn();
  const takeOut = jest.fn<typeof takeOutSegments>(takeOutSegments);
  const history = createEditorHistory({
    initial,
    flush,
    takeOut,
    restore: (taken, splits) => restoreSegments(taken, undefined, taken.draftId, splits),
    drop: dropTakenOut,
    failed,
  });
  const apply: Parameters<typeof history.undo>[1] = (diff) => {
    for (const [id, value] of diff.edits) {
      writes.push(value == null ? resetEdit(id) : setEditState(id, value));
    }
    if (diff.order) writes.push(reorderSegments(diff.order));
    if (diff.captions.size) writes.push(setCaptionEdits(diff.captions));
    expect(diff.captionY).toBeUndefined();
  };
  return {
    history,
    apply,
    failed,
    takeOut,
    present: async () => presentRows(await segmentsForDraft(draftId)),
    settled: async () => {
      await history.settled();
      await flush();
    },
  };
}

describe('editing reviewed beat captions', () => {
  const review = (row: Segment) => ({
    clipId: row.id,
    sourceKey: renderKey(row),
    captionKey: row.captionEdit,
    transcript: row.captionEdit ? undefined : transcript(row.id)[0],
  });

  it('clears only the reviewed captions and restores generated and edited wording in one Undo', async () => {
    const t = await setup(true);
    const untouched = t.object('keep');
    await addSegment(t.d, {
      ...untouched,
      captionEdit: JSON.stringify({
        file: untouched.originalFilename,
        words: [{ text: 'keep', t0: 0, t1: 20 }],
      }),
    });
    const before = await segmentsForDraft(t.d);
    const second = before[1];
    put(second.originalFilename, 'second beat video bytes');
    conn.runSync(
      "INSERT INTO clip_transcripts (segment_id, model, file, status, words) VALUES (?, 'base', ?, 'done', ?)",
      second.id,
      second.originalFilename,
      '[{"text":"bogus","t0":0,"t1":20}]',
    );
    const persisted = () =>
      parsePersistedHistory(
        conn.getFirstSync<{ value: string }>(
          'SELECT undo_history AS value FROM drafts WHERE id = ?',
          t.d,
        )?.value,
        t.d,
      )!;
    const earlier = persisted().past.length;
    await editBeatTranscripts(
      t.d,
      before.slice(0, 2).map((row) => ({ ...review(row), words: [] })),
    );
    const after = await segmentsForDraft(t.d);
    expect(after).toEqual(
      before.map((row, i) =>
        i === 2
          ? row
          : {
              ...row,
              captionEdit: JSON.stringify({ file: clipRender(row).file, words: [] }),
            },
      ),
    );
    const models = await getClipTranscripts([t.a, t.b], 'base');
    expect(composeCaptions(after, models).lines.map((line) => line.text)).toEqual(['keep']);
    expect(bytes(t.video)).toBe('original video bytes');
    expect(bytes(t.baked)).toBe('baked video bytes');
    const saved = persisted();
    expect(saved.past).toHaveLength(earlier + 1);
    const h = databaseHistory(t.d, { ...saved, lastOp: null });
    try {
      h.history.undo(await h.present(), h.apply);
      await h.settled();
      const undone = await segmentsForDraft(t.d);
      expect(undone).toEqual(before);
      expect(composeCaptions(undone, models).lines.map((line) => line.text)).toEqual([
        'hello',
        'bogus',
        'keep',
      ]);
      h.history.redo(await h.present(), h.apply);
      await h.settled();
      expect(await segmentsForDraft(t.d)).toEqual(after);
      expect(h.failed).not.toHaveBeenCalled();
    } finally {
      h.history.dispose();
    }
  });

  it('rolls the batch back when the reviewed captions, beat or model result changed', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    const history = () => conn.getFirstSync('SELECT undo_history FROM drafts WHERE id = ?', t.d);
    const prior = history();
    const [first, second] = before.map(review);
    for (const stale of [
      { ...second, captionKey: 'stale captions' },
      { ...second, sourceKey: 'stale clip' },
      { ...second, transcript: { model: 'base', file: before[1].originalFilename, words: '[]' } },
    ]) {
      await expect(
        editBeatTranscripts(
          t.d,
          [first, stale].map((source) => ({ ...source, words: [] })),
        ),
      ).rejects.toThrow(/changed/);
      expect(await segmentsForDraft(t.d)).toEqual(before);
      expect(history()).toEqual(prior);
    }
  });

  it('corrects a word and hides selected words without changing timing, source audio or the original recognition', async () => {
    const t = await setup();
    const originalWords = [
      { text: 'trimmed.', t0: 0, t1: 40, start: true },
      { text: 'My', t0: 50, t1: 90, start: true },
      { text: 'classes.', t0: 100, t1: 210 },
      { text: 'Thank', t0: 215, t1: 225, start: true },
      { text: 'you', t0: 230, t1: 235 },
      { text: 'again.', t0: 240, t1: 260 },
    ];
    const raw = JSON.stringify(originalWords);
    conn.runSync('UPDATE clip_transcripts SET words = ? WHERE segment_id = ?', raw, t.a);
    await setCaptionEdits(new Map([[t.a, null]]));
    const before = await segmentsForDraft(t.d);
    const first = review(before[0]);
    const corrected = replaceWordText(originalWords, 2, 'new glasses.');
    await editBeatTranscripts(t.d, [{ ...first, words: corrected }]);
    const [row] = await segmentsForDraft(t.d);
    const saved = serializeCaptionEdit(t.video, corrected);
    expect(row).toEqual({ ...before[0], captionEdit: saved });
    expect(parseCaptionEdit(saved)?.words.slice(2, 4)).toEqual([
      { text: 'new', t0: 100, t1: 130 },
      { text: 'glasses.', t0: 130, t1: 210 },
    ]);
    const hidden = removeWords(corrected, new Set([1, 4, 5]));
    expect(hidden).toEqual([
      originalWords[0],
      { text: 'new', t0: 100, t1: 130, start: true },
      { text: 'glasses.', t0: 130, t1: 210 },
      { ...originalWords[5], start: true },
    ]);
    // The sheet can apply the next correction immediately using the saved review key.
    await editBeatTranscripts(t.d, [
      { ...first, captionKey: saved, transcript: undefined, words: hidden },
    ]);
    const after = await segmentsForDraft(t.d);
    expect(after[0]).toEqual({ ...before[0], captionEdit: serializeCaptionEdit(t.video, hidden) });
    expect(after.slice(1)).toEqual(before.slice(1));
    const lines = composeCaptions(after, await getClipTranscripts([t.a, t.b], 'base')).lines;
    expect(lines.map((line) => line.text)).toEqual(['new glasses.', 'again.']);
    expect(transcript(t.a)[0].words).toBe(raw);
    expect(bytes(t.video)).toBe('original video bytes');
    await expect(editBeatTranscripts(t.d, [{ ...first, words: corrected }])).rejects.toThrow(
      /changed/,
    );
  });
});

describe('bulk transcript source cuts', () => {
  it('restores an intentional whole-beat removal without resurrecting a deleted sibling cut', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    put(before[1].originalFilename, 'second beat video bytes');
    const cut = await cutTranscriptRanges(
      t.d,
      before.map((row, i) => ({
        clipId: row.id,
        sourceKey: renderKey(row),
        captionKey: row.captionEdit,
        fps: 30,
        ranges: i === 0 ? [{ startMs: 500, endMs: 3500 }] : [{ startMs: 100, endMs: 300 }],
      })),
    );
    retained.push(...cut.splits.map((split) => split.before));
    expect(cut.splits.map((split) => split.fullyRemoved)).toEqual([true, false]);
    for (const id of cut.ids) await deleteSegment(id);
    expect(await segmentsForDraft(t.d)).toEqual([]);
    const taken = await takeOutSegments(cut.ids, cut.splits, undefined, t.d);
    expect(taken).not.toBeNull();
    retained.push(taken!);
    expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a]);
    expect(taken!.replaced?.map((row) => row.id)).toEqual([t.a]);
    await restoreSegments(taken!, undefined, t.d);
    expect(await segmentsForDraft(t.d)).toEqual([]);
  });

  it('still undoes a bulk cut when only a later retained range survives', async () => {
    const t = await setup();
    const cut = await cutTranscriptRanges(t.d, [
      {
        clipId: t.a,
        sourceKey: renderKey(t.before),
        captionKey: t.before.captionEdit,
        fps: 30,
        ranges: [
          { startMs: 1000, endMs: 1500 },
          { startMs: 2000, endMs: 2500 },
        ],
      },
    ]);
    retained.push(...cut.splits.map((split) => split.before));
    expect(cut.ids).toHaveLength(3);
    expect(cut.splits[0].appliedIds).toEqual(cut.ids);
    await deleteSegment(cut.ids[0]);
    await deleteSegment(cut.ids[1]);
    const taken = await takeOutSegments(cut.ids, cut.splits, undefined, t.d);
    expect(taken).not.toBeNull();
    retained.push(taken!);
    expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
    await restoreSegments(taken!, undefined, t.d);
    expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([cut.ids[2], t.b]);
  });

  it('atomically applies multiple edge/interior cuts and persists one reversible step', async () => {
    const t = await setup();
    const original = (await segmentsForDraft(t.d))[0];
    const beforeHistory = parsePersistedHistory(
      conn.getFirstSync<{ value: string }>(
        'SELECT undo_history AS value FROM drafts WHERE id = ?',
        t.d,
      )?.value,
      t.d,
    );
    const result = await cutTranscriptRanges(t.d, [
      {
        clipId: t.a,
        sourceKey: renderKey(original),
        captionKey: original.captionEdit,
        fps: 30,
        ranges: [
          { startMs: 500, endMs: 1000 },
          { startMs: 1500, endMs: 2000 },
          { startMs: 3000, endMs: 3500 },
        ],
        transcript: { model: 'base', file: t.video, words: '[{"t1":200,"t0":100,"text":"hello"}]' },
      },
    ]);
    const applied = await segmentsForDraft(t.d);
    expect(applied.map((row) => row.id)).toEqual([...result.ids, t.b]);
    expect(applied.slice(0, 2).map((row) => [clipRender(row).inMs, clipRender(row).outMs])).toEqual(
      [
        [1000, 1500],
        [2000, 3000],
      ],
    );
    expect(result.removedMs).toBe(750);
    expect(applied.slice(0, 2).map((row) => JSON.parse(row.captionEdit!).words)).toEqual([[], []]);
    expect(applied.slice(0, 2).map((row) => transcript(row.id))).toEqual([
      transcript(result.ids[0]),
      transcript(result.ids[0]),
    ]);
    expect(bytes(t.video)).toBe('original video bytes');
    const stored = conn.getFirstSync<{ value: string }>(
      'SELECT undo_history AS value FROM drafts WHERE id = ?',
      t.d,
    );
    const persisted = parsePersistedHistory(stored?.value, t.d)!;
    expect(persisted.past).toHaveLength((beforeHistory?.past.length ?? 0) + 1);
    const h = databaseHistory(t.d, { ...persisted, lastOp: null });
    try {
      for (let i = 0; i < 2; i++) {
        h.history.undo(await h.present(), h.apply);
        await h.settled();
        expect((await segmentsForDraft(t.d))[0]).toEqual(original);
        h.history.redo(await h.present(), h.apply);
        await h.settled();
        expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
      }
      expect(h.failed).not.toHaveBeenCalled();
    } finally {
      h.history.dispose();
    }
  });

  it('removes every beat and still restores/replays the batch from durable history', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    put(before[1].originalFilename, 'second beat video bytes');
    const result = await cutTranscriptRanges(
      t.d,
      before.map((row) => ({
        clipId: row.id,
        sourceKey: renderKey(row),
        captionKey: row.captionEdit,
        fps: 30,
        ranges: [{ startMs: clipRender(row).inMs, endMs: clipRender(row).outMs }],
      })),
    );
    expect(result.ids).toEqual([]);
    expect(result.splits).toHaveLength(2);
    expect(await segmentsForDraft(t.d)).toEqual([]);
    const stored = conn.getFirstSync<{ value: string }>(
      'SELECT undo_history AS value FROM drafts WHERE id = ?',
      t.d,
    );
    const persisted = parsePersistedHistory(stored?.value, t.d)!;
    const h = databaseHistory(t.d, { ...persisted, lastOp: null });
    try {
      for (let i = 0; i < 2; i++) {
        h.history.undo(await h.present(), h.apply);
        await h.settled();
        expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(before));
        h.history.redo(await h.present(), h.apply);
        await h.settled();
        expect(await segmentsForDraft(t.d)).toEqual([]);
      }
      expect(h.failed).not.toHaveBeenCalled();
      expect(bytes(t.video)).toBe('original video bytes');
    } finally {
      h.history.dispose();
    }
  });

  it('keeps transcript storage linear across many cuts and preserves visible corrections and replay', async () => {
    const t = await setup();
    const words = Array.from({ length: 1200 }, (_, i) => ({
      text: `word-${i}-${'x'.repeat(30)}`,
      t0: i * 5,
      t1: i * 5 + 4,
      ...(i === 0 && { start: true }),
    }));
    const edited = words.map((word) => ({ ...word, text: `Corrected-${word.text}` }));
    const caption = JSON.stringify({ file: t.video, words: edited, customTopLevel: 'preserved' });
    const longEdit = JSON.stringify({ ...edit, startMs: 0, endMs: 60000, speed: 1 });
    conn.runSync(
      'UPDATE segments SET duration_ms = 60000, edited_duration_ms = 60000, edit_state = ?, caption_edit = ? WHERE id = ?',
      longEdit,
      caption,
      t.a,
    );
    conn.runSync(
      'UPDATE clip_transcripts SET words = ? WHERE segment_id = ?',
      JSON.stringify(words),
      t.a,
    );
    const original = (await segmentsForDraft(t.d))[0];
    const result = await cutTranscriptRanges(t.d, [
      {
        clipId: t.a,
        sourceKey: renderKey(original),
        captionKey: caption,
        fps: 30,
        ranges: Array.from({ length: 50 }, (_, i) => ({
          startMs: i * 1000 + 250,
          endMs: i * 1000 + 500,
        })),
      },
    ]);
    const applied = await segmentsForDraft(t.d);
    const clones = applied.filter((row) => result.ids.includes(row.id));
    expect(clones).toHaveLength(51);
    const transcriptRows = await getClipTranscripts(
      clones.map((row) => row.id),
      'base',
    );
    expect([...transcriptRows.values()].reduce((n, row) => n + row.words.length, 0)).toBeLessThan(
      words.length,
    );
    expect(clones.reduce((n, row) => n + row.captionEdit!.length, 0)).toBeLessThan(
      caption.length * 2,
    );
    expect(clones.every((row) => JSON.parse(row.captionEdit!).customTopLevel === 'preserved')).toBe(
      true,
    );
    const actual = composeCaptions(clones, transcriptRows);
    const uncompacted = composeCaptions(
      clones.map((row) => ({ ...row, captionEdit: caption })),
      transcriptRows,
    );
    const visible = (lines: typeof actual.lines) =>
      lines.map(({ clipId, text, t0, t1, words }) => ({ clipId, text, t0, t1, words }));
    expect(visible(actual.lines)).toEqual(visible(uncompacted.lines));
    expect(result.splits[0].before.rows[0].captionEdit).toBe(caption);
    expect(result.splits[0].before.transcripts[0].words).toBe(JSON.stringify(words));
    const persisted = parsePersistedHistory(
      conn.getFirstSync<{ value: string }>(
        'SELECT undo_history AS value FROM drafts WHERE id = ?',
        t.d,
      )?.value,
      t.d,
    )!;
    const h = databaseHistory(t.d, { ...persisted, lastOp: null });
    try {
      h.history.undo(await h.present(), h.apply);
      await h.settled();
      expect((await segmentsForDraft(t.d))[0]).toEqual(original);
      const afterUndo = h.history.getState();
      const redoDocument = JSON.stringify({
        version: 1,
        checkpoint: 'checked-format',
        past: afterUndo.past,
        future: afterUndo.future,
      });
      expect(Buffer.byteLength(redoDocument)).toBeLessThan(HISTORY_MAX_JSON_BYTES);
      expect(parsePersistedHistory(redoDocument, t.d)?.future).toHaveLength(1);
      h.history.redo(await h.present(), h.apply);
      await h.settled();
      expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
      expect(h.failed).not.toHaveBeenCalled();
    } finally {
      h.history.dispose();
    }
  });

  it('rejects a stale caption/model or any stale beat without partial changes', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    const request = {
      clipId: t.a,
      sourceKey: renderKey(before[0]),
      captionKey: before[0].captionEdit,
      fps: 30,
      ranges: [{ startMs: 1000, endMs: 1500 }],
    };
    await expect(cutTranscriptRanges(t.d, [{ ...request, captionKey: null }])).rejects.toThrow(
      /changed/,
    );
    await expect(
      cutTranscriptRanges(t.d, [
        {
          ...request,
          transcript: {
            model: 'base',
            file: t.video,
            words: '[{"text":"wrong","t0":100,"t1":200}]',
          },
        },
      ]),
    ).rejects.toThrow(/transcript changed/);
    await expect(
      cutTranscriptRanges(t.d, [
        request,
        {
          clipId: t.b,
          sourceKey: 'stale',
          captionKey: null,
          fps: 30,
          ranges: [{ startMs: 0, endMs: 500 }],
        },
      ]),
    ).rejects.toThrow(/changed/);
    expect(await segmentsForDraft(t.d)).toEqual(before);
  });

  it('rolls back every row, transcript and history when a later beat insert fails', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    put(before[1].originalFilename, 'second beat video bytes');
    const saved = conn.getFirstSync(
      'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
      t.d,
    );
    const beforeTranscript = transcript(t.a);
    const quoted = before[1].originalFilename.replace(/'/g, "''");
    conn.runSync(`CREATE TEMP TRIGGER cleanup_insert_failure BEFORE INSERT ON segments
      WHEN NEW.original_filename = '${quoted}' BEGIN SELECT RAISE(ABORT,'cleanup forced failure'); END`);
    try {
      await expect(
        cutTranscriptRanges(
          t.d,
          before.map((row, i) => ({
            clipId: row.id,
            sourceKey: renderKey(row),
            captionKey: row.captionEdit,
            fps: 30,
            ranges: i === 0 ? [{ startMs: 1000, endMs: 1500 }] : [{ startMs: 0, endMs: 200 }],
          })),
        ),
      ).rejects.toThrow(/cleanup forced failure/);
    } finally {
      conn.runSync('DROP TRIGGER cleanup_insert_failure');
    }
    expect(await segmentsForDraft(t.d)).toEqual(before);
    expect(transcript(t.a)).toEqual(beforeTranscript);
    expect(
      conn.getFirstSync(
        'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
        t.d,
      ),
    ).toEqual(saved);
    expect(bytes(t.video)).toBe('original video bytes');
  });

  it('refuses removal when media-only Undo exceeds retention, even with an active editor', async () => {
    const t = await setup();
    const before = await segmentsForDraft(t.d);
    const saved = conn.getFirstSync(
      'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
      t.d,
    );
    const committed = jest.fn();
    const unregister = registerUndoAdditionOwner(t.d, {
      snapshot: () => ({ past: [], future: [] }),
      committed,
    });
    const getSize = Object.getOwnPropertyDescriptor(File.prototype, 'size')!.get!;
    const size = jest.spyOn(File.prototype, 'size', 'get').mockImplementation(function (
      this: File,
    ) {
      return this.path.endsWith(t.video) ? HISTORY_MAX_MEDIA_BYTES + 1 : getSize.call(this);
    });
    try {
      await expect(
        cutTranscriptRanges(t.d, [
          {
            clipId: t.a,
            sourceKey: renderKey(before[0]),
            captionKey: before[0].captionEdit,
            fps: 30,
            ranges: [{ startMs: 500, endMs: 3500 }],
          },
        ]),
      ).rejects.toThrow('too large to keep Undo');
    } finally {
      size.mockRestore();
      unregister();
    }
    expect(await segmentsForDraft(t.d)).toEqual(before);
    expect(
      conn.getFirstSync(
        'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
        t.d,
      ),
    ).toEqual(saved);
    expect(committed).not.toHaveBeenCalled();
    expect(bytes(t.video)).toBe('original video bytes');
  });

  it('refuses cleanup when preserving the original captions exceeds the history JSON budget', async () => {
    const t = await setup();
    const caption = JSON.stringify({
      file: t.video,
      words: [{ text: 'x'.repeat(HISTORY_MAX_JSON_BYTES), t0: 100, t1: 200 }],
    });
    conn.runSync('UPDATE segments SET caption_edit = ? WHERE id = ?', caption, t.a);
    const before = await segmentsForDraft(t.d);
    const saved = conn.getFirstSync(
      'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
      t.d,
    );
    await expect(
      cutTranscriptRanges(t.d, [
        {
          clipId: t.a,
          sourceKey: renderKey(before[0]),
          captionKey: caption,
          fps: 30,
          ranges: [{ startMs: 1000, endMs: 2000 }],
        },
      ]),
    ).rejects.toThrow('too large to keep Undo');
    expect(await segmentsForDraft(t.d)).toEqual(before);
    expect(
      conn.getFirstSync(
        'SELECT last_clip_number,undo_history,last_modified FROM drafts WHERE id = ?',
        t.d,
      ),
    ).toEqual(saved);
  });

  it('rolls back a whole-beat cleanup whose applied Undo fits but restored Redo cannot fit', async () => {
    const t = await setup();
    const caption = JSON.stringify({
      file: t.video,
      words: [{ text: 'x'.repeat(800 * 1024), t0: 100, t1: 200 }],
    });
    conn.runSync('UPDATE segments SET caption_edit = ? WHERE id = ?', caption, t.a);
    const before = await segmentsForDraft(t.d);
    const beforeTranscript = transcript(t.a);
    const saved = conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d);
    const journal = conn.getFirstSync(
      "SELECT value FROM settings WHERE key = 'drafts.heldForRedo'",
    );
    const held = heldMediaPaths();
    const committed = jest.fn();
    const unregister = registerUndoAdditionOwner(t.d, {
      snapshot: () => ({ past: [], future: [] }),
      committed,
    });
    const cover = jest.spyOn(video, 'generateThumbnailFile');
    try {
      await expect(
        cutTranscriptRanges(t.d, [
          {
            clipId: t.a,
            sourceKey: renderKey(before[0]),
            captionKey: caption,
            fps: 30,
            ranges: [{ startMs: 500, endMs: 3500 }],
          },
        ]),
      ).rejects.toThrow('too large to keep Undo and Redo');
      expect(await segmentsForDraft(t.d)).toEqual(before);
      expect(transcript(t.a)).toEqual(beforeTranscript);
      expect(conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d)).toEqual(saved);
      expect(
        conn.getFirstSync("SELECT value FROM settings WHERE key = 'drafts.heldForRedo'"),
      ).toEqual(journal);
      expect(heldMediaPaths()).toEqual(held);
      expect(committed).not.toHaveBeenCalled();
      expect(cover).not.toHaveBeenCalled();
      expect(bytes(t.video)).toBe('original video bytes');
    } finally {
      unregister();
      cover.mockRestore();
    }
  });
});

describe('transcript-driven source cut', () => {
  it('rolls back a single-word cut when its saved Undo receipt would be evicted', async () => {
    const t = await setup();
    conn.runSync(
      'UPDATE segments SET caption_edit = ? WHERE id = ?',
      JSON.stringify({
        file: t.video,
        words: [{ text: 'x'.repeat(HISTORY_MAX_JSON_BYTES), t0: 100, t1: 200 }],
      }),
      t.a,
    );
    const before = await segmentsForDraft(t.d);
    const beforeTranscript = transcript(t.a);
    const saved = conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d);
    const journal = conn.getFirstSync(
      "SELECT value FROM settings WHERE key = 'drafts.heldForRedo'",
    );
    const held = heldMediaPaths();
    const committed = jest.fn();
    const unregister = registerUndoAdditionOwner(t.d, {
      snapshot: () => ({ past: [], future: [] }),
      committed,
    });
    const cover = jest.spyOn(video, 'generateThumbnailFile');
    try {
      await expect(
        cutSegmentRange(t.d, {
          clipId: t.a,
          sourceKey: renderKey(before[0]),
          startMs: 1500,
          endMs: 2000,
          rightId: `${t.d}-speech-right`,
          fps: 30,
        }),
      ).rejects.toThrow('too large to keep Undo');
      expect(await segmentsForDraft(t.d)).toEqual(before);
      expect(transcript(t.a)).toEqual(beforeTranscript);
      expect(conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d)).toEqual(saved);
      expect(
        conn.getFirstSync("SELECT value FROM settings WHERE key = 'drafts.heldForRedo'"),
      ).toEqual(journal);
      expect(heldMediaPaths()).toEqual(held);
      expect(committed).not.toHaveBeenCalled();
      expect(cover).not.toHaveBeenCalled();
      expect(bytes(t.video)).toBe('original video bytes');
    } finally {
      unregister();
      cover.mockRestore();
    }
  });

  it('cuts spoken media, projects captions and exports the same retained ranges', async () => {
    const t = await setup();
    const words = [
      { text: 'before', t0: 100, t1: 140 },
      { text: 'remove', t0: 150, t1: 200 },
      { text: 'after', t0: 210, t1: 250 },
    ];
    const captionEdit = JSON.stringify({ file: t.video, words });
    conn.runSync('UPDATE segments SET caption_edit = ? WHERE id = ?', captionEdit, t.a);
    conn.runSync(
      'UPDATE clip_transcripts SET words = ? WHERE segment_id = ?',
      JSON.stringify(words),
      t.a,
    );
    const original = (await segmentsForDraft(t.d))[0];
    const receipt = await cutSegmentRange(t.d, {
      clipId: t.a,
      sourceKey: renderKey(original),
      startMs: 1500,
      endMs: 2000,
      rightId: `${t.d}-speech-right`,
      fps: 30,
    });
    const applied = await segmentsForDraft(t.d);
    expect(applied.map((row) => row.id)).toEqual([t.a, receipt.rightId, t.b]);
    expect(clipRender(applied[0])).toMatchObject({
      file: t.video,
      inMs: 500,
      outMs: 1500,
      speed: 2,
    });
    expect(clipRender(applied[1])).toMatchObject({
      file: t.video,
      inMs: 2000,
      outMs: 3500,
      speed: 2,
    });
    expect(applied.slice(0, 2).reduce((ms, row) => ms + effMs(row), 0)).toBe(effMs(original) - 250);
    expect(applied.slice(0, 2).map(toMergeClip)).toEqual([
      expect.objectContaining({
        uri: expect.stringContaining(t.video),
        startMs: 500,
        endMs: 1500,
        speed: 2,
      }),
      expect.objectContaining({
        uri: expect.stringContaining(t.video),
        startMs: 2000,
        endMs: 3500,
        speed: 2,
      }),
    ]);
    const captions = composeCaptions(
      applied,
      await getClipTranscripts(
        applied.map((row) => row.id),
        'base',
      ),
    );
    expect(captions.lines.flatMap((line) => line.words?.map((word) => word.text) ?? [])).toEqual([
      'before',
      'after',
    ]);
    expect(transcript(receipt.rightId)).toEqual(transcript(t.a));
    expect(bytes(t.video)).toBe('original video bytes');

    // Restore the operation from the on-disk format rather than relying on the returned receipt.
    const stored = conn.getFirstSync<{ value: string }>(
      'SELECT undo_history AS value FROM drafts WHERE id = ?',
      t.d,
    );
    const persisted = parsePersistedHistory(stored?.value, t.d)!;
    expect(persisted.past.at(-1)).toMatchObject({ kind: 'added', ids: [], splits: [receipt] });
    const h = databaseHistory(t.d, {
      past: persisted.past,
      future: persisted.future,
      lastOp: null,
    });
    try {
      for (let cycle = 0; cycle < 2; cycle++) {
        h.history.undo(await h.present(), h.apply);
        await h.settled();
        expect((await segmentsForDraft(t.d))[0]).toEqual(original);
        expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
        h.history.redo(await h.present(), h.apply);
        await h.settled();
        expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
      }
      expect(h.failed).not.toHaveBeenCalled();
    } finally {
      h.history.dispose();
    }
  });

  it('rejects a changed source and edge/sliver selections without changing rows or history', async () => {
    const t = await setup();
    const request = {
      clipId: t.a,
      sourceKey: renderKey(t.before),
      startMs: 1500,
      endMs: 2000,
      rightId: `${t.d}-right`,
      fps: 30,
    };
    await setClipEdit(t.a, { ...edit, speed: 1 });
    const before = await segmentsForDraft(t.d);
    const saved = conn.getFirstSync(
      'SELECT last_clip_number, undo_history FROM drafts WHERE id = ?',
      t.d,
    );
    await expect(cutSegmentRange(t.d, request)).rejects.toThrow(/changed/);
    for (const [startMs, endMs] of [
      [500, 1000],
      [510, 1000],
      [1000, 3500],
      [1000, 1001],
    ]) {
      await expect(
        cutSegmentRange(t.d, { ...request, sourceKey: renderKey(before[0]), startMs, endMs }),
      ).rejects.toThrow(/both sides/);
    }
    expect(await segmentsForDraft(t.d)).toEqual(before);
    expect(
      conn.getFirstSync('SELECT last_clip_number, undo_history FROM drafts WHERE id = ?', t.d),
    ).toEqual(saved);
  });
});

describe('beat titles', () => {
  it('saves the title on its beat, independently of order and media', async () => {
    const t = await setup();
    await expect(setBeatTitle('other', t.a, 'Wrong project')).rejects.toMatchObject({
      code: 'not_found',
    });
    await setBeatTitle(t.d, t.a, '  橋 Crossing  ');
    await reorderSegments([t.b, t.a]);
    const [other, beat] = await segmentsForDraft(t.d);
    expect([other.title, beat.title]).toEqual([null, '橋 Crossing']);
    expect(beat.label).toBe(t.before.label);
    expect(renderKey(beat)).toBe(renderKey(t.before));
    conn.runSync("UPDATE drafts SET upload_status='uploading' WHERE id=?", t.d);
    await expect(setBeatTitle(t.d, t.a, 'While uploading')).rejects.toThrow(/uploading/);
    conn.runSync('UPDATE drafts SET upload_status=NULL WHERE id=?', t.d);
    await setBeatTitle(t.d, t.a, '   ');
    expect((await segmentsForDraft(t.d))[1].title).toBeNull();
  });

  it.each(['split', 'bulk cut'] as const)(
    'preserves later renames through %s Undo and Redo',
    async (kind) => {
      const t = await setup();
      await setBeatTitle(t.d, t.a, 'Bridge');
      const receipts =
        kind === 'split'
          ? [await splitSegment(t.d, t.anchor())]
          : (
              await cutTranscriptRanges(t.d, [
                {
                  clipId: t.a,
                  sourceKey: renderKey(t.before),
                  captionKey: t.before.captionEdit,
                  fps: 30,
                  ranges: [{ startMs: 1500, endMs: 2000 }],
                },
              ])
            ).splits;
      retained.push(...receipts.map((r) => r.before));
      const [left, right] = await segmentsForDraft(t.d);
      expect([left.title, right.title]).toEqual(['Bridge', 'Bridge']);
      await setBeatTitle(t.d, left.id, 'Approach');
      await setBeatTitle(t.d, right.id, 'Far bank');
      const taken = (await takeOutSegments([], receipts, undefined, t.d))!;
      retained.push(taken);
      expect((await segmentsForDraft(t.d))[0].title).toBe('Approach');
      await setBeatTitle(t.d, t.a, ' ');
      await restoreSegments(taken, undefined, t.d, receipts);
      const rows = await segmentsForDraft(t.d);
      expect(rows.map((row) => row.title)).toEqual([null, 'Far bank', null]);
    },
  );

  it('only publishes renamed cut receipts after the redo checkpoint commits', async () => {
    const t = await setup();
    const cut = await cutTranscriptRanges(t.d, [
      {
        clipId: t.a,
        sourceKey: renderKey(t.before),
        captionKey: t.before.captionEdit,
        fps: 30,
        ranges: [{ startMs: 500, endMs: 3500 }],
      },
    ]);
    retained.push(...cut.splits.map((split) => split.before));
    const taken = (await takeOutSegments(cut.ids, cut.splits, undefined, t.d))!;
    retained.push(taken);
    await setBeatTitle(t.d, t.a, 'Crossing');
    await expect(
      restoreSegments(
        taken,
        (_tx, staged) => {
          expect(staged[0].before.rows[0].title).toBe('Crossing');
          throw new Error('Checkpoint unavailable');
        },
        t.d,
        cut.splits,
      ),
    ).rejects.toThrow('Checkpoint unavailable');
    expect((await segmentsForDraft(t.d))[0].title).toBe('Crossing');
    expect(cut.splits[0].before.rows[0].title).toBeNull();
  });

  it('omits empty titles from serialized history for earlier readers', async () => {
    const t = await setup();
    const receipt = await splitSegment(t.d, t.anchor());
    retained.push(receipt.before);
    const stored = conn.getFirstSync<{ value: string }>(
      'SELECT undo_history AS value FROM drafts WHERE id = ?',
      t.d,
    )!;
    const history = JSON.parse(stored.value);
    expect(history.past.at(-1).splits[0].before.rows[0]).not.toHaveProperty('title');
  });
});

describe('standalone split at playhead', () => {
  it.each(['split', 'speech cut'])(
    'skips a deleted %s after both applied halves are gone',
    async (kind) => {
      const t = await setup();
      const receipt =
        kind === 'split'
          ? await splitSegment(t.d, t.anchor())
          : await cutSegmentRange(t.d, {
              clipId: t.a,
              sourceKey: renderKey(t.before),
              startMs: 1500,
              endMs: 2000,
              rightId: `${t.d}-cut-right`,
              fps: 30,
            });
      retained.push(receipt.before);
      expect(receipt.fullyRemoved).toBe(false);
      await deleteSegment(t.a);
      await deleteSegment(receipt.rightId);
      const before = await segmentsForDraft(t.d);
      const draft = conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d);
      expect(await takeOutSegments([], [receipt], undefined, t.d)).toBeNull();
      expect(await segmentsForDraft(t.d)).toEqual(before);
      expect(before.map((row) => row.id)).toEqual([t.b]);
      expect(conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d)).toEqual(draft);
    },
  );

  it.each(['standalone', 'split + insert'])(
    'rejects a floating-point recut at the same playhead atomically (%s)',
    async (operation) => {
      const t = await setup();
      await setClipEdit(t.a, { ...edit, speed: 1.25 });
      const source = (await segmentsForDraft(t.d))[0];
      const playhead = 750.123;
      const sourceCut = 500 + playhead * 1.25;
      const receipt = await splitSegment(t.d, t.anchor(source, sourceCut));
      retained.push(receipt.before);
      const before = await segmentsForDraft(t.d);
      const right = before[1];
      const rightStart = effMs(before[0]);
      expect(sourceCut).toBe(1437.65375);
      expect(rightStart).toBe(750.1229999999999);
      // Converting the unchanged playhead back into source time can appear barely inside right.
      const recut = clipRender(right).inMs + (playhead - rightStart) * 1.25;
      expect(recut).toBeGreaterThan(sourceCut);
      const anchor = t.anchor(right, recut, `${t.d}-recut`);
      const counter = conn.getFirstSync('SELECT last_clip_number FROM drafts WHERE id = ?', t.d);
      const transcripts = transcript(right.id);
      const held = conn.getFirstSync(
        'SELECT value FROM settings WHERE key = ?',
        'drafts.heldForRedo',
      );
      await expect(
        operation === 'standalone'
          ? splitSegment(t.d, anchor)
          : insertSegments(t.d, anchor, [t.object()]),
      ).rejects.toThrow(/inside/);
      const after = await segmentsForDraft(t.d);
      expect(contentRows(after)).toEqual(contentRows(before));
      expect(after.every((row) => effMs(row) > 0 && row.editedDurationMs !== 0)).toBe(true);
      expect(conn.getFirstSync('SELECT last_clip_number FROM drafts WHERE id = ?', t.d)).toEqual(
        counter,
      );
      expect(transcript(right.id)).toEqual(transcripts);
      expect(
        conn.getFirstSync('SELECT value FROM settings WHERE key = ?', 'drafts.heldForRedo'),
      ).toEqual(held);
      expect(t.heard).toEqual([]);
      expect(bytes(t.video)).toBe('original video bytes');
    },
  );

  it.each([0.25, 1.25, 4].flatMap((speed) => ['start', 'end'].map((edge) => ({ speed, edge }))))(
    'keeps both split halves over one timeline millisecond at $edge, speed $speed',
    async ({ speed, edge }) => {
      const t = await setup();
      await setClipEdit(t.a, { ...edit, speed });
      const before = await segmentsForDraft(t.d);
      const render = clipRender(before[0]);
      const cut = (timelineMs: number) =>
        edge === 'start' ? render.inMs + timelineMs * speed : render.outMs - timelineMs * speed;
      const rejectedMedia = t.object();
      for (const timelineMs of [0.5, 1]) {
        const anchor = t.anchor(before[0], cut(timelineMs));
        await expect(splitSegment(t.d, anchor)).rejects.toThrow(/inside/);
        await expect(insertSegments(t.d, anchor, [rejectedMedia])).rejects.toThrow(/inside/);
      }
      expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(before));
      expect(
        conn.getFirstSync<{ n: number }>(
          'SELECT last_clip_number AS n FROM drafts WHERE id = ?',
          t.d,
        )?.n,
      ).toBe(2);
      expect(t.heard).toEqual([]);
      expect(bytes(t.video)).toBe('original video bytes');

      const receipt = await splitSegment(t.d, t.anchor(before[0], cut(1.1)));
      retained.push(receipt.before);
      const halves = (await segmentsForDraft(t.d)).slice(0, 2);
      expect(halves.every((row) => effMs(row) > 1 && row.editedDurationMs! > 0)).toBe(true);
      expect(effMs(halves[0]) + effMs(halves[1])).toBeCloseTo(effMs(before[0]));
    },
  );

  it.each([0.5, 1, 2])(
    'preserves the loss timeout in the right half of the exported movie at %s×',
    async (speed) => {
      const { d, a, anchor } = await setup();
      await setEditState(a, JSON.stringify({ startMs: 0, endMs: 4000, rotation: 0, speed }));
      const follow = makeFollowTrack(
        {
          startMs: 0,
          endMs: 4000,
          referenceMs: 3000,
          referenceX: 0.8,
          referenceY: 0.4,
          video: { width: 1080, height: 1920, rotation: 0 },
        },
        [
          [0, 0.2, 0.4, 1, true],
          [100, 0.2, 0.4, 0.2, false],
          [1713.125, 0.2, 0.4, 0.1, false],
          [3000, 0.8, 0.4, 1, true],
        ],
      );
      await editCallout(
        d,
        a,
        null,
        {
          id: 'star',
          type: 'circle',
          x: 0.2,
          y: 0.4,
          startMs: 0,
          endMs: 4000,
          frameMs: 40,
          follow,
        },
        'place',
      );
      const before = await segmentsForDraft(d);
      const [original] = makeExportOverlays(before).callouts;
      const cutMs = 2000 / speed;
      const receipt = await splitSegment(d, anchor(before[0], 2000));
      retained.push(receipt.before);
      const { callouts } = makeExportOverlays(await segmentsForDraft(d));
      const right = callouts.find((mark) => mark.startMs === cutMs)!;
      const hideMs = 100 / speed + 1000;
      const expected =
        cutMs < hideMs
          ? [
              [cutMs, true],
              [hideMs, false],
            ]
          : [[cutMs, false]];
      expect(right.motion?.map(({ ms, visible }) => [ms, visible])).toEqual([
        ...expected,
        [3000 / speed, true],
      ]);

      const visibleAt = (mark: typeof right, ms: number) =>
        ms >= mark.startMs && ms < mark.endMs && sampleAt(mark.motion!, ms)?.visible === true;
      expect(right.endMs).toBe(original.endMs);
      // At every output frame and on both sides of each exact boundary, the retained
      // picture must paint the same mark it did in the unsplit movie.
      const frameCount = Math.ceil(((right.endMs - cutMs) * 30) / 1000);
      const times = Array.from({ length: frameCount }, (_, i) => cutMs + (i / 30) * 1000);
      for (const edge of [cutMs, hideMs, 3000 / speed, right.endMs]) {
        times.push(edge - 0.001, edge, edge + 0.001);
      }
      for (const ms of times.filter((time) => time >= cutMs && time <= right.endMs)) {
        expect({ ms, visible: visibleAt(right, ms) }).toEqual({
          ms,
          visible: visibleAt(original, ms),
        });
      }
    },
  );

  it('creates adjacent metadata halves with preserved edits/captions and no media-addition event', async () => {
    const t = await setup();
    const receipt = await splitSegment(t.d, t.anchor());
    retained.push(receipt.before);
    const rows = await segmentsForDraft(t.d);
    expect(rows.map((row) => row.id)).toEqual([t.a, receipt.rightId, t.b]);
    expect(rows.map((row) => row.label)).toEqual(['1', '3', '2']);
    expect(rows.map((row) => row.order)).toEqual([0, 1, 2]);
    expect(receipt.before.rows).toEqual([t.before]);
    expect(receipt.rightId).toBe(`${t.d}-right`);
    expect(receipt.firstInsertedId).toBeUndefined();
    expect(clipRender(rows[0])).toMatchObject({
      file: t.video,
      inMs: 500,
      outMs: 1500,
      speed: 2,
      rotation: 1,
      flipped: true,
    });
    expect(clipRender(rows[1])).toMatchObject({
      file: t.video,
      inMs: 1500,
      outMs: 3500,
      speed: 2,
      rotation: 1,
      flipped: true,
    });
    expect(effMs(rows[0]) + effMs(rows[1])).toBe(effMs(t.before));
    expect(rows.slice(0, 2).map((row) => row.captionEdit)).toEqual([
      t.before.captionEdit,
      t.before.captionEdit,
    ]);
    expect(transcript(receipt.rightId)).toEqual(transcript(t.a));
    expect(bytes(t.video)).toBe('original video bytes');
    expect(bytes(t.cover)).toBe('original cover bytes');
    expect(readdirSync(dirname(join(env.docDir, t.video))).sort()).toEqual(
      [`${t.a}.cover.1.jpg`, `${t.a}.mp4`].sort(),
    );
    expect(t.heard).toEqual([]);
    expect(takeClipsAdded(t.d)).toEqual([]);
    expect(takeClipSplits(t.d)).toEqual([]);
    expect(
      conn.getFirstSync<{ n: number }>('SELECT last_clip_number AS n FROM drafts WHERE id = ?', t.d)
        ?.n,
    ).toBe(3);
  });

  it.each([false, true])(
    'repeatedly undoes/redoes a split-only history step (legacy %s)',
    async (legacy) => {
      const t = await setup(legacy);
      const receipt = await splitSegment(t.d, t.anchor());
      const applied = await segmentsForDraft(t.d);
      const h = databaseHistory(t.d);
      h.history.recordAdded([], [receipt]);
      try {
        for (let cycle = 0; cycle < 3; cycle++) {
          // Even the immediate tap before a live-query update must undo the structural operation.
          h.history.undo(presentRows([t.before]), h.apply);
          await h.settled();
          expect(h.takeOut).toHaveBeenLastCalledWith([], [receipt]);
          expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
          expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
          expect(transcript(receipt.rightId)).toEqual([]);
          expect(bytes(t.video)).toBe('original video bytes');
          if (legacy) expect(bytes(t.baked)).toBe('baked video bytes');
          h.history.redo(await h.present(), h.apply);
          await h.settled();
          expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
          expect(transcript(receipt.rightId)).toEqual(transcript(t.a));
        }
        expect(h.failed).not.toHaveBeenCalled();
        expect(t.heard).toEqual([]);
      } finally {
        h.history.dispose();
      }
    },
  );

  it.each([
    { speed: 1.25, playhead: 750.123 },
    { speed: 1.1, playhead: 750 },
    { speed: 1, playhead: 513 },
  ])(
    'repeat Split at $playhead ms ($speed×) on the preview layout makes no fragment, through Undo/Redo',
    async ({ speed, playhead }) => {
      const t = await setup();
      await setClipEdit(t.a, { ...edit, speed });
      // The editor's view of the draft, with clip starts as the 30 fps preview reports them.
      const editor = async () => {
        const clips = (await segmentsForDraft(t.d)).map((row) => {
          const r = clipRender(row);
          return {
            id: row.id,
            sourceKey: renderKey(row),
            edit: { startMs: r.inMs, endMs: r.outMs, speed: r.speed },
          };
        });
        const layout = engineLayout(
          clips.map((c) => c.edit),
          30,
        );
        const frames = clips.map(() => 1000 / 30);
        return {
          clips,
          splittable: () =>
            canSplitAtPlayhead(
              clips.map((c) => c.edit),
              layout.starts,
              layout.totalMs,
              playhead,
              frames,
            ),
          anchor: (fresh: () => string) => clipSplitAnchor(clips, layout, playhead, fresh, frames),
        };
      };
      const first = (await editor()).anchor(() => `${t.d}-right`);
      const receipt = await splitSegment(t.d, first!);
      const applied = await segmentsForDraft(t.d);
      expect(applied.map((row) => row.id)).toEqual([t.a, `${t.d}-right`, t.b]);
      const fresh = jest.fn(() => `${t.d}-fragment`);
      for (let tap = 0; tap < 3; tap++) {
        const now = await editor();
        expect(now.splittable()).toBe(false);
        expect(now.anchor(fresh)).toBeNull();
      }
      expect(fresh).not.toHaveBeenCalled();
      const h = databaseHistory(t.d);
      h.history.recordAdded([], [receipt]);
      try {
        for (let cycle = 0; cycle < 2; cycle++) {
          h.history.undo(await h.present(), h.apply);
          await h.settled();
          expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
          expect((await editor()).splittable()).toBe(true);
          h.history.redo(await h.present(), h.apply);
          await h.settled();
          expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
          const redone = await editor();
          expect(redone.splittable()).toBe(false);
          expect(redone.anchor(fresh)).toBeNull();
        }
        expect(h.failed).not.toHaveBeenCalled();
      } finally {
        h.history.dispose();
      }
    },
  );

  it('retains a crossing callout on both halves and the frozen interval only on its original last frame', async () => {
    const t = await setup();
    const arrow = {
      id: 'arrow',
      type: 'arrow',
      x: 0.2,
      y: 0.6,
      startMs: 1000,
      endMs: 4400,
      holdAtMs: 3500,
    };
    conn.runSync(
      'UPDATE segments SET hold_end_ms = ?, callouts = ? WHERE id = ?',
      1500,
      JSON.stringify([arrow]),
      t.a,
    );
    const [original] = await segmentsForDraft(t.d);
    const receipt = await splitSegment(t.d, t.anchor(original, 1500));
    retained.push(receipt.before);
    const [left, right] = await segmentsForDraft(t.d);
    const [leftArrow] = JSON.parse(left.callouts!);
    expect(leftArrow).toMatchObject({ id: 'arrow', startMs: 1000, endMs: 1500 });
    expect(leftArrow).not.toHaveProperty('holdAtMs');
    expect(JSON.parse(right.callouts!)).toMatchObject([
      { startMs: 1500, endMs: 4400, holdAtMs: 3500 },
    ]);
  });

  it('keeps trim/reset within each standalone half and normalizes a legacy source', async () => {
    const t = await setup(true);
    const receipt = await splitSegment(t.d, t.anchor());
    retained.push(receipt.before);
    const halves = (await segmentsForDraft(t.d)).slice(0, 2);
    expect(halves.map((row) => row.originalFilename)).toEqual([t.baked, t.baked]);
    expect(halves.map((row) => row.editedFilename)).toEqual([null, null]);
    for (const [i, row] of halves.entries()) {
      await setClipEdit(row.id, { ...edit, startMs: 0, endMs: 4000, speed: 4 });
      await resetEdit(row.id);
      const current = (await segmentsForDraft(t.d)).find((r) => r.id === row.id)!;
      expect(clipRender(current)).toMatchObject({
        file: t.baked,
        inMs: i === 0 ? 0 : 1500,
        outMs: i === 0 ? 1500 : 3000,
        rotation: 0,
        speed: 1,
      });
    }
    expect(bytes(t.video)).toBe('original video bytes');
    expect(bytes(t.baked)).toBe('baked video bytes');
  });

  it('releases obsolete original media when its receipt is discarded and keeps a surviving sibling source', async () => {
    const t = await setup(true);
    const receipt = await splitSegment(t.d, t.anchor());
    expect(has(t.video)).toBe(true); // The unsplit original is held for Undo.
    conn.runSync('UPDATE drafts SET undo_history = NULL WHERE id = ?', t.d);
    await dropTakenOut(receipt.before);
    expect(has(t.video)).toBe(false);
    expect(has(t.baked)).toBe(true); // Both applied halves still use the baked source.
    await deleteSegment(t.a);
    expect(has(t.baked)).toBe(true); // Deleting the left half must preserve its sibling's source.
    await deleteSegment(receipt.rightId);
    expect(has(t.baked)).toBe(false);
  });

  it('invalidates a direct edit that finishes after a standalone split commits', async () => {
    const t = await setup();
    let finish!: (ok: boolean) => void;
    let reached!: () => void;
    const rendering = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const thumbnail = jest.spyOn(video, 'generateThumbnailFile').mockImplementationOnce(() => {
      reached();
      return rendering;
    });
    const saving = setClipEdit(t.a, { ...edit, startMs: 0, endMs: 4000, speed: 1 });
    try {
      await entered;
      const receipt = await splitSegment(t.d, t.anchor());
      retained.push(receipt.before);
      const halves = await segmentsForDraft(t.d);
      finish(true);
      await saving;
      expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(halves));
      expect(clipRender(halves[0])).toMatchObject({ inMs: 500, outMs: 1500, speed: 2 });
    } finally {
      finish(true);
      await saving;
      thumbnail.mockRestore();
    }
  });

  it.each([500, 3500, NaN, Infinity])(
    'rejects invalid cut %s without fragments or counter changes',
    async (cut) => {
      const t = await setup();
      const before = await segmentsForDraft(t.d);
      await expect(splitSegment(t.d, t.anchor(t.before, cut))).rejects.toThrow(/inside/);
      expect(await segmentsForDraft(t.d)).toEqual(before);
      expect(
        conn.getFirstSync<{ n: number }>(
          'SELECT last_clip_number AS n FROM drafts WHERE id = ?',
          t.d,
        )?.n,
      ).toBe(2);
      expect(t.heard).toEqual([]);
    },
  );

  it.each<ClipAnchor>([{ at: 'end' }, { before: 'missing' }])(
    'rejects a boundary anchor %j',
    async (anchor) => {
      const t = await setup();
      const before = await segmentsForDraft(t.d);
      await expect(splitSegment(t.d, anchor)).rejects.toThrow(/inside/);
      expect(await segmentsForDraft(t.d)).toEqual(before);
    },
  );

  it('rejects stale, missing or reused targets instead of splitting somewhere else', async () => {
    const t = await setup();
    const anchor = t.anchor();
    conn.runSync(
      'UPDATE segments SET edit_state = ? WHERE id = ?',
      JSON.stringify({ ...edit, speed: 1 }),
      t.a,
    );
    const changed = await segmentsForDraft(t.d);
    await expect(splitSegment(t.d, anchor)).rejects.toThrow(/changed/);
    expect(await segmentsForDraft(t.d)).toEqual(changed);
    const receipt = await splitSegment(t.d, t.anchor(changed[0]));
    retained.push(receipt.before);
    const applied = await segmentsForDraft(t.d);
    await expect(splitSegment(t.d, anchor)).rejects.toThrow(/changed/);
    expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
    await deleteSegment(t.a);
    await expect(splitSegment(t.d, anchor)).rejects.toThrow(/changed/);
    expect(t.heard).toEqual([]);
  });

  it('waits for queued edits and rejects a cut captured before they changed the source', async () => {
    const t = await setup();
    let finish!: () => void;
    let reached!: () => void;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const restoreBarrier = setClipWriteBarrier(() => {
      reached();
      return pending;
    });
    try {
      const splitting = splitSegment(t.d, t.anchor());
      await entered;
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      conn.runSync(
        'UPDATE segments SET edit_state = ? WHERE id = ?',
        JSON.stringify({ ...edit, speed: 1 }),
        t.a,
      );
      finish();
      await expect(splitting).rejects.toThrow(/changed/);
      expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
      expect(t.heard).toEqual([]);
    } finally {
      finish();
      restoreBarrier();
    }
  });
});

describe('exact split + insert', () => {
  it('commits left/object/right with unchanged source bytes, edits, captions and cloned transcripts', async () => {
    const t = await setup();
    const x = t.object();
    await insertSegments(t.d, t.anchor(), [x]);
    const rows = await segmentsForDraft(t.d);
    expect(rows.map((r) => r.id)).toEqual([t.a, x.id, `${t.d}-right`, t.b]);
    expect(rows.map((r) => r.label)).toEqual(['1', '3', '4', '2']);
    expect(clipRender(rows[0])).toMatchObject({
      file: t.video,
      inMs: 500,
      outMs: 1500,
      speed: 2,
      rotation: 1,
      flipped: true,
    });
    expect(clipRender(rows[2])).toMatchObject({
      file: t.video,
      inMs: 1500,
      outMs: 3500,
      speed: 2,
      rotation: 1,
      flipped: true,
    });
    expect(effMs(rows[0]) + effMs(rows[2])).toBe(effMs(t.before));
    expect(rows[0].captionEdit).toBe(t.before.captionEdit);
    expect(rows[2].captionEdit).toBe(t.before.captionEdit);
    expect(transcript(rows[2].id)).toEqual(transcript(t.a));
    expect(bytes(t.video)).toBe('original video bytes');
    expect(bytes(t.cover)).toBe('original cover bytes');
    expect(readdirSync(dirname(join(env.docDir, t.video))).sort()).toEqual(
      [`${t.a}.cover.1.jpg`, `${t.a}.mp4`, `${x.id}.mp4`].sort(),
    );
    expect(t.heard).toHaveLength(1);
    expect(t.heard[0].segmentIds).toEqual([x.id]);
    expect(t.heard[0].split).toMatchObject({
      rightId: `${t.d}-right`,
      firstInsertedId: x.id,
      before: { rows: [t.before] },
    });
  });

  it('carries events through history and undoes before the live query catches up', async () => {
    const t = await setup();
    const x = t.object();
    await insertSegments(t.d, t.anchor(), [x]);
    const split = t.heard[0].split!;
    const applied = await segmentsForDraft(t.d);
    const failed = jest.fn();
    const history = createEditorHistory({
      flush: async () => {},
      takeOut: takeOutSegments,
      restore: (taken, splits) => restoreSegments(taken, undefined, taken.draftId, splits),
      drop: dropTakenOut,
      failed,
    });
    const added = takeClipsAdded(t.d);
    const receipts = takeClipSplits(t.d);
    expect(added).toEqual([x.id]);
    expect(receipts).toEqual([split]);
    history.recordAdded(added, receipts);
    const present = async () => {
      const rows = await segmentsForDraft(t.d);
      return {
        clips: rows.map((row) => ({ id: row.id, editKey: row.editState })),
        captions: new Map(rows.map((row) => [row.id, row.captionEdit])),
        captionY: null,
      };
    };
    for (let cycle = 0; cycle < 2; cycle++) {
      // On the first tap React still has the pre-insert list: X/right aren't visible yet.
      const current =
        cycle === 0
          ? {
              clips: [{ id: t.a, editKey: t.before.editState }],
              captions: new Map(),
              captionY: null,
            }
          : await present();
      history.undo(current, () => {});
      await history.settled();
      expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual([t.a, t.b]);
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      expect(transcript(split.rightId)).toEqual([]);
      expect(has(x.originalFilename)).toBe(true);
      expect(history.getState().future).toHaveLength(1);
      history.redo(await present(), () => {});
      await history.settled();
      const redone = await segmentsForDraft(t.d);
      expect(redone.map((r) => r.id)).toEqual(applied.map((r) => r.id));
      expect(contentRows(redone.slice(0, 3))).toEqual(contentRows(applied.slice(0, 3)));
      expect(transcript(split.rightId)).toEqual(transcript(t.a));
    }
    expect(failed).not.toHaveBeenCalled();
    history.dispose();
    expect(t.heard).toHaveLength(1); // Redo isn't a second add/undo step.
  });

  it.each([
    ['boundary', 'wholly'],
    ['boundary', 'partly'],
    ['end', 'wholly'],
    ['end', 'partly'],
  ])(
    'undoes the whole ordinary %s addition with a %s stale live query, even just after redo',
    async (position, visible) => {
      const t = await setup();
      const base = await segmentsForDraft(t.d);
      const x = t.object('x');
      const y = t.object('y');
      const at: ClipAnchor = position === 'end' ? { at: 'end' } : { before: t.b };
      await insertSegments(t.d, at, [x, y]);
      const applied = await segmentsForDraft(t.d);
      const stale = presentRows(
        applied.filter((row) => row.id !== y.id && (row.id !== x.id || visible === 'partly')),
      );
      const h = databaseHistory(t.d);
      h.history.recordAdded(takeClipsAdded(t.d), takeClipSplits(t.d));
      try {
        for (let cycle = 0; cycle < 2; cycle++) {
          // Redo commits before React updates: the next Undo still sees only the original clips.
          h.history.undo(cycle === 0 ? stale : presentRows(base), h.apply);
          await h.settled();
          expect(h.takeOut).toHaveBeenLastCalledWith([x.id, y.id]);
          expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual(
            base.map((row) => row.id),
          );
          expect(h.history.getState().future).toHaveLength(1);
          h.history.redo(presentRows(base), h.apply);
          await h.settled();
          expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(applied));
        }
        expect(h.failed).not.toHaveBeenCalled();
      } finally {
        h.history.dispose();
      }
    },
  );

  it('extends an image batch below a rotation so Undo rejoins full A and Redo preserves the edit', async () => {
    const t = await setup();
    await resetEdit(t.a);
    const before = (await segmentsForDraft(t.d))[0];
    const at = t.anchor(before);
    const x = t.object('photo1');
    const y = t.object('photo2');
    const h = databaseHistory(t.d);
    const key = 'photos';
    try {
      await h.history.beginBatch(key);
      await insertSegments(t.d, at, [x]);
      h.history.recordAdded(takeClipsAdded(t.d), takeClipSplits(t.d), key);
      expect(h.history.getState().past.map((step) => step.kind)).toEqual(['added']);

      // The first photo is visible while the second still prepares. Its batch step already
      // exists when the user rotates A-left, so that later edit must stay above the batch.
      h.history.record(await h.present(), null);
      const left = (await segmentsForDraft(t.d))[0];
      await setClipEdit(t.a, { ...parseEdit(left.editState)!, rotation: 1 });
      await insertSegments(t.d, at, [y]);
      h.history.recordAdded(takeClipsAdded(t.d), takeClipSplits(t.d), key);
      h.history.endBatch(key);
      expect(h.history.getState().past.map((step) => step.kind)).toEqual(['added', 'state']);
      const applied = await segmentsForDraft(t.d);
      expect(applied.map((row) => row.id)).toEqual([t.a, x.id, y.id, `${t.d}-right`, t.b]);

      h.history.undo(await h.present(), h.apply); // Undo the later rotation first.
      await h.settled();
      expect(clipRender((await segmentsForDraft(t.d))[0])).toMatchObject({
        inMs: 0,
        outMs: 1500,
        rotation: 0,
      });
      h.history.undo(await h.present(), h.apply); // One batch Undo removes both photos and rejoins A.
      await h.settled();
      let original = (await segmentsForDraft(t.d))[0];
      expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
      expect(contentRows([original])).toEqual(contentRows([before]));
      expect(parseEdit(original.editState)?.baseWindow).toBeUndefined();
      await resetEdit(t.a);
      original = (await segmentsForDraft(t.d))[0];
      expect(clipRender(original)).toMatchObject({ inMs: 0, outMs: 4000, rotation: 0, speed: 1 });

      h.history.redo(await h.present(), h.apply); // The batch returns before its later edit.
      await h.settled();
      expect(clipRender((await segmentsForDraft(t.d))[0])).toMatchObject({
        inMs: 0,
        outMs: 1500,
        rotation: 0,
      });
      h.history.redo(await h.present(), h.apply);
      await h.settled();
      const redone = await segmentsForDraft(t.d);
      expect(contentRows(redone)).toEqual(contentRows(applied));
      expect(clipRender(redone[0])).toMatchObject({ inMs: 0, outMs: 1500, rotation: 1 });
      expect(bytes(t.video)).toBe('original video bytes');
      expect(h.failed).not.toHaveBeenCalled();
    } finally {
      h.history.endBatch(key);
      h.history.dispose();
    }
  });

  it('splits only once for a batch continuing at the same frozen anchor', async () => {
    const t = await setup();
    const anchor = t.anchor();
    const x = t.object('x');
    const y = t.object('y');
    await insertSegments(t.d, anchor, [x]);
    await insertSegments(t.d, anchor, [y]);
    expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual([
      t.a,
      x.id,
      y.id,
      `${t.d}-right`,
      t.b,
    ]);
    expect(t.heard.map((event) => !!event.split)).toEqual([true, false]);
    const taken = (await takeOutSegments([x.id, y.id], [t.heard[0].split!]))!;
    retained.push(taken);
    expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
    await restoreSegments(taken);
    expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual([
      t.a,
      x.id,
      y.id,
      `${t.d}-right`,
      t.b,
    ]);
  });

  it.each(['original', 'right'])(
    'restores the earliest original when grouped additions split the %s half again',
    async (half) => {
      const t = await setup();
      const x = t.object('x');
      const y = t.object('y');
      await insertSegments(t.d, t.anchor(), [x]);
      const first = await segmentsForDraft(t.d);
      const target = half === 'original' ? first[0] : first[2];
      await insertSegments(
        t.d,
        t.anchor(target, half === 'original' ? 1000 : 2500, `${t.d}-second-right`),
        [y],
      );
      const appliedIds = (await segmentsForDraft(t.d)).map((r) => r.id);
      const taken = (await takeOutSegments(
        [x.id, y.id],
        t.heard.flatMap((e) => (e.split ? [e.split] : [])),
      ))!;
      retained.push(taken);
      expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual([t.a, t.b]);
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      await restoreSegments(taken);
      expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual(appliedIds);
    },
  );

  it('normalizes legacy baked clips without copying or losing either original file', async () => {
    const t = await setup(true);
    await insertSegments(t.d, t.anchor(), [t.object()]);
    const rows = await segmentsForDraft(t.d);
    expect(rows[0].originalFilename).toBe(t.baked);
    expect(rows[2].originalFilename).toBe(t.baked);
    expect(rows[0].editedFilename).toBeNull();
    expect(bytes(t.video)).toBe('original video bytes');
    expect(bytes(t.baked)).toBe('baked video bytes');
    const taken = (await takeOutSegments([t.heard[0].segmentIds[0]], [t.heard[0].split!]))!;
    retained.push(taken);
    expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
    await restoreSegments(taken);
  });

  it.each([500, 3500, NaN])(
    'rejects an invalid interior cut %s without leaving fragments',
    async (cut) => {
      const t = await setup();
      await expect(insertSegments(t.d, t.anchor(t.before, cut), [t.object()])).rejects.toThrow(
        /inside/,
      );
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      expect(t.heard).toEqual([]);
    },
  );

  it('does not split for an empty/cancelled insertion', async () => {
    const t = await setup();
    expect(await insertSegments(t.d, t.anchor(), [])).toEqual([]);
    expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
    expect(t.heard).toEqual([]);
  });

  it('rejects a changed or deleted source instead of silently appending', async () => {
    const t = await setup();
    const anchor = t.anchor();
    conn.runSync(
      'UPDATE segments SET edit_state = ? WHERE id = ?',
      JSON.stringify({ ...edit, speed: 1 }),
      t.a,
    );
    await expect(insertSegments(t.d, anchor, [t.object()])).rejects.toThrow(/changed/);
    await deleteSegment(t.a);
    await expect(insertSegments(t.d, anchor, [t.object()])).rejects.toThrow(/changed/);
    expect((await segmentsForDraft(t.d)).map((r) => r.id)).toEqual([t.b]);
    expect(t.heard).toEqual([]);
  });

  it('waits for pending edit writes before validating the frozen source', async () => {
    const t = await setup();
    const anchor = t.anchor();
    let reached!: () => void;
    let finish!: () => void;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const writing = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const restoreBarrier = setClipWriteBarrier(() => {
      reached();
      return writing;
    });
    try {
      const adding = insertSegments(t.d, anchor, [t.object()]);
      await entered;
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      expect(t.heard).toEqual([]);
      conn.runSync(
        'UPDATE segments SET edit_state = ? WHERE id = ?',
        JSON.stringify({ ...edit, speed: 1 }),
        t.a,
      );
      finish();
      await expect(adding).rejects.toThrow(/changed/);
      expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
      expect(t.heard).toEqual([]);
    } finally {
      finish();
      restoreBarrier();
    }
  });

  it.each(['setEditState', 'setClipEdit', 'resetEdit'])(
    'a direct %s finishing its cover after a split cannot overwrite the new half',
    async (method) => {
      const t = await setup();
      let finish!: (ok: boolean) => void;
      let reached!: () => void;
      const rendering = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const thumbnail = jest.spyOn(video, 'generateThumbnailFile').mockImplementationOnce(() => {
        reached();
        return rendering;
      });
      const wideEdit = { ...edit, startMs: 0, endMs: 4000, speed: 1 };
      const saving =
        method === 'setEditState'
          ? setEditState(t.a, JSON.stringify(wideEdit))
          : method === 'setClipEdit'
            ? setClipEdit(t.a, wideEdit)
            : resetEdit(t.a);
      try {
        await entered;
        await insertSegments(t.d, t.anchor(), [t.object()]);
        const splitRows = await segmentsForDraft(t.d);
        finish(true);
        await saving;
        expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(splitRows));
        expect(clipRender(splitRows[0])).toMatchObject({ inMs: 500, outMs: 1500 });
        expect(bytes(t.video)).toBe('original video bytes');
      } finally {
        finish(true);
        await saving;
        thumbnail.mockRestore();
      }
    },
  );

  it('a failed split leaves a direct edit free to finish', async () => {
    const t = await setup();
    let finish!: (ok: boolean) => void;
    let reached!: () => void;
    const rendering = new Promise<boolean>((resolve) => {
      finish = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const thumbnail = jest.spyOn(video, 'generateThumbnailFile').mockImplementationOnce(() => {
      reached();
      return rendering;
    });
    const wideEdit = { ...edit, startMs: 0, endMs: 4000, speed: 1 };
    const saving = setClipEdit(t.a, wideEdit);
    try {
      await entered;
      await expect(insertSegments(t.d, t.anchor(), [{ ...t.object(), id: t.b }])).rejects.toThrow();
      finish(true);
      await saving;
      const original = (await segmentsForDraft(t.d))[0];
      expect(clipRender(original)).toMatchObject({ inMs: 0, outMs: 4000, speed: 1 });
      expect(parseEdit(original.editState)?.baseWindow).toBeUndefined();
      expect(t.heard).toEqual([]);
    } finally {
      finish(true);
      await saving;
      thumbnail.mockRestore();
    }
  });

  it.each(['undo', 'redo'])(
    'a direct save finishing after compound %s cannot overwrite its restored row',
    async (direction) => {
      const t = await setup();
      const x = t.object();
      await insertSegments(t.d, t.anchor(), [x]);
      const split = t.heard[0].split!;
      let taken: TakenOutClips | null = null;
      if (direction === 'redo') {
        taken = await takeOutSegments([x.id], [split]);
        retained.push(taken!);
      }
      let finish!: (ok: boolean) => void;
      let reached!: () => void;
      const rendering = new Promise<boolean>((resolve) => {
        finish = resolve;
      });
      const entered = new Promise<void>((resolve) => {
        reached = resolve;
      });
      const thumbnail = jest.spyOn(video, 'generateThumbnailFile').mockImplementationOnce(() => {
        reached();
        return rendering;
      });
      const saving = setClipEdit(t.a, { ...edit, startMs: 0, endMs: 4000, speed: 1 });
      try {
        await entered;
        if (direction === 'undo') {
          taken = await takeOutSegments([x.id], [split]);
          retained.push(taken!);
        } else await restoreSegments(taken!);
        const restored = await segmentsForDraft(t.d);
        finish(true);
        await saving;
        expect(contentRows(await segmentsForDraft(t.d))).toEqual(contentRows(restored));
        expect(bytes(t.video)).toBe('original video bytes');
      } finally {
        finish(true);
        await saving;
        thumbnail.mockRestore();
      }
    },
  );

  it('skips a queued cleanup cover when a newer user edit is rendering', async () => {
    const t = await setup();
    let finishFirst!: (ok: boolean) => void;
    let finishUser!: (ok: boolean) => void;
    let reachedFirst!: () => void;
    let reachedUser!: () => void;
    let reachedTail!: () => void;
    const first = new Promise<boolean>((resolve) => {
      finishFirst = resolve;
    });
    const user = new Promise<boolean>((resolve) => {
      finishUser = resolve;
    });
    const enteredFirst = new Promise<void>((resolve) => {
      reachedFirst = resolve;
    });
    const enteredUser = new Promise<void>((resolve) => {
      reachedUser = resolve;
    });
    const enteredTail = new Promise<void>((resolve) => {
      reachedTail = resolve;
    });
    let calls = 0;
    let userCovers = 0;
    let targetId: string | undefined;
    let tailId: string | undefined;
    const thumbnail = jest.spyOn(video, 'generateThumbnailFile').mockImplementation((_, output) => {
      if (++calls === 1) {
        reachedFirst();
        return first;
      }
      if (targetId && output.includes(`${targetId}.cover.`)) {
        if (++userCovers === 1) {
          reachedUser();
          return user;
        }
      }
      if (tailId && output.includes(`${tailId}.cover.`)) reachedTail();
      return Promise.resolve(true);
    });
    let saving: Promise<void> | undefined;
    try {
      const result = await cutTranscriptRanges(t.d, [
        {
          clipId: t.a,
          sourceKey: renderKey(t.before),
          captionKey: t.before.captionEdit,
          fps: 30,
          ranges: [
            { startMs: 1000, endMs: 1200 },
            { startMs: 2000, endMs: 2200 },
          ],
        },
      ]);
      retained.push(...result.splits.map((split) => split.before));
      await enteredFirst;
      [targetId, tailId] = result.ids.slice(1);
      expect(targetId).toBeDefined();
      expect(tailId).toBeDefined();
      const target = (await segmentsForDraft(t.d)).find((row) => row.id === targetId)!;
      saving = setClipEdit(target.id, { ...parseEdit(target.editState)!, speed: 3, rotation: 2 });
      await enteredUser;
      finishFirst(true);
      // The last cover proves the serial worker has passed the actively edited middle clip.
      await enteredTail;
      finishUser(true);
      await saving;
      const saved = (await segmentsForDraft(t.d)).find((row) => row.id === targetId)!;
      expect(clipRender(saved)).toMatchObject({ speed: 3, rotation: 2 });
      expect(userCovers).toBe(1);
    } finally {
      finishFirst(true);
      finishUser(true);
      await saving;
      thumbnail.mockRestore();
    }
  });

  it('renders the right cover at its cut and ignores a late pre-undo cover after redo', async () => {
    const t = await setup();
    const x = t.object();
    let finishFirst!: (ok: boolean) => void;
    let finishSecond!: (ok: boolean) => void;
    let reachedFirst!: () => void;
    let reachedSecond!: () => void;
    const first = new Promise<boolean>((resolve) => {
      finishFirst = resolve;
    });
    const second = new Promise<boolean>((resolve) => {
      finishSecond = resolve;
    });
    const enteredFirst = new Promise<void>((resolve) => {
      reachedFirst = resolve;
    });
    const enteredSecond = new Promise<void>((resolve) => {
      reachedSecond = resolve;
    });
    const outputs: string[] = [];
    const thumbnail = jest
      .spyOn(video, 'generateThumbnailFile')
      .mockImplementation((source, output, options) => {
        expect(source).toContain(t.video);
        expect(options?.startMs).toBe(1500);
        outputs.push(output);
        if (outputs.length === 1) {
          reachedFirst();
          return first;
        }
        reachedSecond();
        return second;
      });
    try {
      await insertSegments(t.d, t.anchor(), [x]);
      await enteredFirst;
      const split = t.heard[0].split!;
      const taken = (await takeOutSegments([x.id], [split]))!;
      retained.push(taken);
      await restoreSegments(taken);
      await enteredSecond;
      expect(outputs[0]).not.toBe(outputs[1]);
      expect(
        (await segmentsForDraft(t.d)).find((row) => row.id === split.rightId)?.thumbnail,
      ).toBeNull();

      finishFirst(true);
      await first;
      expect(
        (await segmentsForDraft(t.d)).find((row) => row.id === split.rightId)?.thumbnail,
      ).toBeNull();

      finishSecond(true);
      await second;
      const right = (await segmentsForDraft(t.d)).find((row) => row.id === split.rightId)!;
      expect(right.thumbnail).toContain(`${split.rightId}.cover.`);
      expect(outputs[1]).toContain(right.thumbnail!);
      expect(outputs[0]).not.toContain(right.thumbnail!);
      expect(bytes(t.video)).toBe('original video bytes');
    } finally {
      finishFirst(true);
      finishSecond(true);
      await Promise.all([first, second]);
      thumbnail.mockRestore();
    }
  });

  it('rechecks a cancellable anchor after waiting without ever splitting the draft', async () => {
    const t = await setup();
    let finish!: () => void;
    let reached!: () => void;
    let cancelled = false;
    const entered = new Promise<void>((resolve) => {
      reached = resolve;
    });
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const restoreBarrier = setClipWriteBarrier(() => {
      reached();
      return pending;
    });
    try {
      const adding = insertSegments(
        t.d,
        () => {
          if (cancelled) throw new Error('cancelled');
          return t.anchor();
        },
        [t.object()],
      );
      await entered;
      cancelled = true;
      finish();
      await expect(adding).rejects.toThrow('cancelled');
      expect((await segmentsForDraft(t.d))[0]).toEqual(t.before);
      expect((await segmentsForDraft(t.d)).map((row) => row.id)).toEqual([t.a, t.b]);
      expect(t.heard).toEqual([]);
    } finally {
      finish();
      restoreBarrier();
    }
  });

  it('rolls back both halves, labels, receipt and held-file record when insertion fails', async () => {
    const t = await setup();
    const beforeRows = await segmentsForDraft(t.d);
    const held = conn.getFirstSync(
      'SELECT value FROM settings WHERE key = ?',
      'drafts.heldForRedo',
    );
    await expect(insertSegments(t.d, t.anchor(), [{ ...t.object(), id: t.b }])).rejects.toThrow();
    expect(await segmentsForDraft(t.d)).toEqual(beforeRows);
    expect(
      conn.getFirstSync<{ n: number }>('SELECT last_clip_number AS n FROM drafts WHERE id = ?', t.d)
        ?.n,
    ).toBe(2);
    expect(t.heard).toEqual([]);
    expect(
      conn.getFirstSync('SELECT value FROM settings WHERE key = ?', 'drafts.heldForRedo'),
    ).toEqual(held);
  });

  it('preserves split bounds on save/reset and never deletes a cover shared by its sibling', async () => {
    const t = await setup();
    await insertSegments(t.d, t.anchor(), [t.object()]);
    const rightId = t.heard[0].split!.rightId;
    // Older split drafts can share a cover. Replacing it must preserve the left sibling's file.
    conn.runSync('UPDATE segments SET thumbnail = ? WHERE id = ?', t.cover, rightId);
    // The cover remains protected by its sibling even without a history snapshot holding it.
    await dropTakenOut(t.heard[0].split!.before);
    await setEditState(rightId, JSON.stringify({ ...edit, startMs: 0, endMs: 4000, speed: 1 }));
    expect(has(t.cover)).toBe(true);
    await resetEdit(rightId);
    const right = (await segmentsForDraft(t.d)).find((r) => r.id === rightId)!;
    expect(clipRender(right)).toMatchObject({
      inMs: 1500,
      outMs: 3500,
      speed: 1,
      rotation: 0,
      flipped: false,
    });
    expect(parseEdit(right.editState)?.baseWindow).toEqual({ startMs: 1500, endMs: 3500 });
    expect(has(t.cover)).toBe(true);
  });

  it('refuses redo over an original clip changed after undo', async () => {
    const t = await setup();
    const x = t.object();
    await insertSegments(t.d, t.anchor(), [x]);
    const taken = (await takeOutSegments([x.id], [t.heard[0].split!]))!;
    retained.push(taken);
    conn.runSync(
      'UPDATE segments SET edit_state = ? WHERE id = ?',
      JSON.stringify({ ...edit, speed: 1 }),
      t.a,
    );
    const changed = await segmentsForDraft(t.d);
    await expect(restoreSegments(taken)).rejects.toThrow(/changed since Undo/);
    expect(await segmentsForDraft(t.d)).toEqual(changed);
    expect(has(x.originalFilename)).toBe(true);
  });
});

it('replaces a beat in its slot with its edits and transcript, and replays both pictures', async () => {
  const t = await setup();
  const picture = t.object('stable');
  const follow = makeFollowTrack(
    {
      startMs: 500,
      endMs: 3500,
      referenceMs: 500,
      referenceX: 0.375,
      referenceY: 0.5,
      video: { width: 1600, height: 900, rotation: 0 },
    },
    [[500, 0.375, 0.5, 1, true]],
  );
  const callouts = JSON.stringify([
    {
      id: 'target',
      type: 'circle',
      x: 0.5,
      y: 0.375,
      startMs: 500,
      endMs: 3500,
      frameMs: 40,
      follow,
    },
  ]);
  conn.runSync('UPDATE segments SET callouts=? WHERE id=?', callouts, t.a);
  const motion = (s: Segment) => makeExportOverlays([s]).callouts[0].motion;
  const original = motion({ ...t.before, callouts });
  const recipe = JSON.stringify({
    schemaVersion: 1,
    algorithm: { name: 'test', version: 1 },
    ...stabilizationGeometry(
      [
        { ms: 500, x: 0.25, y: 0.25, w: 0.5 },
        { ms: 1500, x: 0.5, y: 0.25, w: 0.5 },
      ],
      1600,
      900,
    ),
  });
  await replaceBeatPicture(
    t.d,
    { id: t.a, sourceKey: renderKey(t.before) },
    {
      id: picture.id,
      originalFilename: picture.originalFilename,
      thumbnail: null,
      stabilization: recipe,
      stabilizationSource: t.video,
    },
    new AbortController().signal,
  );
  const [row, neighbor] = await segmentsForDraft(t.d);
  expect(neighbor.id).toBe(t.b);
  expect(row).toMatchObject({
    id: picture.id,
    order: t.before.order,
    label: t.before.label,
    editState: t.before.editState,
    stabilizationSource: t.video,
  });
  expect(transcript(row.id)[0].file).toBe(picture.originalFilename);
  expect(row.callouts).toBe(callouts);
  const rendered = motion(row);
  expect(rendered).not.toEqual(original);
  expect(rendered).toMatchObject([{ visible: true }, { visible: false }]);
  const stamped = JSON.stringify({ ...JSON.parse(recipe), trackingDetails: { version: 1 } });
  await saveBeatTrackingDetails(t.d, row.id, recipe, stamped);
  await expect(saveBeatTrackingDetails(t.d, row.id, recipe, stamped)).rejects.toThrow(/changed/);
  expect((await segmentsForDraft(t.d))[0]).toEqual({ ...row, stabilization: stamped });
  const h = conn.getFirstSync<{ h: string }>(
    'SELECT undo_history AS h FROM drafts WHERE id=?',
    t.d,
  );
  const step = parsePersistedHistory(h?.h, t.d)?.past.at(-1);
  if (step?.kind !== 'added') throw Error('Missing undo step');
  const taken = await takeOutSegments(step.ids, step.splits, undefined, t.d);
  expect(taken?.rows[0].stabilization).toBe(stamped);
  expect((await segmentsForDraft(t.d))[0].originalFilename).toBe(t.video);
  expect(motion((await segmentsForDraft(t.d))[0])).toEqual(original);
  await restoreSegments(taken!, undefined, t.d, step.splits);
  expect((await segmentsForDraft(t.d))[0].originalFilename).toBe(picture.originalFilename);
  expect((await segmentsForDraft(t.d))[0].stabilization).toBe(stamped);
  expect(motion((await segmentsForDraft(t.d))[0])).toEqual(rendered);
  await replaceBeatPicture(
    t.d,
    { id: row.id, sourceKey: renderKey(row) },
    { id: t.d + '-restored', originalFilename: t.video, thumbnail: null },
    new AbortController().signal,
  );
  const restored = (await segmentsForDraft(t.d))[0];
  expect(restored.callouts).toBe(callouts);
  expect(motion(restored)).toEqual(original);
});

it.each(['a split', 'a split with insertion', 'a batch extension'])(
  'rejects %s before a large stabilization path can make Undo fail',
  async (operation) => {
    const t = await setup();
    const batch = operation === 'a batch extension';
    // Undo needs the original in two places plus both halves. The applied
    // split stores just one copy, which fits even at 30,000 moving frames.
    const frames = batch ? 24_000 : 30_000;
    const crops = Array.from({ length: frames }, (_, i) => ({
      ms: (i * 1000) / 30,
      x: (i % 2) / 10,
      y: 0,
      w: 0.9,
    }));
    const stabilized = {
      ...t.object('stabilized'),
      durationMs: 1_000_000,
      stabilizationSource: t.video,
      stabilization: JSON.stringify(stabilizationGeometry(crops, 1920, 1080)),
    };
    await addSegment(t.d, stabilized);
    const anchor = t.anchor((await segmentsForDraft(t.d)).at(-1)!, 500_000);
    const insert = batch ? { ...stabilized, id: `${t.d}-copy` } : t.object('insert');
    if (batch) {
      const first = t.object('first');
      cleanups.push(() => clearUndoAdditionBatch(t.d, 'batch'));
      for (const row of [first, insert]) markUndoAdditionBatch(t.d, row.id, 'batch');
      await addSegment(t.d, first, anchor);
    }
    const rows = await segmentsForDraft(t.d);
    const draft = () => conn.getFirstSync('SELECT * FROM drafts WHERE id = ?', t.d);
    const saved = draft();
    const count = t.heard.length;
    await expect(
      operation === 'a split' ? splitSegment(t.d, anchor) : addSegment(t.d, insert, anchor),
    ).rejects.toThrow(/split.*Undo and Redo/);
    expect(await segmentsForDraft(t.d)).toEqual(rows);
    expect(draft()).toEqual(saved);
    expect(t.heard).toHaveLength(count);
  },
);

it('rejects oversized tracking details even without a prior Undo step, leaving the beat removable', async () => {
  const t = await setup();
  const source = t.object('source');
  const recipe = JSON.stringify({ schemaVersion: 1, fullSource: true });
  conn.runSync(
    'UPDATE segments SET stabilization=?, stabilization_source=? WHERE id=?',
    recipe,
    source.originalFilename,
    t.a,
  );
  conn.runSync('UPDATE drafts SET undo_history=NULL WHERE id=?', t.d);
  const before = await segmentsForDraft(t.d);
  const snapshot = () =>
    conn.getFirstSync('SELECT undo_history, last_modified FROM drafts WHERE id=?', t.d);
  const history = snapshot();
  // The second recipe itself fits, but both copies in the next Redo receipt do not.
  for (const size of [HISTORY_MAX_JSON_BYTES + 1, HISTORY_MAX_JSON_BYTES / 2]) {
    const stamped = JSON.stringify({ ...JSON.parse(recipe), trackingDetails: 'x'.repeat(size) });
    await expect(saveBeatTrackingDetails(t.d, t.a, recipe, stamped)).rejects.toThrow(
      /Undo and Redo/,
    );
    expect(await segmentsForDraft(t.d)).toEqual(before);
    expect(snapshot()).toEqual(history);
  }
  await replaceBeatPicture(
    t.d,
    { id: t.a, sourceKey: renderKey(before[0]) },
    { id: source.id, originalFilename: source.originalFilename, thumbnail: null },
    new AbortController().signal,
  );
  expect((await segmentsForDraft(t.d))[0].stabilization).toBeNull();
});

it.each(['replace', 'copy'])('checks a new stamped render before committing %s', async (mode) => {
  const t = await setup();
  const picture = t.object('render');
  const apply = (size: number) => {
    const stamped = {
      ...picture,
      stabilizationSource: t.video,
      stabilization: JSON.stringify({ schemaVersion: 1, trackingDetails: 'x'.repeat(size) }),
    };
    return mode === 'copy'
      ? addSegment(t.d, stamped)
      : replaceBeatPicture(
          t.d,
          { id: t.a, sourceKey: renderKey(t.before) },
          stamped,
          new AbortController().signal,
        );
  };
  const before = await segmentsForDraft(t.d);
  await expect(apply(HISTORY_MAX_JSON_BYTES / 2)).rejects.toThrow(/Undo and Redo/);
  expect(await segmentsForDraft(t.d)).toEqual(before);
  await apply(100);
  const stored = (await segmentsForDraft(t.d)).find((row) => row.id === picture.id);
  expect(JSON.parse(stored!.stabilization!).trackingDetails).toHaveLength(100);
});

it('rejects a stamp that would push the prior stabilization Undo over its reciprocal limit', async () => {
  const t = await setup();
  const previous = t.object('previous');
  const picture = t.object('render');
  const older = JSON.stringify({ schemaVersion: 1, trackingDetails: 'x'.repeat(800_000) });
  conn.runSync(
    'UPDATE segments SET stabilization=?, stabilization_source=? WHERE id=?',
    older,
    previous.originalFilename,
    t.a,
  );
  const recipe = JSON.stringify({ schemaVersion: 1 });
  await replaceBeatPicture(
    t.d,
    { id: t.a, sourceKey: renderKey(t.before) },
    {
      id: picture.id,
      originalFilename: picture.originalFilename,
      stabilization: recipe,
      stabilizationSource: previous.originalFilename,
    },
    new AbortController().signal,
  );
  const snapshot = () =>
    conn.getFirstSync('SELECT undo_history, last_modified FROM drafts WHERE id=?', t.d);
  const before = snapshot();
  const stamped = JSON.stringify({ ...JSON.parse(recipe), trackingDetails: 'x'.repeat(600_000) });
  await expect(saveBeatTrackingDetails(t.d, picture.id, recipe, stamped)).rejects.toThrow(
    /Undo and Redo/,
  );
  expect((await segmentsForDraft(t.d))[0].stabilization).toBe(recipe);
  expect(snapshot()).toEqual(before);
});

it('allows diagnostics but protects picture changes on older stabilized beats with Follow', async () => {
  const t = await setup();
  const source = t.object('source');
  const follow = makeFollowTrack(
    {
      startMs: 0,
      endMs: 1000,
      referenceMs: 0,
      referenceX: 0.5,
      referenceY: 0.5,
      video: { width: 900, height: 1600, rotation: 0 },
    },
    [[0, 0.5, 0.5, 1, true]],
  );
  const callouts = JSON.stringify([
    { id: 'target', type: 'arrow', x: 0.5, y: 0.5, startMs: 0, endMs: 1000, follow },
  ]);
  const recipe = JSON.stringify({ schemaVersion: 1 });
  conn.runSync(
    'UPDATE segments SET callouts=?, stabilization=?, stabilization_source=? WHERE id=?',
    callouts,
    recipe,
    source.originalFilename,
    t.a,
  );
  const [before] = await segmentsForDraft(t.d);
  const history = () => conn.getFirstSync('SELECT undo_history FROM drafts WHERE id=?', t.d);
  const priorHistory = history();
  const oversized = JSON.stringify({
    schemaVersion: 1,
    trackingDetails: 'x'.repeat(HISTORY_MAX_JSON_BYTES / 2),
  });
  await expect(saveBeatTrackingDetails(t.d, t.a, recipe, oversized)).rejects.toThrow(
    /Undo and Redo/,
  );
  expect((await segmentsForDraft(t.d))[0]).toEqual(before);
  const stamped = JSON.stringify({
    schemaVersion: 1,
    trackingDetails: { version: 1, recalculated: true, crops: null },
  });
  await saveBeatTrackingDetails(t.d, t.a, recipe, stamped);
  const [saved] = await segmentsForDraft(t.d);
  expect(saved).toEqual({ ...before, stabilization: stamped });
  expect(history()).toEqual(priorHistory);
  await expect(
    replaceBeatPicture(
      t.d,
      { id: t.a, sourceKey: renderKey(saved) },
      { id: source.id, originalFilename: source.originalFilename, thumbnail: null },
      new AbortController().signal,
    ),
  ).rejects.toThrow(/Stay fixed/);
  expect((await segmentsForDraft(t.d))[0]).toEqual(saved);
  expect(history()).toEqual(priorHistory);
});
