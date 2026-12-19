import { afterAll, beforeAll, beforeEach, describe, expect, it, jest } from '@jest/globals';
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

// An ordered media selection into a draft, on the real migrations (node:sqlite behind the drizzle
// expo driver) and real files (expo-file-system over node:fs), with pulse-editor's `imageClip`
// standing in: it writes its "clip" into the caches folder as the native one does.
jest.mock(
  'expo-sqlite',
  () =>
    jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
      '@/test-support/expo-sqlite-node',
    ).mockModule,
);
jest.mock('@/db/client', () => {
  const { readdirSync, readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
  const { join: joinPath } = jest.requireActual<typeof import('node:path')>('node:path');
  const { SQLiteDatabase } = jest.requireActual<typeof import('@/test-support/expo-sqlite-node')>(
    '@/test-support/expo-sqlite-node',
  );
  const { drizzle } =
    jest.requireActual<typeof import('drizzle-orm/expo-sqlite')>('drizzle-orm/expo-sqlite');
  const conn = new SQLiteDatabase(':memory:');
  conn.execSync('PRAGMA foreign_keys = ON');
  const dir = joinPath(__dirname, '../../../drizzle');
  for (const file of readdirSync(dir)
    .filter((f) => /^\d{4}_.*\.sql$/.test(f))
    .sort()) {
    for (const statement of readFileSync(joinPath(dir, file), 'utf8').split(
      '--> statement-breakpoint',
    )) {
      if (statement.trim()) conn.execSync(statement);
    }
  }
  return { expoDb: conn, db: drizzle(conn as never) };
});
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
type ImageClip = (
  uri: string,
  options: Record<string, unknown>,
  controls: { signal?: AbortSignal; onProgress?: (f: number) => void },
) => Promise<{ uri: string; durationMs: number; encoded: boolean; bitrate: number }>;
const mockImageClip = jest.fn<ImageClip>();
jest.mock(
  '@mieweb/pulse-editor',
  () => ({ imageClip: (...args: Parameters<ImageClip>) => mockImageClip(...args) }),
  { virtual: true },
);
const mockConform = jest.fn<typeof import('@/utils/contract-gate').conformToContract>();
jest.mock('@/utils/contract-gate', () => ({
  conformToContract: (...args: Parameters<typeof mockConform>) => mockConform(...args),
}));
const mockThumbnail = jest.fn<typeof import('@/utils/video').generateThumbnailFile>();
jest.mock('@/utils/video', () => ({
  getDurationMs: async () => 3000,
  generateThumbnailFile: (...args: Parameters<typeof mockThumbnail>) => mockThumbnail(...args),
  coverFailed: () => {},
  markCoverInFlight: () => {},
}));
jest.mock('@/db/secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `draft${++n}` };
});

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { anchorAtSlot, type ClipAnchor, onClipsAdded } from '@/core/clip-anchor';
import { setClipWriteBarrier } from '@/core/draft-write-barrier';
import { expoDb } from '@/db/client';
import {
  addSegment,
  createDraft,
  deleteDraft,
  dropTakenOut,
  segmentsForDraft,
  takeOutSegments,
} from '@/db/drafts';
import { hasLocalReceipt } from '@/db/local-settings';
import { env } from '@/test-support/expo-fs-node';
import { clearUndoAdditionBatch, markUndoAdditionBatch } from '@/core/undo-additions';
import { canNarrateStill, renderKey } from '@/utils/segment-window';
import { isStillImagePath } from '@/utils/media-paths';
import { addExternalClip, storeClip } from './add-external-clip';
import { addMediaClips, type PickedMedia } from './add-media-clips';
/* eslint-enable import/first */

const ROOT = mkdtempSync(join(tmpdir(), 'pulse-image-clips-'));
beforeAll(() => {
  Object.assign(env, { docDir: join(ROOT, 'Documents'), cacheDir: join(ROOT, 'Caches') });
  for (const dir of [env.docDir, env.cacheDir]) mkdirSync(dir, { recursive: true });
});
afterAll(() => rmSync(ROOT, { recursive: true, force: true }));

