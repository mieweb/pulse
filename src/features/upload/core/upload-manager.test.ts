/**
 * Orchestration tests for the upload manager. Everything effectful (DB, secure store, native
 * files, the TUS client, notifications, the Android foreground service) is mocked at the module
 * boundary; the wire behaviour under `uploadViaTus` is covered by tus-client.test.ts and the
 * pv-integration suite. These pin the model: one link, one upload; a failure or cancel unpairs
 * the draft and DELETEs what the run created; the database decides a cancel/finish race; a kill
 * fails the draft at the next launch.
 */
import { afterEach, beforeEach, describe, expect, it, jest } from '@jest/globals';

import type { Segment } from '@/db/schema';
import { sampleCard } from '@/test-support/title-card-fixture';
import type { SendFiles } from './send-files';

// ---- module-boundary mocks (hoisted by jest above the imports below) ----

// Shared state lives INSIDE the factories (exposed as `__state`) because jest hoists these
// factories above any test-file const (TDZ), so their types use only built-ins.
jest.mock('@/db/drafts', () => {
  const state = {
    // draftId → upload_status ('uploading' | 'uploaded' | null) and the paired artifactId.
    status: new Map<string, string | null>(),
    artifact: new Map<string, string>(),
    slots: new Map<string, string | null>(),
    // Every write in order, e.g. 'pair:d1', 'burn:d1', 'uploaded:d1'.
    log: [] as string[],
  };
  return {
    __state: state,
    setUploadDestination: jest.fn(async (draftId: string, destination: { artifactId: string }) => {
      state.status.set(draftId, 'uploading');
      state.artifact.set(draftId, destination.artifactId);
      state.log.push(`pair:${draftId}`);
    }),
    markUploaded: jest.fn(async (draftId: string, artifactId: string, slot?: string | null) => {
      if (state.status.get(draftId) !== 'uploading') return false;
      if (state.artifact.get(draftId) !== artifactId) return false;
      if (slot !== undefined) state.slots.set(draftId, slot);
      state.status.set(draftId, 'uploaded');
      state.log.push(`uploaded:${draftId}`);
      return true;
    }),
    burnUploadPairing: jest.fn(async (draftId: string, artifactId?: string) => {
      if (state.status.get(draftId) !== 'uploading') return false;
      if (artifactId !== undefined && state.artifact.get(draftId) !== artifactId) return false;
      state.status.set(draftId, null);
      state.artifact.delete(draftId);
      state.log.push(`burn:${draftId}`);
      return true;
    }),
    getUploadingDraftIds: jest.fn(async () =>
      [...state.status].filter(([, s]) => s === 'uploading').map(([id]) => id),
    ),
    publishedLinkCandidates: jest.fn(async () =>
      [...state.status]
        .filter(([id, s]) => s === 'uploaded' && state.slots.get(id) !== null)
        .map(([id]) => ({
          id,
          slot: state.slots.get(id) ?? id,
          status: 'uploaded',
          server: null,
          artifactId: null,
        })),
    ),
    publishedLinkSlot: (id: string) => (state.slots.has(id) ? state.slots.get(id) : id),
    nextPublishedLinkSlot: (id: string) =>
      state.slots.has(id) && state.slots.get(id) !== id ? id : 'next.' + id,
    getDraftName: jest.fn(async () => 'My Draft'),
  };
});

// The real library (migrations on node:sqlite) for the outbox cases at the end, which run the real
// `@/db/drafts` on it; everything above uses the stand-in drafts module.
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
  const dir = join(__dirname, '../../../../drizzle');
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

jest.mock('@/db/destinations', () => {
  const state = { pool: new Set<string>(), log: [] as string[] };
  return {
    __state: state,
    claimPublishDestination: (
      ...args: Parameters<typeof import('@/db/destinations').claimPublishDestination>
    ) =>
      jest
        .requireActual<typeof import('@/db/destinations')>('@/db/destinations')
        .claimPublishDestination(...args),
    deleteDestination: jest.fn(async (id: string) => {
      state.log.push(`pool-delete:${id}`);
      return state.pool.delete(id);
    }),
  };
});

jest.mock('@/db/secure-token', () => {
  const state = {
    links: new Map<string, { url: string | null; expiresAt: number | null }>(),
    credentials: new Map<string, string>(),
    deleted: [] as string[],
  };
  return {
    __state: state,
    getDestinationToken: async (id: string) => state.credentials.get(id) ?? null,
    setDestinationToken: async (id: string, token: string) => {
      state.credentials.set(id, token);
    },
    deleteDestinationToken: async (id: string) => {
      state.credentials.delete(id);
    },
    getSavedLink: jest.fn(async (id: string) => state.links.get(id) ?? null),
    setSavedLink: jest.fn(
      async (id: string, link: { url: string | null; expiresAt: number | null }) => {
        state.links.set(id, link);
      },
    ),
    deleteSavedLink: jest.fn(async (id: string) => {
      state.links.delete(id);
      state.deleted.push(id);
    }),
  };
});
jest.mock('react-native', () => ({ Platform: { OS: 'ios' } }));
jest.mock('@/db/title-card', () => ({ readTitleCard: jest.fn(async () => null) }));
jest.mock('./published-metadata', () => ({
  readPublishedMetadata: jest.fn(async (pulseId: string, publicationId: string) => ({
    pulseId,
    publicationId,
    beats: [],
    title: 'Published title',
  })),
}));
jest.mock('@/features/export/published-mp4', () => ({
  writePublishedMp4: jest.fn(
    async ({ destination }: { destination: { write(text: string): void } }) =>
      destination.write('packaged movie'),
  ),
}));
jest.mock('@/features/transcription/draft-captions', () => ({
  getDraftCaptions: jest.fn(async () => ({ lines: [{ text: 'hi', t0: 0, t1: 100 }], y: null })),
}));
jest.mock('@/features/transcription/vtt', () => ({ linesToVtt: jest.fn(() => 'WEBVTT') }));
jest.mock('@/utils/video', () => ({
  generateCoverFile: jest.fn(async (_video: string, out: string) => {
    (
      jest.requireMock('expo-file-system') as { __state: { present: Set<string> } }
    ).__state.present.add(out);
    return true;
  }),
}));
jest.mock('@/utils/file-store', () => ({
  absolutize: (p: string) => `/abs/${p}`,
  toFileUri: (p: string) => (p.startsWith('file://') ? p : `file://${p}`),
}));

jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `related-${++n}` };
});

jest.mock('expo-file-system', () => {
  // A file opened by path (the draft's export) exists; one made in a directory (a temp file)
  // exists once written.
  const state = {
    present: new Set<string>(),
    deletedFiles: [] as string[],
    deletedDirs: [] as string[],
  };
  class MockFile {
    uri: string;
    name: string;
    size = 1024;
    constructor(...parts: unknown[]) {
      this.uri = String(parts[parts.length - 1]);
      this.name = this.uri.split('/').pop() ?? 'mock';
      if (parts.length === 1) state.present.add(this.uri);
    }
    get exists() {
      return state.present.has(this.uri);
    }
    write() {
      state.present.add(this.uri);
    }
    delete() {
      state.present.delete(this.uri);
      state.deletedFiles.push(this.name);
    }
  }
  class MockDirectory {
    name: string;
    exists = true;
    constructor(...parts: unknown[]) {
      this.name = String(parts[parts.length - 1]);
    }
    create() {}
    delete() {
      state.deletedDirs.push(this.name);
    }
  }
  return { __state: state, Directory: MockDirectory, File: MockFile, Paths: { cache: '/cache' } };
});
jest.mock('expo/fetch', () => ({ fetch: jest.fn() }));
jest.mock('expo-file-system/legacy', () => ({
  getInfoAsync: jest.fn(async () => ({ exists: true, md5: 'deadbeef' })),
}));

jest.mock('./native-chunk-upload', () => {
  const state = { log: [] as string[], cancelOrphans: async (): Promise<number> => 0 };
  return {
    __state: state,
    cancelOrphanedUploadTasks: jest.fn(async () => {
      state.log.push('cancel-orphans');
      return state.cancelOrphans();
    }),
    cleanupStaleUploadTempFiles: jest.fn(() => {
      state.log.push('cleanup-chunks');
    }),
    uploadChunkNative: jest.fn(),
  };
});

jest.mock('./keep-alive', () => ({
  keepAlive: { begin: jest.fn(async () => {}), end: jest.fn(async () => {}), note: jest.fn() },
}));
const mockNotifyFailed = jest.fn(async () => {});
const mockNotifyPaused = jest.fn(async () => {});
const mockNotifyComplete = jest.fn<(linkCopied: boolean) => Promise<void>>(async () => {});
jest.mock('./notify', () => ({
  uploadNotify: {
    ensurePermission: jest.fn(async () => {}),
    complete: (linkCopied: boolean) => mockNotifyComplete(linkCopied),
    failed: () => mockNotifyFailed(),
    paused: () => mockNotifyPaused(),
  },
}));
const mockCopy = jest.fn<(text: string) => Promise<boolean>>(async () => true);
// The manager never reaches the clipboard itself: the Pulse app's shell hands it a copy function.
jest.mock('expo-clipboard', () => {
  throw new Error('upload-manager must not import the clipboard');
});

jest.mock('./capabilities', () => ({
  ...(jest.requireActual('./capabilities') as object),
  checkCapabilities: jest.fn(async () => ({ ok: true, capabilities: {} })),
}));

jest.mock('./video-replies', () => ({ videoReplyTarget: jest.fn(() => null) }));
const mockReplyTarget = jest.mocked(
  jest.requireMock<typeof import('./video-replies')>('./video-replies').videoReplyTarget,
);
jest.mock('./publish-reservation', () => ({
  ...jest.requireActual<typeof import('./publish-reservation')>('./publish-reservation'),
  discoverPublishServer: jest.fn(async (server: string) => ({
    server,
    capabilities: { viewLinks: true },
    singleFileMp4: false,
  })),
  inspectPublishServer: jest.fn(async (server: string) => ({
    server,
    capabilities: {},
    singleFileMp4: false,
  })),
  requestPublishReservation: jest.fn(async ({ server }: { server: string }) => ({
    server,
    artifactId: 'video-reservation',
    token: 'owner-private-credential',
  })),
}));
jest.mock('./send-files', () => ({ writeSendFiles: jest.fn(), packSendFile: jest.fn() }));
const mockPrepareFiles = jest.requireMock<typeof import('./send-files')>('./send-files')
  .writeSendFiles as jest.MockedFunction<typeof import('./send-files').writeSendFiles>;
const { requestPublishReservation: mockReserve, PUBLIC_VAULT_SERVER } =
  jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');

type TusCall = {
  server: string;
  resumeUrl?: string;
  artifactId: string;
  filename: string;
  kind: string;
  relatedTo?: string;
  checksum?: string;
  pulseFormat?: string;
  file: { uri: string };
  name?: string;
  token: string | null;
  signal: AbortSignal;
  onResourceCreated?: (url: string) => void;
  onProgress?: (p: { bytesSent: number; totalBytes: number }) => void;
};
const mockUploadViaTus = jest.fn<(opts: TusCall) => Promise<{ resourceUrl: string }>>();
const mockCancelTus = jest.fn<(url: string, token: string | null) => Promise<void>>(async () => {});
jest.mock('./tus-client', () => ({
  ...(jest.requireActual('./tus-client') as object),
  uploadViaTus: (opts: unknown) => mockUploadViaTus(opts as TusCall),
  cancelTusUpload: (url: unknown, token: unknown) =>
    mockCancelTus(url as string, token as string | null),
}));

const mockIsTokenExpired = jest.fn<(token: unknown, now: number) => boolean>(() => false);
const mockRequestViewLink = jest.fn<
  (opts: {
    server: string;
    artifactId: string;
    token: string | null;
  }) => Promise<{ url: string; expiresAt: number } | 'forbidden' | null>
>(async () => null);
// Upload lines go to the debug log in the app; keep them out of the test output.
jest.mock('./upload-log', () => ({
  ...jest.requireActual<typeof import('./upload-log')>('./upload-log'),
  uploadLog: { info: jest.fn(), warn: jest.fn() },
}));
jest.mock('./view-link', () => ({
  ...jest.requireActual<typeof import('./view-link')>('./view-link'),
  requestViewLink: (opts: unknown) =>
    mockRequestViewLink(opts as { server: string; artifactId: string; token: string | null }),
}));

jest.mock('./capability-token', () => ({
  // The tests' tokens are opaque: no known expiry.
  expiresAtMs: () => null,
  isTokenExpired: (token: unknown, now: number) => mockIsTokenExpired(token, now),
}));

// Import AFTER the mocks so the singleton binds to them.
// eslint-disable-next-line import/first
import { deleteDestination } from '@/db/destinations';
// eslint-disable-next-line import/first
import { burnUploadPairing, publishedLinkSlot, setUploadDestination } from '@/db/drafts';
// eslint-disable-next-line import/first
import { keepAlive } from './keep-alive';
// eslint-disable-next-line import/first
import { checkCapabilities } from './capabilities';
// eslint-disable-next-line import/first
import { generateCoverFile } from '@/utils/video';
// eslint-disable-next-line import/first
import { readTitleCard } from '@/db/title-card';
// eslint-disable-next-line import/first
import { TusUploadError } from './tus-client';
// eslint-disable-next-line import/first
import { uploads } from './upload-manager';