/** The clips each `imageClip` call wrote into the caches folder, by call. */
let outputs: string[] = [];
const UNREADABLE = "This image can't be read on this device.";
/** imageClip as the native one behaves: a file in the caches folder, or a rejection. */
function makeClip(uri: string): ReturnType<ImageClip> {
  if (uri.includes('unreadable')) return Promise.reject(new Error(UNREADABLE));
  const out = join(env.cacheDir, `image-${outputs.length}.mp4`);
  writeFileSync(out, `clip of ${uri}`);
  outputs.push(out);
  return Promise.resolve({ uri: `file://${out}`, durationMs: 3000, encoded: true, bitrate: 1 });
}
beforeEach(() => {
  outputs = [];
  mockConform.mockReset();
  mockConform.mockResolvedValue(null);
  mockThumbnail.mockReset();
  mockThumbnail.mockImplementation(async () => false);
  mockImageClip.mockReset();
  mockImageClip.mockImplementation((uri) => makeClip(uri));
});

const conn = expoDb as unknown as {
  getAllSync: <T>(sql: string, ...params: unknown[]) => T[];
  runSync: (sql: string, ...params: unknown[]) => unknown;
};
const ids = (draftId: string) =>
  conn
    .getAllSync<{ id: string }>(
      'SELECT id FROM segments WHERE draft_id = ? ORDER BY sort_order',
      draftId,
    )
    .map((r) => r.id);
/** A draft with clips a, b, c. */
async function abc(): Promise<string> {
  const draftId = await createDraft();
  for (const id of ['a', 'b', 'c']) {
    await addSegment(draftId, {
      id: `${draftId}${id}`,
      originalFilename: `drafts/${draftId}/segments/${id}.mp4`,
      durationMs: 1000,
    });
  }
  return draftId;
}
const s = (draftId: string, id: string) => `${draftId}${id}`;
function image(name: string, extension = 'heic'): PickedMedia {
  const file = join(env.cacheDir, extension ? `${name}.${extension}` : name);
  writeFileSync(file, name);
  return { uri: `file://${file}`, type: 'image' };
}
const images = (...names: string[]) => names.map((name) => image(name));
function video(name: string): PickedMedia {
  const path = join(env.cacheDir, `${name}.mp4`);
  writeFileSync(path, name);
  return { uri: `file://${path}`, type: 'video' };
}
const signal = () => new AbortController().signal;

describe('retriable clip deliveries', () => {
  it('retains the last committed delivery across Undo and replaces it only with the next delivery', async () => {
    const draft = await createDraft();
    const key = 'test.lastTake';
    const deliver = (id: string) =>
      addExternalClip(video(id).uri, draft, id, {
        signal: signal(),
        localReceiptKey: key,
      });
    await deliver('first-take');
    const taken = await takeOutSegments(['first-take']);
    expect(ids(draft)).toEqual([]);
    expect(hasLocalReceipt(key, 'first-take')).toBe(true);
    await dropTakenOut(taken!);
    await addExternalClip(video('ordinary').uri, draft, 'ordinary', { signal: signal() });
    expect(hasLocalReceipt(key, 'first-take')).toBe(true);
    await deliver('next-take');
    expect(hasLocalReceipt(key, 'first-take')).toBe(false);
    expect(hasLocalReceipt(key, 'next-take')).toBe(true);
  });

  it('rolls back the clip and does not announce an addition when the receipt cannot commit', async () => {
    const draft = await abc();
    const before = await segmentsForDraft(draft);
    const added = jest.fn();
    const stop = onClipsAdded(added);
    conn.runSync(`CREATE TRIGGER reject_receipt BEFORE INSERT ON local_settings
      WHEN NEW.key = 'test.failedTake' BEGIN SELECT RAISE(ABORT, 'receipt write failed'); END`);
    try {
      await expect(
        addExternalClip(video('failed').uri, draft, 'failed', {
          signal: signal(),
          localReceiptKey: 'test.failedTake',
          anchor: { before: before[1].id },
        }),
      ).rejects.toThrow(/receipt write failed|local_settings/);
      expect(await segmentsForDraft(draft)).toEqual(before);
      expect(hasLocalReceipt('test.failedTake', 'failed')).toBe(false);
      expect(added).not.toHaveBeenCalled();
    } finally {
      stop();
      conn.runSync('DROP TRIGGER reject_receipt');
    }
  });
});