// eslint-disable-next-line import/first
import { writePublishedMp4 } from '@/features/export/published-mp4';
// eslint-disable-next-line import/first
import { getInfoAsync } from 'expo-file-system/legacy';

type Status = 'uploading' | 'uploaded' | null;
const db = (
  jest.requireMock('@/db/drafts') as {
    __state: {
      status: Map<string, Status>;
      artifact: Map<string, string>;
      slots: Map<string, string | null>;
      log: string[];
    };
  }
).__state;
const secure = (
  jest.requireMock('@/db/secure-token') as {
    __state: {
      links: Map<string, { url: string | null; expiresAt: number | null }>;
      deleted: string[];
    };
  }
).__state;
function savedReceipt(draftId: string) {
  const slot = publishedLinkSlot(draftId);
  return slot ? secure.links.get(slot) : undefined;
}
const pool = (
  jest.requireMock('@/db/destinations') as { __state: { pool: Set<string>; log: string[] } }
).__state;
const files = (
  jest.requireMock('expo-file-system') as {
    __state: { deletedFiles: string[]; deletedDirs: string[] };
  }
).__state;
const native = (
  jest.requireMock('./native-chunk-upload') as {
    __state: { log: string[]; cancelOrphans: () => Promise<number> };
  }
).__state;

const SERVER = 'https://vault.example.test/pulsevault';

const mockToast = jest.fn<(message: string) => void>();
uploads.registerToast((m) => mockToast(m));
uploads.setCopyLink((text) => mockCopy(text));

/** Claim pool destination `destId` (artifact `art-<destId>`) for `draftId`. */
function claim(draftId: string, destId = `dest-${draftId}`) {
  pool.pool.add(destId);
  return uploads.claim({
    draftId,
    destinationId: destId,
    destination: { server: SERVER, token: 'tok', artifactId: `art-${destId}` },
    segments: [],
    merged: { path: `/drafts/${draftId}/export.mp4`, durationMs: 1000 },
  });
}

/** Every upload the fake server "creates" reports `<server>/upload/<artifactId>`. */
function created(opts: TusCall): string {
  const url = `${opts.server}/upload/${opts.artifactId}`;
  opts.onResourceCreated?.(url);
  return url;
}

/** An `uploadViaTus` that creates the upload, then runs `video` for the video only. */
function tusWith(video: (opts: TusCall, url: string) => Promise<void> | void = () => {}) {
  mockUploadViaTus.mockImplementation(async (opts) => {
    const url = created(opts);
    if (opts.kind === 'video') await video(opts, url);
    return { resourceUrl: url };
  });
}

/** An `uploadViaTus` whose video waits until aborted. */
function videoHangsUntilAborted() {
  tusWith(
    (opts) =>
      new Promise<void>((_, reject) => {
        const abort = () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
        // Already aborted (cancelled before the video's turn): reject at once, as a real upload
        // does, rather than hold up the drain for the tests that follow.
        if (opts.signal.aborted) abort();
        else opts.signal.addEventListener('abort', abort);
      }),
  );
}

const videoCalls = () => mockUploadViaTus.mock.calls.filter(([o]) => o.kind === 'video');

/** Wait until `pred` holds (drain loops are async). */
async function eventually(pred: () => boolean, ms = 2000): Promise<void> {
  const deadline = Date.now() + ms;
  for (;;) {
    if (pred()) return;
    if (Date.now() > deadline) throw new Error('condition not reached');
    await new Promise((r) => setTimeout(r, 5));
  }
}

beforeEach(() => {
  db.status.clear();
  db.artifact.clear();
  db.slots.clear();
  db.log.length = 0;
  pool.pool.clear();
  pool.log.length = 0;
  files.deletedFiles.length = 0;
  files.deletedDirs.length = 0;
  native.log.length = 0;
  mockToast.mockClear();
  mockNotifyFailed.mockClear();
  mockNotifyPaused.mockClear();
  mockNotifyComplete.mockClear();
  mockCopy.mockReset();
  mockCopy.mockImplementation(async () => true);
  mockUploadViaTus.mockReset();
  mockCancelTus.mockReset();
  mockCancelTus.mockImplementation(async () => {});
  mockIsTokenExpired.mockReset();
  mockIsTokenExpired.mockReturnValue(false);
  mockRequestViewLink.mockReset();
  mockRequestViewLink.mockResolvedValue(null);
  secure.links.clear();
  secure.deleted.length = 0;
});

// First: `prepareLaunch` runs once per manager, like once per app launch.
describe('launch check', () => {
  it('cancels orphaned transfers and clears temp files before anything uploads, then fails what a kill left uploading', async () => {
    // A draft a killed app left `uploading`, and one uploading live in this process.
    db.status.set('killed', 'uploading');
    // Uploaded earlier: a view link that still works, one that has expired, and a plain link
    // from a server without tokens, which never expires.
    db.status.set('shared', 'uploaded');
    secure.links.set('shared', { url: 'https://v/shared', expiresAt: Date.now() + 60_000 });
    db.status.set('stale', 'uploaded');
    secure.links.set('stale', { url: 'https://v/stale', expiresAt: Date.now() - 1 });
    db.status.set('plain', 'uploaded');
    secure.links.set('plain', { url: 'https://v/plain', expiresAt: null });
    let releaseOrphans: () => void = () => {};
    native.cancelOrphans = () =>
      new Promise<number>((resolve) => {
        releaseOrphans = () => resolve(1);
      });
    tusWith();

    const launch = uploads.prepareLaunch();
    // A claim during the launch check waits for it: nothing is written or uploaded yet.
    const claimed = claim('live');
    await new Promise((r) => setTimeout(r, 20));
    expect(db.log).toEqual([]);
    expect(mockUploadViaTus).not.toHaveBeenCalled();

    releaseOrphans();
    await launch;
    await claimed;
    await eventually(() => db.status.get('live') === 'uploaded');

    expect(native.log).toEqual(['cancel-orphans', 'cleanup-chunks']);
    expect(files.deletedDirs).toContain('uploads');
    // The killed upload failed cleanly and the user was told; the live one was never touched.
    expect(db.status.get('killed')).toBeNull();
    expect(db.log.indexOf('burn:killed')).toBeLessThan(db.log.indexOf('pair:live'));
    expect(db.log).not.toContain('burn:live');
    expect(mockToast).toHaveBeenCalledWith(
      'An upload didn’t finish — open a new link to try again.',
    );
    // And a notification, for a launch in the background (a no-op in the foreground).
    expect(mockNotifyFailed).toHaveBeenCalled();
    // What the killed run created is left to server retention (its URLs died with it).
    expect(mockCancelTus).not.toHaveBeenCalled();
    // Saved links come back after a restart until they expire; expired ones are forgotten.
    await eventually(() => uploads.getPlaybackLink('shared') !== null);
    expect(uploads.getPlaybackLink('shared')).toMatchObject({
      url: 'https://v/shared',
      shareable: true,
    });
    expect(uploads.getPlaybackLink('plain')).toEqual({
      url: 'https://v/plain',
      expiresAt: null,
      shareable: true,
    });
    expect(uploads.getPlaybackLink('stale')).toBeNull();
    expect(secure.links.has('stale')).toBe(false);
    // Idempotent: a second call is the same launch.
    expect(uploads.prepareLaunch()).toBe(launch);
  });
});

describe('upload', () => {
  /** A one-clip draft whose clip has its small drafts-list thumbnail on disk. */
  function claimWithListThumbnail(draftId: string) {
    const destId = `dest-${draftId}`;
    pool.pool.add(destId);
    const clip = {
      id: `${draftId}-clip`,
      originalFilename: `drafts/${draftId}/clip.mp4`,
      durationMs: 1000,
      editState: null,
      editedFilename: null,
      editedDurationMs: null,
      thumbnail: `drafts/${draftId}/clip.jpg`,
    } as unknown as Segment;
    return uploads.claim({
      draftId,
      destinationId: destId,
      destination: { server: SERVER, token: 'tok', artifactId: `art-${destId}` },
      segments: [clip],
      merged: { path: `/drafts/${draftId}/export.mp4`, durationMs: 1000 },
    });
  }
  const uploadedCover = () =>
    (
      mockUploadViaTus.mock.calls.map(([o]) => o).find((o) => o.kind === 'thumbnail') as
        (TusCall & { file?: { uri: string } }) | undefined
    )?.file?.uri;

  it("uploads the video's first frame, full size, over the clip's list thumbnail", async () => {
    tusWith();
    await claimWithListThumbnail('c1');
    await eventually(() => db.status.get('c1') === 'uploaded');
    // Made from the uploaded (merged) video itself, so it's that video's first frame and shape.
    expect(jest.mocked(generateCoverFile)).toHaveBeenCalledWith(
      expect.stringContaining('/drafts/c1/export.mp4'),
      expect.any(String),
    );
    const [, coverPath] = jest.mocked(generateCoverFile).mock.calls.at(-1)!;
    expect(uploadedCover()).toBe(coverPath);
    expect(uploadedCover()).not.toBe('/abs/drafts/c1/clip.jpg');
  });

  it("keeps the clip's list thumbnail private if the finished frame can't be made", async () => {
    jest.mocked(generateCoverFile).mockResolvedValueOnce(false);
    tusWith();
    await claimWithListThumbnail('c2');
    await eventually(() => db.status.get('c2') === 'uploaded');
    expect(uploadedCover()).toBeUndefined();
  });

  it('goes without a cover when none can be made and the draft has no list thumbnail', async () => {
    jest.mocked(generateCoverFile).mockResolvedValueOnce(false);
    tusWith();
    await claim('c3');
    await eventually(() => db.status.get('c3') === 'uploaded');
    expect(mockUploadViaTus.mock.calls.map(([o]) => o.kind)).toEqual([
      'captions',
      'project',
      'video',
    ]);
  });

  it('claims (draft first, then the pool row), uploads the related files then the video, and settles uploaded', async () => {
    tusWith();
    await claim('d1');
    await eventually(() => db.status.get('d1') === 'uploaded');

    // The draft is paired `uploading` before the link is spent.
    const [paired] = jest.mocked(setUploadDestination).mock.invocationCallOrder.slice(-1);
    const [spent] = jest.mocked(deleteDestination).mock.invocationCallOrder.slice(-1);
    expect(paired).toBeLessThan(spent);
    expect(pool.log).toEqual(['pool-delete:dest-d1']);
    // Spent only while the row still holds the link this upload read.
    expect(deleteDestination).toHaveBeenLastCalledWith('dest-d1', {
      server: SERVER,
      token: 'tok',
      artifactId: 'art-dest-d1',
    });
    expect(pool.pool.has('dest-d1')).toBe(false);
    // Captions, manifest, thumbnail — each a fresh artifactId related to the video — then the video.
    const calls = mockUploadViaTus.mock.calls.map(([o]) => o);
    expect(calls.map((o) => o.kind)).toEqual(['captions', 'project', 'thumbnail', 'video']);
    for (const o of calls.slice(0, 3)) {
      expect(o.artifactId).toMatch(/^related-/);
      expect(o.relatedTo).toBe('art-dest-d1');
    }
    expect(new Set(calls.slice(0, 3).map((o) => o.artifactId)).size).toBe(3);
    expect(calls[3]).toMatchObject({
      artifactId: 'art-dest-d1',
      checksum: 'md5:deadbeef',
      name: 'My Draft',
    });

    expect(db.status.get('d1')).toBe('uploaded');
    // Finishing makes the draft idle again and tells the user the upload arrived.
    expect(uploads.getDraftState('d1').status).toBe('idle');
    expect(mockToast).toHaveBeenCalledWith('Uploaded');
    // This private delivery has no playback URL to save or share.
    expect(uploads.getPlaybackLink('d1')).toBeNull();
    expect(savedReceipt('d1')?.url ?? null).toBeNull();
    expect(mockCopy).not.toHaveBeenCalled();
    expect(mockNotifyComplete).toHaveBeenCalledWith(false);
    expect(uploads.getAnnouncement('d1')).toMatchObject({ copied: false });
    expect(mockRequestViewLink).not.toHaveBeenCalled();
    // A finished upload keeps everything it created; its temp files are gone.
    expect(mockCancelTus).not.toHaveBeenCalled();
    expect(files.deletedFiles).toEqual(
      expect.arrayContaining(['d1.vtt', 'd1-beats.pulse', 'd1.jpg']),
    );
  });

  function advertiseSingleFile() {
    jest.mocked(checkCapabilities).mockResolvedValueOnce({
      ok: true,
      protocol: 2,
      capabilities: {
        protocolVersion: 2,
        minSupportedVersion: 1,
        maxSupportedVersion: 2,
        singleFileMp4: true,
      },
    });
  }

  it('uploads the chosen image on a legacy server without decoding an unrelated frame', async () => {
    jest
      .mocked(readTitleCard)
      .mockResolvedValueOnce({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
    jest.mocked(generateCoverFile).mockClear();
    tusWith();
    await claim('artwork');
    await eventually(() => db.status.get('artwork') === 'uploaded');
    expect(uploadedCover()).toBe('artwork.jpg');
    expect(generateCoverFile).not.toHaveBeenCalled();
    const [video] = mockUploadViaTus.mock.calls.at(-1)!;
    expect(video.file.uri).toMatch(/^cover-.+\.mp4$/);
    expect(video.pulseFormat).toBeUndefined();
    expect(writePublishedMp4).toHaveBeenLastCalledWith({
      source: expect.objectContaining({ uri: 'file:///drafts/artwork/export.mp4' }),
      destination: video.file,
      titleCard: sampleCard,
      signal: video.signal,
    });
    expect(getInfoAsync).toHaveBeenLastCalledWith(video.file.uri, { md5: true });
  });

  it('uploads only the packaged MP4 and computes its checksum from those bytes', async () => {
    jest
      .mocked(readTitleCard)
      .mockResolvedValueOnce({ kind: 'image', jpegBase64: sampleCard.toString('base64') });
    advertiseSingleFile();
    tusWith();
    await claim('single');
    await eventually(() => db.status.get('single') === 'uploaded');

    const [[video]] = mockUploadViaTus.mock.calls;
    expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
    expect(video).toMatchObject({
      artifactId: 'art-dest-single',
      kind: 'video',
      filename: 'single.mp4',
      pulseFormat: 'mp4-v1',
      name: 'Published title',
      checksum: 'md5:deadbeef',
    });
    expect(video.relatedTo).toBeUndefined();
    expect(video.file.uri).toMatch(/^published-.+\.mp4$/);
    expect(writePublishedMp4).toHaveBeenLastCalledWith(
      expect.objectContaining({
        source: expect.objectContaining({ uri: 'file:///drafts/single/export.mp4' }),
        destination: video.file,
        titleCard: sampleCard,
        captions: { lines: [{ text: 'hi', t0: 0, t1: 100 }], y: null },
        signal: video.signal,
      }),
    );
    expect(getInfoAsync).toHaveBeenLastCalledWith(video.file.uri, { md5: true });
    expect(files.deletedFiles).toEqual([video.file.uri]);
  });

  it('fails before creating anything when packaging fails and preserves the original export', async () => {
    advertiseSingleFile();
    jest.mocked(writePublishedMp4).mockImplementationOnce(async ({ destination }) => {
      destination.write('incomplete');
      throw new Error('Unable to package captions');
    });
    tusWith();
    await claim('bad-package');
    await eventually(() => db.log.includes('burn:bad-package'));

    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(files.deletedFiles).toEqual([expect.stringMatching(/^published-.+\.mp4$/)]);
    expect(mockCancelTus).not.toHaveBeenCalled();
  });

  it('discards only the single video after a transfer failure and never switches upload formats', async () => {
    advertiseSingleFile();
    tusWith(() => {
      throw new TusUploadError('Transfer rejected', { retryable: false });
    });
    await claim('bad-single');
    await eventually(() => db.log.includes('burn:bad-single'));
    await eventually(() => mockCancelTus.mock.calls.length === 1);
    expect(mockUploadViaTus.mock.calls.map(([o]) => o.kind)).toEqual(['video']);
    expect(mockCancelTus).toHaveBeenCalledWith(`${SERVER}/upload/art-dest-bad-single`, 'tok');
  });

  it('uses the original upload when capability discovery fails', async () => {
    jest.mocked(checkCapabilities).mockResolvedValueOnce({ ok: false, reason: 'unreachable' });
    tusWith();
    await claim('unreachable-capabilities');
    await eventually(() => db.status.get('unreachable-capabilities') === 'uploaded');
    const transfers = mockUploadViaTus.mock.calls.map(([o]) => o);
    expect(transfers.map((o) => o.kind)).toEqual(['captions', 'project', 'thumbnail', 'video']);
    expect(transfers.some((o) => o.pulseFormat)).toBe(false);
  });

  it('a terminal failure unpairs the draft, DELETEs what the run created, and says why', async () => {
    tusWith(() => {
      throw Object.assign(new Error('Rejected'), { retryable: false });
    });
    await claim('d2');
    await eventually(() => db.log.includes('burn:d2'));
    await eventually(() => mockCancelTus.mock.calls.length === 4);

    expect(db.status.get('d2')).toBeNull();
    expect(uploads.getDraftState('d2').status).toBe('idle');
    expect(uploads.getPlaybackLink('d2')).toBeNull();
    // The instruction first (the toast shows two lines), then the reason and the step.
    expect(mockToast).toHaveBeenCalledWith(
      'Upload failed — open a new link to try again. (Video: Rejected)',
    );
    // Scoped to its own link, so it can never unpair a newer claim.
    expect(jest.mocked(burnUploadPairing)).toHaveBeenCalledWith('d2', 'art-dest-d2');
    expect(mockNotifyFailed).toHaveBeenCalled();
    // The related files that landed AND the video's own upload.
    expect(mockCancelTus.mock.calls.map(([url]) => url)).toEqual(
      expect.arrayContaining([`${SERVER}/upload/art-dest-d2`]),
    );
    expect(mockCancelTus.mock.calls.every(([, token]) => token === 'tok')).toBe(true);
    expect(files.deletedFiles).toEqual(expect.arrayContaining(['d2.vtt', 'd2-beats.pulse']));
    // The spent link is gone from the pool whatever happened.
    expect(pool.pool.has('dest-d2')).toBe(false);
  });

  it('fails an expired link at claim, without uploading', async () => {
    mockIsTokenExpired.mockReturnValue(true);
    await claim('d3');
    await eventually(() => mockToast.mock.calls.length > 0);

    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(db.status.get('d3')).toBeNull();
    expect(mockToast).toHaveBeenCalledWith('Upload link expired — open a new link to try again.');
    expect(uploads.getDraftState('d3').status).toBe('idle');
  });

  it('fails when the server no longer speaks a common protocol, before sending anything', async () => {
    jest
      .mocked(checkCapabilities)
      .mockResolvedValueOnce({ ok: false, reason: 'version-too-old' } as never);
    tusWith();
    await claim('d4');
    await eventually(() => db.log.includes('burn:d4'));

    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith(
      'This server needs a newer version of Pulse — update the app, then open a new link.',
    );
  });

  it('says to update the app when the server answers 426 mid-upload', async () => {
    tusWith(() => {
      throw new TusUploadError('This server needs a newer version of Pulse.', {
        retryable: false,
        statusCode: 426,
      });
    });
    await claim('d5');
    await eventually(() => db.log.includes('burn:d5'));

    expect(mockToast).toHaveBeenCalledWith(
      'This server needs a newer version of Pulse — update the app, then open a new link.',
    );
  });

  it('doesn’t wait on a failed upload’s DELETEs: the draft can be claimed again, and the next draft runs', async () => {
    // A server that stopped answering: the DELETEs hang (RN fetch has no timeout).
    mockCancelTus.mockImplementation(() => new Promise<void>(() => {}));
    tusWith(() => {
      throw Object.assign(new Error('Rejected'), { retryable: false });
    });
    await claim('h1');
    await eventually(
      () => uploads.getDraftState('h1').status === 'idle' && db.log.includes('burn:h1'),
    );

    tusWith();
    await claim('h2');
    await claim('h1', 'h1-second-link');
    await eventually(
      () => db.status.get('h2') === 'uploaded' && db.status.get('h1') === 'uploaded',
    );
    expect(db.status.get('h1')).toBe('uploaded');
    expect(db.artifact.get('h1')).toBe('art-h1-second-link');
    expect(uploads.getPlaybackLink('h1')).toBeNull();
  });
});

describe('cancel', () => {
  it('aborts the run, unpairs the draft and DELETEs everything it created — no failure message', async () => {
    videoHangsUntilAborted();
    await claim('c1');
    await eventually(() => videoCalls().length > 0);

    await uploads.cancel('c1');
    expect(db.status.get('c1')).toBeNull();
    expect(uploads.getDraftState('c1').status).toBe('idle');
    expect(uploads.getPlaybackLink('c1')).toBeNull();
    // The three related files and the in-flight video.
    expect(mockCancelTus).toHaveBeenCalledTimes(4);
    expect(mockCancelTus).toHaveBeenCalledWith(`${SERVER}/upload/art-dest-c1`, 'tok');
    await new Promise((r) => setTimeout(r, 20));
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockNotifyFailed).not.toHaveBeenCalled();
    expect(db.log).not.toContain('uploaded:c1');
  });

  it('stops an upload cancelled while the Android foreground service is starting', async () => {
    let started: () => void = () => {};
    jest.mocked(keepAlive.begin).mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          started = resolve;
        }),
    );
    tusWith();
    await claim('c0');
    await eventually(() => jest.mocked(keepAlive.begin).mock.calls.length > 0);

    await uploads.cancel('c0');
    started();
    await new Promise((r) => setTimeout(r, 20));

    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(uploads.getDraftState('c0').status).toBe('idle');
    expect(db.status.get('c0')).toBeNull();
  });

  it('never clears an upload that finished first', async () => {
    tusWith();
    await claim('c2');
    await eventually(() => db.status.get('c2') === 'uploaded');

    await uploads.cancel('c2');
    expect(db.status.get('c2')).toBe('uploaded');
    expect(uploads.getPlaybackLink('c2')).toBeNull();
    expect(mockCancelTus).not.toHaveBeenCalled();
  });

  it('wins over a finish that lands after it: the run resets and DELETEs what it created', async () => {
    // The cancel's unpairing lands while the video's last bytes do, and the transfer then ticks
    // 100% after the cancel's reset.
    tusWith((opts) => {
      db.status.set('c3', null);
      opts.onProgress?.({ bytesSent: 1024, totalBytes: 1024 });
    });
    await claim('c3');
    await eventually(() => mockCancelTus.mock.calls.length === 4);

    expect(db.log).not.toContain('uploaded:c3');
    expect(uploads.getDraftState('c3').status).toBe('idle');
    expect(uploads.getPlaybackLink('c3')).toBeNull();
    expect(mockToast).not.toHaveBeenCalled();
  });

  it('DELETEs an upload created after the cancel', async () => {
    let createLate: () => void = () => {};
    mockUploadViaTus.mockImplementation(async (opts) => {
      if (opts.kind !== 'video') return { resourceUrl: created(opts) };
      // The create's response arrives after the cancel.
      await new Promise<void>((resolve) => {
        createLate = resolve;
      });
      created(opts);
      throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    });
    await claim('c4');
    await eventually(() => videoCalls().length > 0);

    await uploads.cancel('c4');
    createLate();
    await eventually(() =>
      mockCancelTus.mock.calls.some(([url]) => url === `${SERVER}/upload/art-dest-c4`),
    );
  });
});

describe('claim', () => {
  it('uploads a link once when two drafts claim it; the other is unpaired', async () => {
    tusWith();
    await Promise.all([claim('r1', 'shared'), claim('r2', 'shared')]);
    await eventually(() => db.status.get('r1') === 'uploaded');

    expect(videoCalls()).toHaveLength(1);
    expect(db.status.get('r1')).toBe('uploaded');
    expect(db.status.get('r2')).toBeNull();
    // Not reachable from the UI (one export screen at a time), so the loser tells the user
    // nothing; the only toast is the winner's.
    expect(mockToast.mock.calls).toEqual([['Uploaded']]);
  });

  it('a cancel that lands mid-claim stops the upload before it starts', async () => {
    jest.mocked(deleteDestination).mockImplementationOnce(async (id: string) => {
      // The draft is `uploading` now, so Home's ⋯ menu offers Cancel.
      await uploads.cancel('m1');
      return pool.pool.delete(id);
    });
    tusWith();
    await claim('m1');
    await new Promise((r) => setTimeout(r, 20));

    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(db.status.get('m1')).toBeNull();
    expect(uploads.getDraftState('m1').status).toBe('idle');
  });

  it('unpairs the draft and says so when the claim can’t be written', async () => {
    jest.mocked(deleteDestination).mockRejectedValueOnce(new Error('disk full'));
    tusWith();
    await claim('e1');

    expect(db.status.get('e1')).toBeNull();
    expect(mockToast).toHaveBeenCalledWith('Couldn’t start the upload — try again.');
    expect(mockUploadViaTus).not.toHaveBeenCalled();
  });

  it('ignores a double tap on the same draft', async () => {
    videoHangsUntilAborted();
    await Promise.all([claim('t1'), claim('t1', 'dest-t1-again')]);
    await eventually(() => videoCalls().length > 0);
    await new Promise((r) => setTimeout(r, 20));

    expect(db.log.filter((e) => e === 'pair:t1')).toHaveLength(1);
    expect(videoCalls()).toHaveLength(1);
    // The second link wasn't spent.
    expect(pool.pool.has('dest-t1-again')).toBe(true);
    await uploads.cancel('t1');
  });
});

describe('drain', () => {
  it('runs an upload claimed while the drain is shutting down the foreground service', async () => {
    tusWith();
    jest.mocked(keepAlive.end).mockImplementationOnce(async () => {
      await claim('late');
    });
    await claim('first');
    await eventually(() => db.status.get('first') === 'uploaded');
    await eventually(() => db.status.get('late') === 'uploaded');

    expect(db.status.get('late')).toBe('uploaded');
  });
});