describe('addMediaClips', () => {
  it('retains each full photo after the picker releases it and leaves videos at their own length', async () => {
    const d = await abc();
    const picks = [
      image('camera', 'jpg'),
      image('library', 'HEIC'),
      image('transparent', 'png'),
      image('unnamed', ''),
      video('movie'),
    ];
    const { added } = await addMediaClips(picks, d, {
      signal: signal(),
      onItemFinished: (index) => rmSync(picks[index].uri.slice('file://'.length)),
    });
    const clips = await segmentsForDraft(d);
    for (const [index, ext] of ['jpg', 'heic', 'png', 'img'].entries()) {
      const still = clips.find((seg) => seg.id === added[index])!;
      expect(still.durationMs).toBe(3000);
      expect(still.stillImage).toBe(`drafts/${d}/segments/${still.id}.still.${ext}`);
      expect(canNarrateStill(still)).toBe(true);
      expect(isStillImagePath(still.stillImage)).toBe(true);
      expect(readFileSync(join(env.docDir, still.stillImage!), 'utf8')).toBe(
        ['camera', 'library', 'transparent', 'unnamed'][index],
      );
      expect(existsSync(join(env.docDir, still.originalFilename))).toBe(true);
    }
    expect(clips.find((seg) => seg.id === added[4])!.stillImage).toBeNull();
  });

  it('stores mixed media in tap order at one split and checkpoints a single Undo step', async () => {
    const d = await abc();
    const [first] = await segmentsForDraft(d);
    const source = join(env.docDir, first.originalFilename);
    mkdirSync(dirname(source), { recursive: true });
    writeFileSync(source, 'clip to split');
    const rightId = `${d}-right`;
    const anchor = {
      before: first.id,
      split: { rightId, sourceMs: 500, sourceKey: renderKey(first), offsetMs: 500 },
    };
    const picks = [video('zulu'), image('middle'), video('alpha')];
    const output = join(env.cacheDir, 'converted-zulu.mp4');
    writeFileSync(output, 'converted zulu');
    mockConform.mockResolvedValueOnce({
      path: `file://${output}`,
      engine: 'AVFoundation',
      mergeMatch: true,
      notes: [],
    });
    const key = 'mixed-picker';
    try {
      const result = await addMediaClips(picks, d, {
        signal: signal(),
        anchor: () => anchor,
        onWriting: (id) => markUndoAdditionBatch(d, id, key),
      });
      expect(ids(d)).toEqual([first.id, ...result.added, rightId, s(d, 'b'), s(d, 'c')]);
      const contents = result.added.map((id) =>
        readFileSync(join(env.docDir, 'drafts', d, 'segments', id + '.mp4'), 'utf8'),
      );
      expect(contents).toEqual(['converted zulu', 'clip of ' + picks[1].uri, 'alpha']);
      expect(mockConform.mock.calls.map(([uri]) => uri)).toEqual([picks[0].uri, picks[2].uri]);
      expect(existsSync(output)).toBe(false);
      expect(existsSync(picks[2].uri.replace('file://', ''))).toBe(true);
      const [row] = conn.getAllSync<{ undo_history: string }>(
        'SELECT undo_history FROM drafts WHERE id = ?',
        d,
      );
      const { past } = JSON.parse(row.undo_history);
      expect(past.filter((step: { batchKey?: string }) => step.batchKey === key)).toEqual([
        expect.objectContaining({
          ids: result.added,
          splits: [expect.objectContaining({ rightId, firstInsertedId: result.added[0] })],
        }),
      ]);
    } finally {
      clearUndoAdditionBatch(d, key);
    }
  });

  it('skips unreadable videos and unknown assets and stores the following selections', async () => {
    const d = await abc();
    mockConform.mockRejectedValueOnce(new Error('Clip has no video stream.'));
    const finished: number[] = [];
    const result = await addMediaClips(
      [video('damaged'), { type: 'unknown', uri: 'unknown.asset' }, video('good'), image('last')],
      d,
      {
        signal: signal(),
        onItemFinished: (index) => finished.push(index),
        onProgress: ({ index }) => expect(finished).toHaveLength(index),
      },
    );
    expect(finished).toEqual([0, 1, 2, 3]);
    expect(result.skipped).toEqual([
      { index: 0, why: 'Clip has no video stream' },
      { index: 1, why: 'Unsupported media type' },
    ]);
    expect(result.added).toHaveLength(2);
    expect(ids(d)).toEqual([s(d, 'a'), s(d, 'b'), s(d, 'c'), ...result.added]);
  });

  it('stops when conversion runs out of storage and keeps the clips already saved', async () => {
    const d = await abc();
    const before = ids(d);
    const stored: string[] = [];
    const finished: number[] = [];
    mockConform.mockRejectedValueOnce(new Error('Conversion failed: ENOSPC'));
    await expect(
      addMediaClips([image('first'), video('large'), video('later')], d, {
        signal: signal(),
        onAdded: (id) => stored.push(id),
        onItemFinished: (index) => finished.push(index),
      }),
    ).rejects.toThrow('ENOSPC');
    expect(finished).toEqual([0]);
    expect(stored).toHaveLength(1);
    expect(ids(d)).toEqual([...before, ...stored]);
    expect(mockConform).toHaveBeenCalledTimes(1);
  });

  it('makes each image in the recorder’s format and lands them in order at the anchor', async () => {
    const d = await abc();
    const result = await addMediaClips(images('one', 'two', 'three'), d, {
      signal: signal(),
      anchor: () => ({ before: s(d, 'b') }),
    });
    expect(result.cancelled).toBe(false);
    expect(result.skipped).toEqual([]);
    expect(ids(d)).toEqual([s(d, 'a'), ...result.added, s(d, 'b'), s(d, 'c')]);
    expect(mockImageClip.mock.calls.map(([uri]) => uri)).toEqual(
      images('one', 'two', 'three').map((item) => item.uri),
    );
    // The recorder's format before the first recording (iOS): the portrait canvas coded sideways
    // under a 90° tag, 30 fps, 5 Mbps, mono 48 kHz; 3 s on black.
    expect(mockImageClip.mock.calls[0][1]).toEqual({
      width: 1080,
      height: 1920,
      rotation: 90,
      fps: 30,
      bitrate: 5_000_000,
      audio: { sampleRate: 48000, channels: 1 },
      durationMs: 3000,
      background: '#000000',
    });
    // Each clip is in the draft's folder, and imageClip's output in the caches folder is gone.
    for (const id of result.added) {
      expect(existsSync(join(env.docDir, `drafts/${d}/segments/${id}.mp4`))).toBe(true);
    }
    expect(outputs.filter(existsSync)).toEqual([]);
  });

  it('keeps its place when one of its clips, or its anchor’s clip, is deleted mid-batch', async () => {
    const d = await abc();
    const added: string[] = [];
    mockImageClip.mockImplementation(async (uri) => {
      // The first image's clip is deleted (the editor's trash) while the second is being made,
      // and b (the clip the batch goes before) while the third is.
      if (uri.includes('two')) conn.runSync('DELETE FROM segments WHERE id = ?', added[0]);
      if (uri.includes('three')) conn.runSync('DELETE FROM segments WHERE id = ?', s(d, 'b'));
      return makeClip(uri);
    });
    const result = await addMediaClips(images('one', 'two', 'three'), d, {
      signal: signal(),
      anchor: () => anchorAtSlot(1, ids(d)),
      onAdded: (id) => added.push(id),
    });
    // Two and three still between a and c, in order, not at the end.
    expect(ids(d)).toEqual([s(d, 'a'), ...result.added.slice(1), s(d, 'c')]);
  });

  it('reads its anchor once, as the first clip is written (a cursor moved later isn’t followed)', async () => {
    const d = await abc();
    let cursor: ClipAnchor = anchorAtSlot(1, ids(d));
    const read = jest.fn(() => cursor);
    mockImageClip.mockImplementation(async (uri) => {
      // Moved while the second image is made.
      if (uri.includes('two')) cursor = anchorAtSlot(3, ids(d));
      return makeClip(uri);
    });
    const result = await addMediaClips(images('one', 'two'), d, { signal: signal(), anchor: read });
    expect(read).toHaveBeenCalledTimes(1);
    expect(ids(d)).toEqual([s(d, 'a'), ...result.added, s(d, 'b'), s(d, 'c')]);
  });

  it('tells each clip’s id before its row is written, then once it is', async () => {
    const d = await abc();
    const events: string[] = [];
    const stop = onClipsAdded((added) => events.push(`inserted ${added.segmentIds.join()}`));
    try {
      await addMediaClips(images('one'), d, {
        signal: signal(),
        onWriting: (id) => events.push(`writing ${id}`),
        onAdded: (id) => events.push(`added ${id}`),
      });
    } finally {
      stop();
    }
    const id = events[0].slice('writing '.length);
    expect(events).toEqual([`writing ${id}`, `inserted ${id}`, `added ${id}`]);
  });

  it('reports progress in whole percents of the batch', async () => {
    const d = await abc();
    mockImageClip.mockImplementation(async (uri, _options, { onProgress }) => {
      for (let i = 1; i <= 1000; i++) onProgress?.(i / 1000);
      return makeClip(uri);
    });
    const steps: { index: number; fraction: number }[] = [];
    await addMediaClips(images('one', 'two'), d, {
      signal: signal(),
      onProgress: ({ index, fraction }) => steps.push({ index, fraction }),
    });
    // Each image's start, each whole percent of the batch (50 per image), and each image's end.
    expect(steps.length).toBeLessThanOrEqual(2 * 52);
    expect(steps.filter((p) => p.fraction === 0).map((p) => p.index)).toEqual([0, 1]);
    expect(steps.filter((p) => p.fraction === 1).map((p) => p.index)).toEqual([0, 1]);
  });

  it('skips an image it can’t read and adds the rest', async () => {
    const d = await abc();
    const added: string[] = [];
    const result = await addMediaClips(images('one', 'unreadable', 'three'), d, {
      signal: signal(),
      onAdded: (id) => added.push(id),
    });
    // The reason as the debug log keeps it (describeError: one line, no closing period).
    expect(result.skipped).toEqual([{ index: 1, why: UNREADABLE.replace(/\.$/, '') }]);
    expect(result.added).toEqual(added);
    expect(ids(d)).toEqual([s(d, 'a'), s(d, 'b'), s(d, 'c'), ...added]);
    expect(added).toHaveLength(2);
  });

  it('makes no draft when no image can be read', async () => {
    const make = jest.fn(async () => createDraft());
    const result = await addMediaClips(images('unreadable-1', 'unreadable-2'), make, {
      signal: signal(),
    });
    expect(make).not.toHaveBeenCalled();
    expect(result).toMatchObject({ draftId: null, added: [], cancelled: false });
    expect(result.skipped.map((skip) => skip.index)).toEqual([0, 1]);
  });

  it('makes the draft once, with the first clip', async () => {
    const make = jest.fn(async () => createDraft());
    const result = await addMediaClips(images('unreadable', 'two', 'three'), make, {
      signal: signal(),
    });
    expect(make).toHaveBeenCalledTimes(1);
    expect(ids(result.draftId!)).toEqual(result.added);
    expect(result.added).toHaveLength(2);
  });

  it('stops on a cancel: the clips added stay, the one being made is dropped', async () => {
    const d = await abc();
    const abort = new AbortController();
    mockImageClip.mockImplementation(async (uri, _options, { signal: jobSignal }) => {
      if (!uri.includes('two')) return makeClip(uri);
      // Pulse leaves while the second is being made: the native job stops and rejects.
      const made = await makeClip(uri);
      abort.abort();
      expect(jobSignal?.aborted).toBe(true);
      return made; // finished just as the abort landed
    });
    const steps: number[] = [];
    const result = await addMediaClips(images('one', 'two', 'three'), d, {
      signal: abort.signal,
      onProgress: ({ index }) => steps.push(index),
    });
    expect(result.cancelled).toBe(true);
    expect(result.added).toHaveLength(1);
    expect(ids(d)).toEqual([s(d, 'a'), s(d, 'b'), s(d, 'c'), result.added[0]]);
    expect(mockImageClip).toHaveBeenCalledTimes(2);
    expect(steps).toEqual([0, 1]);
    // Only the completed still owns a durable source.
    expect(
      readdirSync(join(env.docDir, `drafts/${d}/segments`)).filter((f) => f.includes('.still.')),
    ).toEqual([`${result.added[0]}.still.heic`]);
    // The second image's output, made as the cancel landed, isn't left in the caches folder.
    expect(outputs.filter(existsSync)).toEqual([]);
  });

  it('is not cancelled when the abort comes after the last image', async () => {
    const d = await abc();
    const abort = new AbortController();
    const result = await addMediaClips(images('one'), d, {
      signal: abort.signal,
      onAdded: () => abort.abort(),
    });
    expect(result).toMatchObject({ cancelled: false, skipped: [] });
    expect(result.added).toHaveLength(1);
  });
});