describe('view links', () => {
  const withViewLinks = () =>
    jest
      .mocked(checkCapabilities)
      .mockResolvedValueOnce({ ok: true, capabilities: { viewLinks: true } } as never);

  it('asks a server with view links for one, and keeps it as the shareable link', async () => {
    withViewLinks();
    const link = { url: 'https://v/view?token=read-only', expiresAt: Date.now() + 86_400_000 };
    mockRequestViewLink.mockResolvedValueOnce(link);
    tusWith();
    await claim('v1');
    await eventually(() => db.status.get('v1') === 'uploaded');

    expect(mockRequestViewLink).toHaveBeenCalledWith(
      expect.objectContaining({ server: SERVER, artifactId: 'art-dest-v1', token: 'tok' }),
    );
    await eventually(() => uploads.getPlaybackLink('v1')?.shareable === true);
    expect(uploads.getPlaybackLink('v1')).toEqual({ ...link, shareable: true });
    await eventually(() => !!savedReceipt('v1')?.url);
    expect(savedReceipt('v1')).toEqual(link);
    // The view link is what's copied, and the one announcement says so.
    await eventually(() => mockToast.mock.calls.length > 0);
    expect(mockCopy.mock.calls).toEqual([[link.url]]);
    expect(mockToast.mock.calls).toEqual([['Share link copied to clipboard']]);
    expect(mockNotifyComplete).toHaveBeenCalledWith(true);
  });

  it('records the upload before asking for a link, and a server that never answers holds up nothing', async () => {
    withViewLinks();
    mockRequestViewLink.mockImplementationOnce(() => new Promise(() => {}));
    tusWith();
    await claim('v0');
    await eventually(() => mockRequestViewLink.mock.calls.length > 0);

    // Already uploaded, with the direct link for the user's own browser. The announcement waits
    // for the link to copy (up to its timeout), so nothing is announced yet.
    expect(db.status.get('v0')).toBe('uploaded');
    expect(uploads.getPlaybackLink('v0')).toBeNull();
    expect(mockToast).not.toHaveBeenCalled();
    // The next upload isn't queued behind the unanswered request.
    await claim('v0b');
    await eventually(() => db.status.get('v0b') === 'uploaded');
    expect(mockToast.mock.calls).toEqual([['Uploaded']]);
  });

  it('withholds the owner credential when the server can’t mint a playback link', async () => {
    withViewLinks();
    tusWith();
    await claim('v2');
    await eventually(() => db.status.get('v2') === 'uploaded');

    expect(mockRequestViewLink).toHaveBeenCalled();
    expect(uploads.getPlaybackLink('v2')).toBeNull();
    expect(savedReceipt('v2')?.url ?? null).toBeNull();
  });

  it('shares a tokenless link, which carries no secret, and keeps it across restarts', async () => {
    tusWith();
    pool.pool.add('open-link');
    await uploads.claim({
      draftId: 'v3',
      destinationId: 'open-link',
      destination: { server: SERVER, token: null, artifactId: 'art-open' },
      segments: [],
      merged: { path: '/drafts/v3/export.mp4', durationMs: 1000 },
    });
    await eventually(() => db.status.get('v3') === 'uploaded');

    expect(uploads.getPlaybackLink('v3')).toEqual({
      url: `${SERVER}/artifacts/art-open`,
      expiresAt: null,
      shareable: true,
    });
    await eventually(() => !!savedReceipt('v3')?.url);
    expect(savedReceipt('v3')).toEqual({
      url: `${SERVER}/artifacts/art-open`,
      expiresAt: null,
    });
    // Loom-style: it goes straight to the clipboard, and the toast says so.
    await eventually(() => mockToast.mock.calls.length > 0);
    expect(mockCopy.mock.calls).toEqual([[`${SERVER}/artifacts/art-open`]]);
    expect(mockToast.mock.calls).toEqual([['Share link copied to clipboard']]);
    expect(mockNotifyComplete).toHaveBeenCalledWith(true);
    expect(uploads.getAnnouncement('v3')).toMatchObject({ copied: true });
  });

  it('says the upload landed but doesn’t claim a copy when the clipboard refuses', async () => {
    mockCopy.mockImplementation(async () => false);
    tusWith();
    pool.pool.add('open-7');
    await uploads.claim({
      draftId: 'v7',
      destinationId: 'open-7',
      destination: { server: SERVER, token: null, artifactId: 'art-7' },
      segments: [],
      merged: { path: '/drafts/v7/export.mp4', durationMs: 1000 },
    });
    await eventually(() => mockToast.mock.calls.length > 0);

    expect(mockToast.mock.calls).toEqual([['Uploaded']]);
    expect(uploads.getAnnouncement('v7')).toMatchObject({ copied: false });
  });

  it('copies nothing without a copy function (the embed), and says only that it landed', async () => {
    uploads.setCopyLink(null);
    try {
      tusWith();
      pool.pool.add('open-8');
      await uploads.claim({
        draftId: 'v8',
        destinationId: 'open-8',
        destination: { server: SERVER, token: null, artifactId: 'art-8' },
        segments: [],
        merged: { path: '/drafts/v8/export.mp4', durationMs: 1000 },
      });
      await eventually(() => mockToast.mock.calls.length > 0);

      expect(mockCopy).not.toHaveBeenCalled();
      expect(mockToast.mock.calls).toEqual([['Uploaded']]);
      expect(mockNotifyComplete).toHaveBeenCalledWith(false);
      expect(uploads.getAnnouncement('v8')).toMatchObject({ copied: false });
    } finally {
      uploads.setCopyLink((text) => mockCopy(text));
    }
  });

  it('an unfinished new upload keeps the last shareable link', async () => {
    withViewLinks();
    mockRequestViewLink.mockResolvedValueOnce({
      url: 'https://v/old',
      expiresAt: Date.now() + 60_000,
    });
    tusWith();
    await claim('v4');
    await eventually(() => !!savedReceipt('v4')?.url);

    videoHangsUntilAborted();
    await claim('v4', 'v4-second-link');
    await eventually(() => videoCalls().length > 0);

    expect(uploads.getPlaybackLink('v4')?.url).toBe('https://v/old');
    expect(savedReceipt('v4')?.url).toBe('https://v/old');
    await uploads.cancel('v4');
  });
});

describe('a cancel around the claim', () => {
  it('that lands before the pairing is written still leaves the draft unpaired', async () => {
    // The cancel runs while the pairing is being written: it finds nothing to unpair yet.
    const pair = jest.mocked(setUploadDestination).getMockImplementation()!;
    jest.mocked(setUploadDestination).mockImplementationOnce(async (draftId, destination) => {
      await uploads.cancel(draftId);
      await pair(draftId, destination);
    });
    tusWith();

    await claim('x1');

    expect(db.log).toEqual(['pair:x1', 'burn:x1']);
    expect(db.status.get('x1')).toBeNull();
    expect(uploads.getDraftState('x1')).toEqual({ status: 'idle' });
    expect(mockUploadViaTus).not.toHaveBeenCalled();
  });
});

describe('the way back to the host', () => {
  const RETURN = { url: 'https://timehuddle.example.org/app/huddle?team=t1', app: 'TimeHuddle' };
  const claimFrom = (draftId: string, returnTo?: typeof RETURN | null) => {
    pool.pool.add(`dest-${draftId}`);
    return uploads.claim({
      draftId,
      destinationId: `dest-${draftId}`,
      destination: { server: SERVER, token: 'tok', artifactId: `art-${draftId}` },
      segments: [],
      merged: { path: `/drafts/${draftId}/export.mp4`, durationMs: 1000 },
      ...(returnTo === undefined ? {} : { returnTo }),
    });
  };

  it('keeps the scoped host return when an upgraded Vault provides a playback link', async () => {
    const view = { url: SERVER + '/read/back1', expiresAt: Date.now() + 60_000 };
    jest.mocked(checkCapabilities).mockResolvedValueOnce({
      ok: true,
      capabilities: { viewLinks: true },
    } as never);
    mockRequestViewLink.mockResolvedValueOnce(view);
    tusWith();
    const before = Date.now();
    await claimFrom('back1', RETURN);
    // A place's link is used up when its upload starts, like any other.
    expect(pool.pool.has('dest-back1')).toBe(false);
    await eventually(() => uploads.getAnnouncement('back1') !== null);

    const announcement = uploads.getAnnouncement('back1')!;
    expect(announcement.returnTo).toEqual(RETURN);
    expect(announcement.at).toBeGreaterThanOrEqual(before);
    expect(savedReceipt('back1')).toEqual({
      ...view,
      hostReturn: { ...RETURN, at: announcement.at, server: SERVER, artifactId: 'art-back1' },
    });
  });

  it('is none for an upload whose link carried none', async () => {
    tusWith();
    await claimFrom('back2');
    await eventually(() => uploads.getAnnouncement('back2') !== null);
    expect(uploads.getAnnouncement('back2')!.returnTo).toBeNull();
  });

  it('is the newest upload’s: a second upload without one clears the first’s', async () => {
    tusWith();
    await claimFrom('back3', RETURN);
    await eventually(() => uploads.getAnnouncement('back3') !== null);
    const first = uploads.getAnnouncement('back3')!.seq;

    tusWith();
    await claimFrom('back3', null);
    await eventually(() => (uploads.getAnnouncement('back3')?.seq ?? 0) > first);
    expect(uploads.getAnnouncement('back3')!.returnTo).toBeNull();
  });

  it('goes when the draft is uploaded again, whatever comes of that upload', async () => {
    tusWith();
    await claimFrom('back5', RETURN);
    await eventually(() => uploads.getAnnouncement('back5') !== null);
    expect(uploads.getAnnouncement('back5')!.returnTo).toEqual(RETURN);

    tusWith(() => {
      throw new TusUploadError('Rejected', { retryable: false, statusCode: 400 });
    });
    await claimFrom('back5', RETURN);
    await eventually(() => db.log.filter((entry) => entry === 'burn:back5').length > 0);
    // The earlier upload still stands, but its way back isn't offered for this one.
    expect(uploads.getAnnouncement('back5')!.returnTo).toBeNull();
  });

  it('isn’t brought back by an earlier upload still waiting for its view link', async () => {
    jest
      .mocked(checkCapabilities)
      .mockResolvedValueOnce({ ok: true, capabilities: { viewLinks: true } } as never);
    let answerViewLink: (link: { url: string; expiresAt: number }) => void = () => {};
    mockRequestViewLink.mockImplementationOnce(
      () => new Promise((resolve) => (answerViewLink = resolve)),
    );
    tusWith();
    await claimFrom('back6', RETURN);
    await eventually(() => mockRequestViewLink.mock.calls.length > 0);

    // The draft is uploaded again before the first upload's view link comes, and that one fails.
    tusWith(() => {
      throw new TusUploadError('Rejected', { retryable: false, statusCode: 400 });
    });
    await claimFrom('back6', null);
    await eventually(() => db.log.includes('burn:back6'));

    answerViewLink({ url: 'https://v/late', expiresAt: Date.now() + 60_000 });
    await eventually(() => mockNotifyComplete.mock.calls.length > 0);
    // The first upload still says it landed, but offers nothing for the draft as it is now.
    expect(mockToast).toHaveBeenCalledWith('Uploaded');
    expect(uploads.getAnnouncement('back6')).toBeNull();
  });

  it('is not offered after a failed upload', async () => {
    tusWith(() => {
      throw new TusUploadError('Rejected', { retryable: false, statusCode: 400 });
    });
    await claimFrom('back4', RETURN);
    await eventually(() => db.log.includes('burn:back4'));
    expect(uploads.getAnnouncement('back4')).toBeNull();
    expect(db.status.get('back4')).toBeNull();
  });
});

// The embed's outbox jobs on the real library (AD33): the Pulse app's launch check fails only its
// own interrupted uploads, and the lock reads both upload states.
describe('outbox jobs', () => {
  type Drafts = typeof import('@/db/drafts');
  type Library = {
    run: (sql: string, ...params: unknown[]) => void;
    get: (sql: string, ...params: unknown[]) => Record<string, unknown> | null;
  };

  // The stand-in drafts module is shared with the cases above: its launch queries are swapped for
  // the real ones here and put back after each case.
  const stand = jest.requireMock<Record<string, unknown>>('@/db/drafts');
  const LAUNCH_QUERIES = [
    'getUploadingDraftIds',
    'burnUploadPairing',
    'publishedLinkCandidates',
    'publishedLinkSlot',
    'nextPublishedLinkSlot',
    'markUploaded',
    'setUploadDestination',
  ];
  const standIns = Object.fromEntries(LAUNCH_QUERIES.map((name) => [name, stand[name]]));
  afterEach(() => {
    Object.assign(stand, standIns);
  });

  /**
   * A fresh manager (a new launch) on a fresh library, with the real drafts queries the launch
   * check and the lock run.
   */
  function launchWithLibrary(fresh = true) {
    let manager!: typeof uploads;
    let drafts!: Drafts;
    let library!: Library;
    native.cancelOrphans = async () => 0;
    jest.isolateModules(() => {
      const real = jest.requireActual<Drafts>('@/db/drafts');
      for (const name of LAUNCH_QUERIES) stand[name] = real[name as keyof Drafts];
      const { expoDb } = jest.requireMock<{
        expoDb: { runSync: Library['run']; getFirstSync: Library['get'] };
      }>('@/db/client');
      library = {
        run: (sql, ...params) => expoDb.runSync(sql, ...params),
        get: (sql, ...params) => expoDb.getFirstSync(sql, ...params),
      };
      if (fresh) {
        library.run('DELETE FROM drafts');
        library.run('DELETE FROM local_settings');
        library.run('DELETE FROM upload_destinations');
      }
      drafts = real;
      manager = jest.requireActual<{ uploads: typeof uploads }>('./upload-manager').uploads;
    });
    return { manager, drafts, library };
  }

  function addDraft(library: Library, id: string, uploadStatus: string | null) {
    library.run('INSERT INTO drafts (id, upload_status) VALUES (?, ?)', id, uploadStatus);
  }
  function addJob(library: Library, draftId: string, state: string) {
    library.run(
      `INSERT INTO upload_jobs (draft_id, state, client_key, draft_key, merged_signature, sent_at)
       VALUES (?, ?, ?, ?, 'sig', 1)`,
      draftId,
      state,
      `i:${draftId}:k`,
      `i:${draftId}`,
    );
  }

  function sendFiles(draftId: string, videoBytes = 1024): SendFiles {
    return {
      bytesTotal: videoBytes,
      parts: (['captions', 'manifest', 'thumbnail', 'video'] as const).map((role) => ({
        role,
        file: `drafts/${draftId}/${role}`,
        artifactId: role === 'video' ? null : `id-${role}`,
        bytes: role === 'video' ? videoBytes : 1024,
        tusUrl: null,
        done: false,
      })),
    };
  }

  function publish(manager: typeof uploads, draftId: string, server = PUBLIC_VAULT_SERVER) {
    return manager.claim({
      draftId,
      destinationId: null,
      destination: { server, artifactId: '', token: null },
      segments: [],
      merged: { path: `/drafts/${draftId}/export.mp4`, durationMs: 1000 },
    });
  }

  it('copies the preview link and restores its separate playback URL after relaunch', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'card';
    const artifactId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
    const previewId = 'preview-only_123456';
    const url = `${PUBLIC_VAULT_SERVER}/artifacts/${artifactId}?token=read-only`;
    const view = { url, previewId, expiresAt: Date.now() + 60000 };
    addDraft(library, draftId, null);
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(draftId));
    jest.mocked(mockReserve).mockResolvedValueOnce({
      server: PUBLIC_VAULT_SERVER,
      artifactId,
      token: 'owner',
      ref: null,
    });
    mockRequestViewLink.mockResolvedValueOnce(view);
    manager.setCopyLink(mockCopy);
    tusWith();
    await publish(manager, draftId);
    await eventually(() => mockCopy.mock.calls.length > 0);
    expect(mockCopy.mock.calls[0][0]).toBe(
      `${PUBLIC_VAULT_SERVER}/previews/${previewId}#id=${artifactId}&token=read-only`,
    );
    expect(manager.getPlaybackLink(draftId)).toEqual({ ...view, shareable: true });
    const reopened = launchWithLibrary(false).manager;
    await reopened.prepareLaunch();
    expect(reopened.getPlaybackLink(draftId)).toEqual({ ...view, shareable: true });
  });

  it('posts only with the selected original open, then resumes with just the child credential', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'reply-resume';
    addDraft(library, draftId, null);
    const post = {
      draftId,
      postReply: true as const,
      destinationId: null,
      destination: { server: PUBLIC_VAULT_SERVER, artifactId: '', token: null },
      segments: [],
      merged: { path: '/drafts/reply-resume/export.mp4', durationMs: 1000 },
    };
    jest.mocked(mockReserve).mockClear();
    mockPrepareFiles.mockImplementation(async () => sendFiles(draftId));
    await expect(manager.claim(post)).rejects.toThrow(/Reopen the original video/);
    expect(manager.getDraftState(draftId).status).toBe('idle');
    expect(mockReserve).not.toHaveBeenCalled();

    const reply = { artifactId: 'original', atMs: 1648, token: 'source-view' };
    mockReplyTarget.mockClear().mockReturnValueOnce(reply);
    mockUploadViaTus.mockRejectedValueOnce(new Error('offline'));
    await manager.claim(post);
    await eventually(() => manager.getDraftState(draftId).status === 'paused');
    expect(mockReserve).toHaveBeenCalledWith(
      expect.objectContaining({ server: PUBLIC_VAULT_SERVER }),
      expect.any(AbortSignal),
      reply,
    );
    const journal = library.get(
      "SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'",
    )?.value;
    expect(journal).toContain('video-reservation');
    expect(journal).not.toContain(reply.token);

    const resumed = launchWithLibrary(false).manager;
    tusWith();
    mockRequestViewLink.mockResolvedValueOnce({
      url: PUBLIC_VAULT_SERVER + '/play',
      expiresAt: Date.now() + 60_000,
    });
    await resumed.prepareLaunch();
    await eventually(() => resumed.getPlaybackLink(draftId)?.shareable === true);
    expect(mockReplyTarget).toHaveBeenCalledTimes(1);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(
      mockUploadViaTus.mock.calls.every(([opts]) => opts.token === 'owner-private-credential'),
    ).toBe(true);
  });

  it.each([
    { server: SERVER, destinationId: null },
    { server: PUBLIC_VAULT_SERVER, destinationId: 'paired' },
  ])(
    'rejects a reply aimed at a private or paired destination',
    async ({ server, destinationId }) => {
      const { manager } = launchWithLibrary();
      await expect(
        manager.claim({
          draftId: 'reply-private',
          destinationId,
          destination: { server, artifactId: '', token: null },
          postReply: true,
          segments: [],
          merged: { path: '/drafts/reply-private/export.mp4', durationMs: 1000 },
        }),
      ).rejects.toThrow(/public PulseVault/);
      expect(mockUploadViaTus).not.toHaveBeenCalled();
    },
  );

  it.each(['success', 'terminal failure'])(
    'queues a new publication while Keychain cleanup after %s is still pending',
    async (outcome) => {
      const { manager, library } = launchWithLibrary();
      const id = 'republish-during-cleanup';
      addDraft(library, id, null);
      mockPrepareFiles.mockImplementation(async () => sendFiles(id));
      jest.mocked(mockReserve).mockResolvedValueOnce({
        server: PUBLIC_VAULT_SERVER,
        artifactId: 'first-publication',
        token: 'first-owner',
      });
      tusWith();
      if (outcome === 'terminal failure') {
        mockUploadViaTus.mockRejectedValueOnce(
          new TusUploadError('Too large', { retryable: false, statusCode: 413 }),
        );
      }
      mockRequestViewLink.mockImplementation(async ({ server }) => ({
        url: server + '/play',
        expiresAt: Date.now() + 60_000,
      }));
      const keychain = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
      const remove = keychain.deleteDestinationToken;
      const release = Promise.withResolvers<void>();
      const cleanup = jest
        .spyOn(keychain, 'deleteDestinationToken')
        .mockImplementationOnce(async (key) => {
          await release.promise;
          await remove(key);
        });
      try {
        await publish(manager, id);
        await eventually(() => cleanup.mock.calls.length > 0);
        expect(manager.getDraftState(id)).toEqual({ status: 'idle' });
        await publish(manager, id, SERVER);
      } finally {
        release.resolve();
        cleanup.mockRestore();
      }
      await eventually(() => manager.getPlaybackLink(id)?.url === SERVER + '/play');
      expect(
        library.get('SELECT upload_status, upload_server FROM drafts WHERE id = ?', id),
      ).toEqual({
        upload_status: 'uploaded',
        upload_server: SERVER,
      });
    },
  );

  it('keeps a replacement confirmation actionable while cancelled file preparation settles', async () => {
    const { manager, library } = launchWithLibrary();
    const id = 'cancel-preparing';
    addDraft(library, id, null);
    const preparation = Promise.withResolvers<SendFiles>();
    mockPrepareFiles.mockClear().mockImplementationOnce(() => preparation.promise);
    jest.mocked(mockReserve).mockClear();
    const first = publish(manager, id);
    try {
      await eventually(() => mockPrepareFiles.mock.calls.length > 0);
      await manager.cancel(id);
      await expect(publish(manager, id, SERVER)).rejects.toThrow(/cancelling.*try publish again/i);
      expect(mockReserve).not.toHaveBeenCalled();
    } finally {
      preparation.resolve(sendFiles(id));
      await first;
    }
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(id));
    tusWith();
    mockRequestViewLink.mockResolvedValueOnce({
      url: SERVER + '/play',
      expiresAt: Date.now() + 60_000,
    });
    await publish(manager, id, SERVER);
    await eventually(() => manager.getPlaybackLink(id)?.url === SERVER + '/play');
    expect(mockReserve).toHaveBeenCalledTimes(1);
  });

  it('keeps a paired ticket available when its Vault cannot be reached before claiming', async () => {
    const id = 'offline-pair';
    const { inspectPublishServer } =
      jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');
    jest
      .mocked(inspectPublishServer)
      .mockRejectedValueOnce(new Error('Couldn’t reach that server.'));
    await expect(claim(id)).rejects.toThrow(/reach that server/);
    expect(pool.pool.has('dest-' + id)).toBe(true);
    expect(uploads.getDraftState(id).status).toBe('idle');
    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(db.log).toEqual([]);
  });

  it('counts every prepared sidecar before reserving, keeping an oversized draft editable', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'large', null);
    mockPrepareFiles.mockResolvedValue(sendFiles('large', 10 * 1024 * 1024 - 1024));
    jest.mocked(mockReserve).mockClear();
    await expect(publish(manager, 'large')).rejects.toThrow(/Trim it to 10 MiB/);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockUploadViaTus).not.toHaveBeenCalled();
    expect(library.get("SELECT upload_status FROM drafts WHERE id='large'")).toEqual({
      upload_status: null,
    });
  });

  function acceptPackedMp4() {
    const { discoverPublishServer } =
      jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');
    jest.mocked(discoverPublishServer).mockResolvedValueOnce({
      server: PUBLIC_VAULT_SERVER,
      singleFileMp4: true,
      capabilities: {
        protocolVersion: 2,
        minSupportedVersion: 2,
        maxSupportedVersion: 2,
        anonymousReservations: true,
        viewLinks: true,
        singleFileMp4: true,
      },
    });
    return jest.mocked(
      jest.requireMock<typeof import('./send-files')>('./send-files').packSendFile,
    );
  }

  it('checks the packed MP4 size before reserving a single-file upload', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'packed-limit', null);
    mockPrepareFiles.mockResolvedValueOnce(sendFiles('packed-limit'));
    acceptPackedMp4().mockResolvedValueOnce({
      mode: 'mp4-v1',
      file: 'published.mp4',
      bytes: 10 * 1024 * 1024 + 1,
    });
    jest.mocked(mockReserve).mockClear();
    await expect(publish(manager, 'packed-limit')).rejects.toThrow(/Trim it to 10 MiB/);
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockUploadViaTus).not.toHaveBeenCalled();
  });

  it('counts the embedded artwork and legacy thumbnail before reserving a multi-file upload', async () => {
    const { manager, library } = launchWithLibrary();
    const id = 'cover-limit';
    addDraft(library, id, null);
    const prepared = sendFiles(id);
    const video = prepared.parts.at(-1)!;
    video.hasTitleCard = true;
    mockPrepareFiles.mockResolvedValueOnce(prepared);
    const pack = jest.mocked(
      jest.requireMock<typeof import('./send-files')>('./send-files').packSendFile,
    );
    // The packed video fits alone. The legacy transfer also needs three small sidecars.
    pack.mockResolvedValueOnce({
      mode: 'cover',
      file: 'cover.mp4',
      bytes: 10 * 1024 * 1024 - 2500,
    });
    jest.mocked(mockReserve).mockClear();
    await expect(publish(manager, id)).rejects.toThrow(/Trim it to 10 MiB/);
    expect(pack).toHaveBeenLastCalledWith(id, video, expect.anything(), 'cover');
    expect(mockReserve).not.toHaveBeenCalled();
    expect(mockUploadViaTus).not.toHaveBeenCalled();
  });

  it('sends only the negotiated packed MP4 and resumes that same file after relaunch', async () => {
    const { manager, library } = launchWithLibrary();
    const id = 'packed-resume';
    addDraft(library, id, null);
    const prepared = sendFiles(id, 11 * 1024 * 1024);
    prepared.parts = prepared.parts.filter((part) => part.role !== 'thumbnail');
    mockPrepareFiles.mockResolvedValueOnce(prepared);
    const file = 'drafts/' + id + '/send/published.mp4';
    const pack = acceptPackedMp4();
    pack.mockClear().mockResolvedValueOnce({ mode: 'mp4-v1', file, bytes: 1024 });
    const resource = PUBLIC_VAULT_SERVER + '/upload/packed';
    mockUploadViaTus.mockImplementationOnce(async (opts) => {
      opts.onResourceCreated?.(resource);
      throw new Error('Connection lost');
    });
    await publish(manager, id);
    await eventually(() => manager.getDraftState(id).status === 'paused');
    const resumed = launchWithLibrary(false).manager;
    mockRequestViewLink.mockResolvedValue({
      url: PUBLIC_VAULT_SERVER + '/player',
      expiresAt: Date.now() + 60000,
    });
    mockUploadViaTus.mockResolvedValueOnce({ resourceUrl: resource });
    await resumed.prepareLaunch();
    await eventually(() => resumed.getPlaybackLink(id)?.shareable === true);
    expect(pack).toHaveBeenCalledTimes(1);
    expect(
      mockUploadViaTus.mock.calls.map(([opts]) => [
        opts.kind,
        opts.pulseFormat,
        opts.file.uri,
        opts.resumeUrl,
      ]),
    ).toEqual([
      ['video', 'mp4-v1', '/abs/' + file, undefined],
      ['video', 'mp4-v1', '/abs/' + file, resource],
    ]);
  });

  it.each(['upload', 'vault.example.test', 'pulsevault'])(
    'resumes a valid TUS Location when the opaque token is also part of the route or server (%s)',
    async (token) => {
      const { manager, library } = launchWithLibrary();
      const id = 'opaque-token';
      addDraft(library, id, null);
      mockPrepareFiles.mockResolvedValueOnce(sendFiles(id));
      jest
        .mocked(mockReserve)
        .mockResolvedValueOnce({ server: SERVER, artifactId: 'video-id', token });
      const resource = SERVER + '/upload/video-id';
      tusWith(() => {
        throw new Error('Interrupted after create');
      });
      await publish(manager, id, SERVER);
      await eventually(
        () =>
          manager.getDraftState(id).status === 'paused' || mockNotifyFailed.mock.calls.length > 0,
      );
      expect(mockNotifyFailed).not.toHaveBeenCalled();
      mockUploadViaTus.mockClear().mockResolvedValueOnce({ resourceUrl: resource });
      mockRequestViewLink.mockResolvedValueOnce({
        url: SERVER + '/read',
        expiresAt: Date.now() + 60000,
      });
      const reopened = launchWithLibrary(false).manager;
      await reopened.prepareLaunch();
      await eventually(() => reopened.getPlaybackLink(id)?.shareable === true);
      expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
      expect(mockUploadViaTus.mock.calls[0][0]).toMatchObject({ resumeUrl: resource, token });
    },
  );

  it.each([
    SERVER + '/upload/id?token=owner%2Fsecret',
    SERVER + '/upload/id#owner/secret',
    SERVER + '/upload/owner%2fsecret',
    'https://name:password@vault.example.test/pulsevault/upload/id',
    'https://other.example.test/pulsevault/upload/id',
  ])('refuses an unsafe TUS Location before saving or sending media (%s)', async (resourceUrl) => {
    const { manager, library } = launchWithLibrary();
    const id = 'unsafe-location';
    addDraft(library, id, null);
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(id));
    jest
      .mocked(mockReserve)
      .mockResolvedValueOnce({ server: SERVER, artifactId: 'video-id', token: 'owner/secret' });
    manager.registerToast(mockToast);
    mockUploadViaTus.mockImplementationOnce(async (opts) => {
      opts.onResourceCreated?.(resourceUrl);
      return { resourceUrl };
    });
    await publish(manager, id, SERVER);
    await eventually(
      () => mockNotifyFailed.mock.calls.length > 0 || mockUploadViaTus.mock.calls.length > 1,
    );
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringMatching(/unsafe upload address/i),
      'error',
    );
    expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
    expect(mockCancelTus).not.toHaveBeenCalled();
    expect(manager.getDraftState(id).status).toBe('idle');
  });

  it('unlocks a saved packed publication when its Vault rejects the format after relaunch', async () => {
    const { manager, library } = launchWithLibrary();
    const id = 'format-no-longer-supported';
    addDraft(library, id, null);
    mockPrepareFiles.mockImplementation(async () => sendFiles(id));
    acceptPackedMp4().mockResolvedValueOnce({
      mode: 'mp4-v1',
      file: `drafts/${id}/send/published.mp4`,
      bytes: 1024,
    });
    mockUploadViaTus.mockRejectedValueOnce(new Error('Connection lost before create'));
    await publish(manager, id);
    await eventually(() => manager.getDraftState(id).status === 'paused');

    const http = jest.mocked(jest.requireMock<{ fetch: typeof fetch }>('expo/fetch').fetch);
    http
      .mockReset()
      .mockResolvedValueOnce(new Response('Unsupported publication format', { status: 415 }));
    const transport = jest.requireActual<typeof import('./tus-client')>('./tus-client');
    mockUploadViaTus.mockImplementationOnce((opts) =>
      transport.uploadViaTus(opts as Parameters<typeof transport.uploadViaTus>[0]),
    );
    const reopened = launchWithLibrary(false).manager;
    reopened.registerToast(mockToast);
    await reopened.prepareLaunch();
    await eventually(() => mockNotifyFailed.mock.calls.length === 1);
    expect(mockToast).toHaveBeenCalledWith(
      expect.stringMatching(/format.*choose another Vault/i),
      'error',
    );
    expect(reopened.getDraftState(id).status).toBe('idle');
    expect(
      library.get('SELECT upload_status, upload_artifact_id FROM drafts WHERE id=?', id),
    ).toEqual({
      upload_status: null,
      upload_artifact_id: null,
    });
    expect(http.mock.calls).toHaveLength(1);
    expect(http.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      headers: {
        'Upload-Metadata': expect.stringContaining('pulseFormat ' + btoa('mp4-v1')),
      },
    });

    await reopened.retry(id);
    const nextLaunch = launchWithLibrary(false).manager;
    await nextLaunch.prepareLaunch();
    expect(mockUploadViaTus).toHaveBeenCalledTimes(2);
    expect(
      library.get("SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'"),
    ).toBeNull();
    tusWith();
    mockRequestViewLink.mockResolvedValueOnce({
      url: SERVER + '/read',
      expiresAt: Date.now() + 60000,
    });
    await publish(nextLaunch, id, SERVER);
    await eventually(() => nextLaunch.getPlaybackLink(id)?.url === SERVER + '/read');
  });

  it('restarts a publish on the same reservation, skips finished parts, and retries the read-only link without sending any bytes twice', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'publish1', null);
    mockPrepareFiles.mockReset().mockResolvedValue(sendFiles('publish1'));
    jest.mocked(mockReserve).mockClear();
    mockUploadViaTus.mockImplementation(async (opts) => {
      const url = `${opts.server}/upload/${opts.artifactId}`;
      opts.onResourceCreated?.(url);
      if (opts.kind === 'video') throw new Error('offline');
      return { resourceUrl: url };
    });
    await publish(manager, 'publish1');
    await eventually(() => manager.getDraftState('publish1').status === 'paused');
    const saved = String(
      library.get("SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'")?.value,
    );
    expect(saved).toContain('id-thumbnail');
    expect(saved).toContain('upload/video-reservation');
    expect(saved).not.toContain('owner-private-credential');
    expect(manager.getPlaybackLink('publish1')).toBeNull();

    // A new app process uses the persisted rows and the secure credential. Its first request
    // after sending the remaining video bytes loses the read-only link response.
    mockUploadViaTus.mockClear().mockImplementation(async (opts) => {
      expect(opts.resumeUrl).toBe(PUBLIC_VAULT_SERVER + '/upload/video-reservation');
      expect(opts.token).toBe('owner-private-credential');
      return { resourceUrl: opts.resumeUrl! };
    });
    mockRequestViewLink.mockResolvedValue(null);
    const resumed = launchWithLibrary(false).manager;
    const launch = resumed.prepareLaunch();
    // A tap while launch recovery still owns this draft must not replace its reservation.
    await Promise.all([launch, publish(resumed, 'publish1')]);
    await eventually(() => resumed.getDraftState('publish1').status === 'paused');
    expect(resumed.getPlaybackLink('publish1')).toBeNull();
    expect(mockUploadViaTus.mock.calls.map(([o]) => o.kind)).toEqual(['video']);
    mockRequestViewLink.mockResolvedValue({
      url: 'https://vault.test/read-only',
      expiresAt: Date.now() + 60000,
    });
    await resumed.retry('publish1');
    await eventually(() => resumed.getPlaybackLink('publish1')?.shareable === true);
    expect(resumed.getPlaybackLink('publish1')?.url).toBe('https://vault.test/read-only');
    expect(library.get("SELECT upload_status FROM drafts WHERE id='publish1'")).toEqual({
      upload_status: 'uploaded',
    });
    expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
    expect(mockPrepareFiles).toHaveBeenCalledTimes(1);
    expect(mockReserve).toHaveBeenCalledTimes(1);
    expect(
      library.get("SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'"),
    ).toBeNull();
  });

  it.each([false, true])(
    'reconciles a saved TUS URL that returns 410 (artifact complete: %s)',
    async (complete) => {
      const { manager, library } = launchWithLibrary();
      jest.mocked(mockReserve).mockClear();
      const id = 'gone-upload';
      const artifactId = 'video-reservation';
      const resource = PUBLIC_VAULT_SERVER + '/upload/expired';
      const link = PUBLIC_VAULT_SERVER + '/player';
      addDraft(library, id, null);
      mockPrepareFiles.mockResolvedValueOnce(sendFiles(id));
      acceptPackedMp4().mockResolvedValueOnce({
        mode: 'mp4-v1',
        file: `drafts/${id}/send/published.mp4`,
        bytes: 1024,
      });
      mockRequestViewLink.mockResolvedValueOnce({ url: link, expiresAt: Date.now() + 60000 });
      mockUploadViaTus.mockImplementationOnce(async (opts) => {
        opts.onResourceCreated?.(resource);
        throw new Error('Connection lost');
      });
      await publish(manager, id);
      await eventually(() => manager.getDraftState(id).status === 'paused');

      const transport = jest.requireActual<typeof import('./tus-client')>('./tus-client');
      mockUploadViaTus.mockImplementationOnce((opts) =>
        transport.uploadViaTus(opts as Parameters<typeof transport.uploadViaTus>[0]),
      );
      const http = jest.mocked(jest.requireMock<{ fetch: typeof fetch }>('expo/fetch').fetch);
      http
        .mockReset()
        .mockResolvedValueOnce(new Response(null, { status: 410 }))
        .mockResolvedValueOnce(
          complete
            ? Response.json({ artifactId, kind: 'video', state: 'ready', size: 1024 })
            : new Response(null, { status: 404 }),
        );
      await manager.retry(id);
      if (complete) {
        await eventually(() => manager.getPlaybackLink(id)?.url === link);
        expect(mockUploadViaTus).toHaveBeenCalledTimes(2);
      } else {
        await eventually(() => manager.getDraftState(id).status === 'paused');
        const reopened = launchWithLibrary(false).manager;
        mockUploadViaTus.mockImplementationOnce(async (opts) => ({ resourceUrl: created(opts) }));
        await reopened.prepareLaunch();
        await eventually(() => reopened.getPlaybackLink(id)?.url === link);
        expect(
          mockUploadViaTus.mock.calls.map(([opts]) => [opts.artifactId, opts.resumeUrl]),
        ).toEqual([
          [artifactId, undefined],
          [artifactId, resource],
          [artifactId, undefined],
        ]);
      }
      expect(http.mock.calls.map(([url, init]) => [init?.method ?? 'GET', url])).toEqual([
        ['HEAD', resource],
        ['GET', PUBLIC_VAULT_SERVER + '/artifacts/' + artifactId + '/status'],
      ]);
      expect(mockReserve).toHaveBeenCalledTimes(1);
    },
  );

  it('cancel from a paused anonymous publish unlocks the draft for an explicit alternative Vault', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'publish2', null);
    mockPrepareFiles.mockResolvedValue(sendFiles('publish2'));
    mockUploadViaTus.mockImplementation(async (opts) => {
      opts.onResourceCreated?.(opts.server + '/upload/' + opts.artifactId);
      throw new Error('offline');
    });
    await publish(manager, 'publish2');
    await eventually(() => manager.getDraftState('publish2').status === 'paused');
    await manager.cancel('publish2');
    expect(mockCancelTus).toHaveBeenCalledWith(
      PUBLIC_VAULT_SERVER + '/upload/id-captions',
      'owner-private-credential',
    );
    expect(library.get("SELECT upload_status FROM drafts WHERE id='publish2'")).toEqual({
      upload_status: null,
    });
    expect(
      library.get("SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'"),
    ).toBeNull();
    mockUploadViaTus.mockClear().mockImplementation(async (opts) => ({
      resourceUrl: opts.server + '/upload/' + opts.artifactId,
    }));
    mockRequestViewLink.mockResolvedValue({ url: SERVER + '/read', expiresAt: Date.now() + 60000 });
    await publish(manager, 'publish2', SERVER);
    await eventually(() => manager.getPlaybackLink('publish2')?.url === SERVER + '/read');
    expect(mockUploadViaTus.mock.calls.every(([opts]) => opts.server === SERVER)).toBe(true);
  });

  it.each([true, false])(
    'unlocks the draft while a cancelled TUS create settles (late Location: %s)',
    async (returnsLocation) => {
      const { manager, library } = launchWithLibrary();
      const id = 'cancel-during-create';
      const storageKey = 'anonymousPublish.' + id + '.video-reservation';
      const journal = () => library.get('SELECT value FROM local_settings WHERE key=?', storageKey);
      const keys = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
      const token = 'owner-private-credential';
      const resource = PUBLIC_VAULT_SERVER + '/upload/late-create';
      addDraft(library, id, null);
      mockPrepareFiles.mockResolvedValueOnce(sendFiles(id));
      const transport = jest.requireActual<typeof import('./tus-client')>('./tus-client');
      mockUploadViaTus.mockImplementationOnce((opts) =>
        transport.uploadViaTus(opts as Parameters<typeof transport.uploadViaTus>[0]),
      );
      const finishCreate = Promise.withResolvers<Response>();
      const http = jest.mocked(jest.requireMock<{ fetch: typeof fetch }>('expo/fetch').fetch);
      let journalAtDelete: unknown;
      http
        .mockReset()
        .mockImplementationOnce(() => finishCreate.promise)
        .mockImplementationOnce(async () => {
          journalAtDelete = journal()?.value;
          throw new Error('Vault offline');
        })
        .mockResolvedValueOnce(new Response(null, { status: 204 }));
      mockCancelTus.mockImplementation((url, owner) => transport.cancelTusUpload(url, owner, http));
      const drained = Promise.withResolvers<void>();
      jest.mocked(keepAlive.end).mockImplementationOnce(async () => drained.resolve());

      await publish(manager, id);
      await eventually(() => http.mock.calls.length === 1);
      let cancelled = false;
      const cancelling = manager.cancel(id).then(() => {
        cancelled = true;
      });
      try {
        await eventually(() => cancelled);
        expect(manager.getDraftState(id).status).toBe('idle');
        expect(library.get('SELECT upload_status FROM drafts WHERE id=?', id)).toEqual({
          upload_status: null,
        });
        expect(journal()).not.toBeNull();
        expect(await keys.getDestinationToken(storageKey)).toBe(token);
        expect(mockUploadViaTus.mock.calls[0][0].signal.aborted).toBe(true);
        expect(http.mock.calls[0][1]?.signal?.aborted).toBe(false);
      } finally {
        finishCreate.resolve(
          new Response(
            null,
            returnsLocation ? { status: 201, headers: { Location: resource } } : { status: 403 },
          ),
        );
        await Promise.all([cancelling, drained.promise]);
      }

      if (returnsLocation) {
        await eventually(() => mockCancelTus.mock.calls.length > 0);
        expect(String(journalAtDelete)).toContain(resource);
        expect(String(journal()?.value)).toContain(resource);
        expect(String(journal()?.value)).not.toContain(token);
        expect(await keys.getDestinationToken(storageKey)).toBe(token);
        await launchWithLibrary(false).manager.prepareLaunch();
      }
      await eventually(() => journal() === null);
      expect(mockCancelTus.mock.calls).toEqual(
        returnsLocation
          ? [
              [resource, token],
              [resource, token],
            ]
          : [],
      );
      expect(http.mock.calls.map(([, init]) => init?.method)).toEqual(
        returnsLocation ? ['POST', 'DELETE', 'DELETE'] : ['POST'],
      );
      expect(await keys.getDestinationToken(storageKey)).toBeNull();
      expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    'deletes a recovered queued upload using its saved credential (Keychain initially locked: %s)',
    async (locked) => {
      const id = 'cancel-recovered';
      const { manager, library } = launchWithLibrary();
      addDraft(library, id, null);
      mockPrepareFiles.mockResolvedValue(sendFiles(id));
      const resource = PUBLIC_VAULT_SERVER + '/upload/id-captions';
      mockUploadViaTus.mockImplementation(async (opts) => {
        opts.onResourceCreated?.(resource);
        throw new Error('offline');
      });
      await publish(manager, id);
      await eventually(() => manager.getDraftState(id).status === 'paused');
      mockUploadViaTus.mockClear();

      // Simulate Cancel before launch recovery finishes, or after the resumed upload queues
      // but before its worker starts. Neither path has loaded the credential yet.
      const recovered = launchWithLibrary(false).manager;
      const startQueue = Promise.withResolvers<void>();
      const finishLaunch = Promise.withResolvers<number>();
      native.cancelOrphans = () => finishLaunch.promise;
      if (locked) jest.mocked(keepAlive.begin).mockImplementationOnce(() => startQueue.promise);
      const launching = recovered.prepareLaunch();
      if (locked) {
        finishLaunch.resolve(0);
        await launching;
      }
      const keys = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
      const read = jest.spyOn(keys, 'getDestinationToken');
      const storageKey = 'anonymousPublish.' + id + '.video-reservation';
      const journal = () => library.get('SELECT value FROM local_settings WHERE key=?', storageKey);
      try {
        if (locked) read.mockRejectedValueOnce(new Error('Keychain is locked'));
        const cancelling = recovered.cancel(id);
        finishLaunch.resolve(0);
        await Promise.all([launching, cancelling]);
        expect(read).toHaveBeenCalledWith(storageKey);
        expect(library.get('SELECT upload_status FROM drafts WHERE id=?', id)).toEqual({
          upload_status: null,
        });
        if (locked) {
          expect(mockCancelTus).not.toHaveBeenCalled();
          expect(String(journal()?.value)).toContain(resource);
          expect(String(journal()?.value)).not.toContain('owner-private-credential');
          expect(await keys.getDestinationToken(storageKey)).toBe('owner-private-credential');
          // If this Vault reissues the same artifact, the old cleanup still owns the key.
          await expect(publish(recovered, id)).rejects.toThrow('still being cleaned up');
          expect(String(journal()?.value)).toContain(resource);
          expect(await keys.getDestinationToken(storageKey)).toBe('owner-private-credential');
          // Even deleting the local draft must not lose the pending server cleanup.
          library.run('DELETE FROM drafts WHERE id=?', id);
          await launchWithLibrary(false).manager.prepareLaunch();
        }
        await eventually(() => journal() === null);
        expect(mockCancelTus.mock.calls).toEqual([[resource, 'owner-private-credential']]);
        expect(await keys.getDestinationToken(storageKey)).toBeNull();
        expect(mockUploadViaTus).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
        finishLaunch.resolve(0);
        startQueue.resolve();
      }
    },
  );

  it('keeps a quota-limited reservation and offers the server’s retry time', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'quota', null);
    mockPrepareFiles.mockResolvedValue(sendFiles('quota'));
    jest.mocked(mockReserve).mockClear();
    mockUploadViaTus.mockRejectedValueOnce(
      new TusUploadError('over quota', {
        statusCode: 429,
        retryable: true,
        retryAfterMs: 60000,
      }),
    );
    await publish(manager, 'quota');
    await eventually(() => manager.getDraftState('quota').status === 'paused');
    expect(mockNotifyPaused).toHaveBeenCalledTimes(1);
    expect(mockNotifyFailed).not.toHaveBeenCalled();
    expect(manager.getDraftState('quota')).toMatchObject({
      server: PUBLIC_VAULT_SERVER,
      message: expect.stringMatching(/Retry after/),
    });
    await manager.cancel('quota');
    expect(mockReserve).toHaveBeenCalledTimes(1);
  });

  it('unlocks a failed paired claim even when Keychain cleanup must wait for relaunch', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'stale-pairing';
    const destinationId = 'replaced-link';
    const artifactId = 'original-video';
    addDraft(library, draftId, null);
    const { inspectPublishServer } =
      jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');
    jest.mocked(inspectPublishServer).mockResolvedValueOnce({
      server: SERVER,
      singleFileMp4: false,
      capabilities: {
        protocolVersion: 2,
        minSupportedVersion: 2,
        maxSupportedVersion: 2,
        viewLinks: true,
      },
    });
    // By the time preparation finishes, the selected row holds a new link.
    library.run(
      'INSERT INTO upload_destinations (id,server,artifact_id) VALUES (?,?,?)',
      destinationId,
      SERVER,
      'replacement-video',
    );
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(draftId));
    const keys = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
    const remove = jest
      .spyOn(keys, 'deleteDestinationToken')
      .mockRejectedValueOnce(new Error('Keychain locked'));
    try {
      await expect(
        manager.claim({
          draftId,
          destinationId,
          destination: { server: SERVER, artifactId, token: 'original-token' },
          segments: [],
          merged: { path: '/draft.mp4', durationMs: 1000 },
        }),
      ).rejects.toThrow(/link changed or was already used.*open a fresh link/i);
    } finally {
      remove.mockRestore();
    }
    expect(manager.getDraftState(draftId).status).toBe('idle');
    expect(
      library.get('SELECT upload_status, upload_artifact_id FROM drafts WHERE id=?', draftId),
    ).toEqual({ upload_status: null, upload_artifact_id: null });
    const key = `anonymousPublish.${draftId}.${artifactId}`;
    const journal = () => library.get('SELECT key FROM local_settings WHERE key=?', key);
    expect(journal()).toEqual({ key });
    expect(await keys.getDestinationToken(key)).toBe('original-token');
    await launchWithLibrary(false).manager.prepareLaunch();
    expect(journal()).toBeNull();
    expect(await keys.getDestinationToken(key)).toBeNull();
    expect(mockUploadViaTus).not.toHaveBeenCalled();
  });

  it('prepares and spends the paired Huddle link, resumes without another reservation, and restores its host returns', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'huddle';
    addDraft(library, draftId, null);
    const artifactId = 'paired-video';
    const ref = 'ticket-302';
    const token = 'a-private-paired-credential';
    const returnTo = { url: 'https://huddle.example.test/ticket/302', app: 'TimeHuddle' };
    const nativeUrl = 'timehuddle://pulse/complete';
    library.run(
      'UPDATE drafts SET context_server=?, context_ref=?, native_return_url=? WHERE id=?',
      SERVER,
      ref,
      nativeUrl,
      draftId,
    );
    library.run(
      'INSERT INTO upload_destinations (id,server,artifact_id,ref) VALUES (?,?,?,?)',
      'paired-row',
      SERVER,
      artifactId,
      ref,
    );
    const secureStore = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
    await secureStore.setDestinationToken('paired-row', token);
    const protocol =
      jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');
    jest.mocked(protocol.inspectPublishServer).mockResolvedValueOnce({
      server: SERVER,
      singleFileMp4: false,
      capabilities: {
        protocolVersion: 2,
        minSupportedVersion: 2,
        maxSupportedVersion: 2,
        viewLinks: true,
      },
    });
    mockPrepareFiles.mockImplementationOnce(async () => {
      expect(
        library.get('SELECT artifact_id FROM upload_destinations WHERE id=?', 'paired-row'),
      ).toEqual({ artifact_id: artifactId });
      return sendFiles(draftId);
    });
    jest.mocked(mockReserve).mockClear();
    mockUploadViaTus.mockImplementation(async (opts) => {
      const resourceUrl = SERVER + '/upload/' + opts.artifactId;
      opts.onResourceCreated?.(resourceUrl);
      if (opts.kind === 'video') throw Error('interrupted');
      return { resourceUrl };
    });
    await manager.claim({
      draftId,
      destinationId: 'paired-row',
      destination: { server: SERVER, artifactId, ref, token },
      returnTo,
      segments: [],
      merged: { path: '/huddle.mp4', durationMs: 1000 },
    });
    await eventually(() => manager.getDraftState(draftId).status === 'paused');
    expect(
      library.get("SELECT artifact_id FROM upload_destinations WHERE id='paired-row'"),
    ).toBeNull();
    expect(await secureStore.getDestinationToken('paired-row')).toBeNull();
    expect(manager.getPlaybackLink(draftId)).toBeNull();
    mockUploadViaTus.mockClear().mockImplementation(async (opts) => {
      expect(opts).toMatchObject({
        kind: 'video',
        artifactId,
        token,
        resumeUrl: SERVER + '/upload/' + artifactId,
      });
      return { resourceUrl: opts.resumeUrl! };
    });
    const viewUrl = SERVER + '/artifacts/' + artifactId + '?token=read-only';
    mockRequestViewLink.mockResolvedValue({ url: viewUrl, expiresAt: Date.now() + 60000 });
    const resumed = launchWithLibrary(false).manager;
    await resumed.prepareLaunch();
    await eventually(() => resumed.getAnnouncement(draftId) !== null);
    expect(resumed.getPlaybackLink(draftId)?.url).toBe(viewUrl);
    expect(resumed.getAnnouncement(draftId)?.returnTo).toEqual(returnTo);
    expect(
      library.get(
        'SELECT upload_status, upload_server, upload_ref, native_return_url FROM drafts WHERE id=?',
        draftId,
      ),
    ).toEqual({
      upload_status: 'uploaded',
      upload_server: SERVER,
      upload_ref: ref,
      native_return_url: nativeUrl,
    });
    expect(mockUploadViaTus).toHaveBeenCalledTimes(1);
    expect(mockReserve).not.toHaveBeenCalled();
    const reopened = launchWithLibrary(false).manager;
    await reopened.prepareLaunch();
    await eventually(() => reopened.getPlaybackLink(draftId) !== null);
    expect(reopened.getAnnouncement(draftId)?.returnTo).toEqual(returnTo);
    // A later attempt aimed at another Vault cannot claim to have delivered to Huddle.
    mockPrepareFiles.mockRejectedValueOnce(new Error('preparation failed'));
    await expect(publish(reopened, draftId)).rejects.toThrow();
    expect(reopened.getPlaybackLink(draftId)?.url).toBe(viewUrl);
    expect(reopened.getAnnouncement(draftId)?.returnTo).toBeNull();
    const afterFailure = launchWithLibrary(false).manager;
    await afterFailure.prepareLaunch();
    expect(afterFailure.getPlaybackLink(draftId)?.url).toBe(viewUrl);
    expect(afterFailure.getAnnouncement(draftId)).toBeNull();
  });

  it('releases an anonymous draft if the Vault refuses to share the delivered video', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'anonymous-no-link';
    addDraft(library, draftId, null);
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(draftId));
    mockUploadViaTus.mockImplementation(async (opts) => ({
      resourceUrl: opts.server + '/upload/' + opts.artifactId,
    }));
    mockRequestViewLink.mockResolvedValueOnce('forbidden');
    manager.registerToast(mockToast);
    await publish(manager, draftId);
    await eventually(() => mockToast.mock.calls.some(([text]) => text.includes('won’t share')));
    expect(manager.getDraftState(draftId).status).toBe('idle');
    expect(manager.getPlaybackLink(draftId)).toBeNull();
    expect(library.get('SELECT upload_status FROM drafts WHERE id=?', draftId)).toEqual({
      upload_status: null,
    });
  });

  it('finishes a private paired delivery after view-link refusal and restores only its Huddle return', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'private-huddle';
    const artifactId = 'private-video';
    const token = 'paired-owner-secret';
    const ref = 'ticket-302';
    const returnTo = { url: 'https://huddle.example.test/ticket/302', app: 'TimeHuddle' };
    addDraft(library, draftId, 'uploaded');
    secure.links.set(draftId, { url: 'https://another-vault.example.test/older', expiresAt: null });
    await manager.prepareLaunch();
    expect(manager.getPlaybackLink(draftId)).not.toBeNull();
    library.run(
      'INSERT INTO upload_destinations (id,server,artifact_id,ref) VALUES (?,?,?,?)',
      'paired-row',
      SERVER,
      artifactId,
      ref,
    );
    const secureStore = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
    await secureStore.setDestinationToken('paired-row', token);
    const protocol =
      jest.requireMock<typeof import('./publish-reservation')>('./publish-reservation');
    jest.mocked(protocol.inspectPublishServer).mockResolvedValueOnce({
      server: SERVER,
      singleFileMp4: false,
      capabilities: {
        protocolVersion: 2,
        minSupportedVersion: 2,
        maxSupportedVersion: 2,
        viewLinks: true,
      },
    });
    mockPrepareFiles.mockResolvedValueOnce(sendFiles(draftId));
    mockUploadViaTus.mockImplementation(async (opts) => ({
      resourceUrl: opts.server + '/upload/' + opts.artifactId,
    }));
    mockRequestViewLink.mockResolvedValueOnce(null).mockResolvedValueOnce('forbidden');
    manager.setCopyLink(mockCopy);
    await manager.claim({
      draftId,
      destinationId: 'paired-row',
      destination: { server: SERVER, artifactId, token, ref },
      returnTo,
      segments: [],
      merged: { path: '/private.mp4', durationMs: 1000 },
    });
    // A temporary view-link failure retains the journal. A definitive 403 on retry completes
    // delivery without sending new files or presenting the prior Vault's URL for this video.
    await eventually(() => manager.getDraftState(draftId).status === 'paused');
    await manager.retry(draftId);
    await eventually(() => manager.getAnnouncement(draftId)?.returnTo?.url === returnTo.url);
    expect(manager.getDraftState(draftId).status).toBe('idle');
    expect(manager.getPlaybackLink(draftId)).toBeNull();
    expect(mockCopy).not.toHaveBeenCalled();
    expect(mockUploadViaTus).toHaveBeenCalledTimes(4);
    expect(JSON.stringify([...secure.links.values()])).not.toContain(token);
    expect(
      library.get(
        'SELECT upload_status,upload_ref,upload_artifact_id FROM drafts WHERE id=?',
        draftId,
      ),
    ).toEqual({ upload_status: 'uploaded', upload_ref: ref, upload_artifact_id: artifactId });
    const reopened = launchWithLibrary(false).manager;
    await reopened.prepareLaunch();
    expect(reopened.getPlaybackLink(draftId)).toBeNull();
    expect(reopened.getAnnouncement(draftId)?.returnTo).toEqual(returnTo);
  });

  it.each(['success', 'transfer failure', 'receipt write failure'])(
    'offers the correct playback link after a public publish followed by private legacy %s',
    async (outcome) => {
      const { manager, library } = launchWithLibrary();
      const draftId = 'public-then-legacy';
      const publicUrl = PUBLIC_VAULT_SERVER + '/read/first';
      const returnTo = { url: 'https://huddle.example.test/ticket/303', app: 'TimeHuddle' };
      // Both Keychain slots can already hold links when the private delivery arrives.
      addDraft(library, draftId, 'uploaded');
      secure.links.set(draftId, { url: PUBLIC_VAULT_SERVER + '/read/older', expiresAt: null });
      mockPrepareFiles.mockResolvedValueOnce(sendFiles(draftId));
      mockRequestViewLink.mockResolvedValueOnce({ url: publicUrl, expiresAt: Date.now() + 60_000 });
      tusWith();
      await publish(manager, draftId);
      await eventually(() => manager.getPlaybackLink(draftId)?.url === publicUrl);

      let finishVideo: (() => void) | undefined;
      tusWith(async () => {
        await new Promise<void>((resolve) => {
          finishVideo = resolve;
        });
        if (outcome === 'transfer failure') throw new Error('upload failed');
      });
      pool.pool.add('legacy-row');
      manager.setCopyLink(mockCopy);
      await manager.claim({
        draftId,
        destinationId: 'legacy-row',
        destination: { server: SERVER, artifactId: 'legacy-video', token: 'owner', ref: '303' },
        returnTo,
        segments: [],
        merged: { path: '/legacy.mp4', durationMs: 1000 },
      });
      await eventually(() => !!finishVideo);
      expect(manager.getPlaybackLink(draftId)?.url).toBe(publicUrl);
      if (outcome === 'receipt write failure') {
        const keys = jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
        jest.mocked(keys.setSavedLink).mockRejectedValueOnce(new Error('Keychain unavailable'));
      }
      finishVideo!();
      await eventually(() => manager.getDraftState(draftId).status === 'idle');
      expect(mockCopy).not.toHaveBeenCalled();
      expect(mockRequestViewLink).toHaveBeenCalledTimes(1);
      const reopened = launchWithLibrary(false).manager;
      await reopened.prepareLaunch();
      const delivered = outcome !== 'transfer failure';
      expect(library.get('SELECT upload_status FROM drafts WHERE id=?', draftId)).toEqual({
        upload_status: delivered ? 'uploaded' : null,
      });
      if (delivered) expect(mockCancelTus).not.toHaveBeenCalled();
      const expectedUrl = delivered ? null : publicUrl;
      expect({
        afterUpload: manager.getPlaybackLink(draftId)?.url ?? null,
        afterRelaunch: reopened.getPlaybackLink(draftId)?.url ?? null,
      }).toEqual({ afterUpload: expectedUrl, afterRelaunch: expectedUrl });
      expect(reopened.getAnnouncement(draftId)?.returnTo ?? null).toEqual(
        outcome === 'success' ? returnTo : null,
      );
    },
  );

  it('keeps the last successful read-only URL after a failed republish and after cancellation during the next Keychain write', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'republished',
      priorUrl = SERVER + '/artifacts/first?token=read-only';
    addDraft(library, draftId, null);
    mockPrepareFiles.mockImplementation(async () => sendFiles(draftId));
    mockUploadViaTus.mockImplementation(async (opts) => ({
      resourceUrl: opts.server + '/upload/' + opts.artifactId,
    }));
    mockRequestViewLink.mockResolvedValue({ url: priorUrl, expiresAt: Date.now() + 60000 });
    await publish(manager, draftId, SERVER);
    await eventually(() => manager.getPlaybackLink(draftId)?.url === priorUrl);
    await eventually(
      () => !library.get("SELECT value FROM local_settings WHERE key LIKE 'anonymousPublish.%'"),
    );

    mockPrepareFiles.mockRejectedValueOnce(new Error('disk full'));
    await expect(publish(manager, draftId)).rejects.toThrow();
    expect(manager.getPlaybackLink(draftId)?.url).toBe(priorUrl);
    const reopened = launchWithLibrary(false).manager;
    await reopened.prepareLaunch();
    await eventually(() => reopened.getPlaybackLink(draftId)?.url === priorUrl);
    expect(reopened.getAnnouncement(draftId)).toBeNull();

    const { setSavedLink } =
      jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
    const store = jest.mocked(setSavedLink).getMockImplementation()!;
    // The new server has returned a usable link, but the new draft claim has not committed.
    // Cancelling during the asynchronous keychain write must not point the index at that slot.
    let writing = false;
    let release!: () => void;
    jest.mocked(setSavedLink).mockImplementationOnce(async (id, link) => {
      writing = true;
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      await store(id, link);
    });
    mockRequestViewLink.mockResolvedValue({
      url: PUBLIC_VAULT_SERVER + '/read?token=cancelled',
      expiresAt: Date.now() + 60000,
    });
    await publish(reopened, draftId);
    await eventually(() => writing);
    await reopened.cancel(draftId);
    release();
    await eventually(() => secure.links.has(draftId));
    expect(reopened.getPlaybackLink(draftId)?.url).toBe(priorUrl);
    const afterCancel = launchWithLibrary(false).manager;
    await afterCancel.prepareLaunch();
    await eventually(() => afterCancel.getPlaybackLink(draftId)?.url === priorUrl);
    expect(afterCancel.getAnnouncement(draftId)).toBeNull();
    expect(library.get('SELECT upload_status FROM drafts WHERE id=?', draftId)).toEqual({
      upload_status: null,
    });
  });

  it('repairs a stale indexed playback link from an earlier private delivery across relaunch and failed republish', async () => {
    const { manager, library } = launchWithLibrary();
    const draftId = 'legacy-overwrote-public';
    const validId = 'legacy-public';
    const validUrl = SERVER + '/artifacts/open-video';
    library.run(
      `INSERT INTO drafts (id, upload_status, upload_server, upload_artifact_id)
       VALUES (?, 'uploaded', ?, 'private-video'), (?, 'uploaded', ?, 'open-video')`,
      draftId,
      SERVER,
      validId,
      SERVER,
    );
    const staleSlot = 'next.' + draftId;
    library.run(
      'INSERT INTO local_settings (key,value) VALUES (?,?)',
      'publishedLink.' + draftId,
      staleSlot,
    );
    secure.links.set(staleSlot, {
      url: PUBLIC_VAULT_SERVER + '/artifacts/older-video?token=read-only',
      expiresAt: Date.now() + 60_000,
    });
    secure.links.set(validId, { url: validUrl, expiresAt: null });

    await manager.prepareLaunch();
    expect(manager.getPlaybackLink(draftId)).toBeNull();
    expect(manager.getPlaybackLink(validId)?.url).toBe(validUrl);
    mockPrepareFiles.mockRejectedValueOnce(new Error('preparation failed'));
    await expect(publish(manager, draftId)).rejects.toThrow();

    const reopened = launchWithLibrary(false).manager;
    await reopened.prepareLaunch();
    expect(reopened.getPlaybackLink(draftId)).toBeNull();
    expect(reopened.getPlaybackLink(validId)?.url).toBe(validUrl);
  });

  it('discovers an older unindexed link after a failed first republish without reading unrelated drafts', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'upgraded', 'uploaded');
    addDraft(library, 'never-sent', null);
    secure.links.set('upgraded', { url: SERVER + '/read', expiresAt: null });
    mockPrepareFiles.mockRejectedValueOnce(new Error('preparation failed'));
    await expect(publish(manager, 'upgraded')).rejects.toThrow();
    const { getSavedLink } =
      jest.requireMock<typeof import('@/db/secure-token')>('@/db/secure-token');
    jest.mocked(getSavedLink).mockClear();
    const fresh = launchWithLibrary(false).manager;
    await fresh.prepareLaunch();
    expect(fresh.getPlaybackLink('upgraded')?.url).toBe(SERVER + '/read');
    expect(getSavedLink).toHaveBeenCalledTimes(1);
    expect(getSavedLink).toHaveBeenCalledWith('upgraded');
  });

  it('an embedded job survives the launch check; a standalone upload a kill left is failed', async () => {
    const { manager, library } = launchWithLibrary();
    addDraft(library, 'standalone', 'uploading');
    // Embedded drafts never write upload_status (AD33); this one does, to prove the check skips
    // a draft with a job whatever its columns say.
    addDraft(library, 'embedded', 'uploading');
    addJob(library, 'embedded', 'uploading');

    await manager.prepareLaunch();

    expect(library.get(`SELECT upload_status FROM drafts WHERE id = 'standalone'`)).toEqual({
      upload_status: null,
    });
    expect(library.get(`SELECT upload_status FROM drafts WHERE id = 'embedded'`)).toEqual({
      upload_status: 'uploading',
    });
    expect(library.get(`SELECT state FROM upload_jobs WHERE draft_id = 'embedded'`)).toEqual({
      state: 'uploading',
    });
  });

  it('assertNotUploading blocks while a job prepares, uploads or delivers, not while it waits', async () => {
    const { drafts, library } = launchWithLibrary();
    for (const state of ['preparing', 'uploading', 'delivering']) {
      addDraft(library, state, null);
      addJob(library, state, state);
      await expect(drafts.assertNotUploading(state)).rejects.toMatchObject({
        name: 'LibraryError',
        code: 'draft.locked',
      });
    }
    for (const state of ['queued', 'needs_credentials', 'failed']) {
      addDraft(library, state, null);
      addJob(library, state, state);
      await expect(drafts.assertNotUploading(state)).resolves.toBeUndefined();
    }
    // The Pulse app's own lock is unchanged.
    addDraft(library, 'standalone', 'uploading');
    await expect(drafts.assertNotUploading('standalone')).rejects.toThrow(/uploading/);
    addDraft(library, 'idle', null);
    await expect(drafts.assertNotUploading('idle')).resolves.toBeUndefined();
  });
});