describe('stabilized beat covers', () => {
  it.each(['replace', 'copy'])('renders the retained edit for %s', async (action) => {
    const draftId = await createDraft();
    const editState = JSON.stringify({
      startMs: 750,
      endMs: 2750,
      speed: 1,
      rotation: 1,
      flipped: true,
      crop: { x: 0.2, y: 0.1, w: 0.5, h: 0.7 },
    });
    await addSegment(draftId, {
      id: `${draftId}-original`,
      originalFilename: `drafts/${draftId}/segments/source.mp4`,
      durationMs: 3000,
      editedDurationMs: 2000,
      editState,
    });
    const [source] = await segmentsForDraft(draftId);
    const original = join(env.docDir, source.originalFilename);
    mkdirSync(dirname(original), { recursive: true });
    writeFileSync(original, 'original');
    const segmentId = `${draftId}-stabilized`;
    mockThumbnail.mockImplementation(async (_video, out) => {
      writeFileSync(out.replace(/^file:\/\//, ''), 'cover');
      return true;
    });
    await storeClip(video('stabilized').uri, {
      draftId,
      segmentId,
      replace: action === 'replace' ? { id: source.id, sourceKey: renderKey(source) } : undefined,
      copyEdits: source,
      owned: false,
      signal: signal(),
      anchor: { at: 'end' },
    });
    const stored = (await segmentsForDraft(draftId)).find((row) => row.id === segmentId)!;
    expect(stored.editState).toBe(editState);
    expect(mockThumbnail).toHaveBeenCalledWith(
      expect.stringContaining(stored.originalFilename),
      expect.stringContaining(stored.thumbnail!),
      { editState, startMs: 750 },
    );
  });
});

describe('a draft deleted before the row is written', () => {
  /** The files left in the draft's segments folder (none if it's gone). */
  const leftIn = (draftId: string) => {
    const dir = join(env.docDir, `drafts/${draftId}/segments`);
    return existsSync(dir) ? readdirSync(dir) : [];
  };

  it('storeClip deletes the copy and its cover, and throws', async () => {
    const d = await abc();
    // Deleted (from Home, say) while the import converted: the copy makes its folder again.
    await deleteDraft(d);
    mockThumbnail.mockImplementation(async (_video, out) => {
      writeFileSync(out.replace(/^file:\/\//, ''), 'cover');
      return true;
    });
    const src = join(env.cacheDir, 'picked.mp4');
    writeFileSync(src, 'video');
    const photo = join(env.cacheDir, 'original.jpg');
    writeFileSync(photo, 'picture');
    await expect(
      storeClip(`file://${src}`, {
        draftId: d,
        segmentId: `${d}-1`,
        stillUri: `file://${photo}`,
        owned: false,
        signal: signal(),
        anchor: { at: 'end' },
      }),
    ).rejects.toThrow(/not found/);
    expect(leftIn(d)).toEqual([]);
    expect(existsSync(src)).toBe(true); // not owned: only read
  });

  it('canceling while editor writes finish leaves neither split metadata nor imported files', async () => {
    const d = await abc();
    const before = ids(d);
    const abort = new AbortController();
    let entered!: () => void;
    let release!: () => void;
    const waiting = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const stop = setClipWriteBarrier(() => {
      entered();
      return gate;
    });
    const src = join(env.cacheDir, 'canceled-picked.mp4');
    writeFileSync(src, 'video');
    try {
      const adding = storeClip(`file://${src}`, {
        draftId: d,
        segmentId: `${d}-canceled`,
        owned: false,
        signal: abort.signal,
        anchor: {
          before: s(d, 'a'),
          split: {
            sourceMs: 500,
            sourceKey: `drafts/${d}/segments/a.mp4`,
            rightId: `${d}-right`,
            offsetMs: 500,
          },
        },
      });
      await waiting;
      abort.abort();
      release();
      expect(await adding).toBe(false);
      expect(ids(d)).toEqual(before);
      expect(conn.getAllSync('SELECT edit_state FROM segments WHERE id = ?', s(d, 'a'))).toEqual([
        { edit_state: null },
      ]);
      expect(leftIn(d)).toEqual([]);
      expect(existsSync(src)).toBe(true);
    } finally {
      release();
      stop();
    }
  });

  it('removes the generated movie when copying the original picked photo fails', async () => {
    const d = await abc();
    const picked = image('lost');
    mockImageClip.mockImplementationOnce(async (uri) => {
      const made = await makeClip(uri);
      rmSync(uri.slice('file://'.length));
      return made;
    });
    await expect(addMediaClips([picked], d, { signal: signal() })).rejects.toThrow();
    expect(leftIn(d)).toEqual([]);
    expect(outputs.filter(existsSync)).toEqual([]);
    expect(ids(d)).toEqual([s(d, 'a'), s(d, 'b'), s(d, 'c')]);
  });

  it('addMediaClips leaves no clip behind and throws', async () => {
    const d = await abc();
    mockImageClip.mockImplementation(async (uri) => {
      const made = await makeClip(uri);
      await deleteDraft(d);
      return made;
    });
    await expect(addMediaClips(images('one'), d, { signal: signal() })).rejects.toThrow(
      /not found/,
    );
    expect(leftIn(d)).toEqual([]);
    expect(outputs.filter(existsSync)).toEqual([]);
  });
});
