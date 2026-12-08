import { beforeEach, describe, expect, it, jest } from '@jest/globals';
jest.mock('expo-sqlite', () => jest.requireActual('@/test-support/expo-sqlite-node'));

// The real queries against the real schema: an in-memory SQLite with every migration applied,
// behind drizzle's Expo driver. Only secure-store (the links' tokens) is a stand-in.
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
  sqlite.function('observe_pool_write', () => {
    mockWrites.push('row');
    return null;
  });
  sqlite.exec(`CREATE TEMP TRIGGER observe_insert AFTER INSERT ON upload_destinations BEGIN SELECT observe_pool_write(); END;
    CREATE TEMP TRIGGER observe_update AFTER UPDATE ON upload_destinations BEGIN SELECT observe_pool_write(); END;`);
  const db = drizzle(conn as never);
  return { db, sqlite };
});
const mockTokens = new Map<string, string>();
/** Every token write and row write, in order, to check which lands first. */
const mockWrites: string[] = [];
/** Set to make the next write of a token (not a clear) fail, as a full or locked keychain would. */
const mockFailure = { nextTokenWrite: false };
jest.mock('./secure-token', () => ({
  getDestinationToken: async (id: string) => mockTokens.get(id) ?? null,
  setDestinationToken: async (id: string, token: string | null) => {
    if (token === null) {
      mockWrites.push('token:clear');
      mockTokens.delete(id);
      return;
    }
    if (mockFailure.nextTokenWrite) {
      mockFailure.nextTokenWrite = false;
      throw new Error('secure-store write failed');
    }
    mockWrites.push(`token:${token}`);
    mockTokens.set(id, token);
  },
  deleteDestinationToken: async (id: string) => {
    mockTokens.delete(id);
  },
}));
let mockUuid = 0;
jest.mock('expo-crypto', () => ({ randomUUID: () => `id-${++mockUuid}` }));

/* eslint-disable import/first -- the mocks above must be registered before these load */
import type { DatabaseSync } from 'node:sqlite';

import * as client from './client';
import {
  addDestination,
  claimPublishDestination,
  deleteDestination,
  deleteDestinationIfExpired,
  destinationsQuery,
  getDestination,
  hasNativeReturnForPlace,
  placeHoldsLink,
} from './destinations';
/* eslint-enable import/first */

const sqlite = (client as unknown as { sqlite: DatabaseSync }).sqlite;
const SERVER = 'https://vault.example.test/pulsevault';

const upload = (artifactId: string, over: Record<string, unknown> = {}) => ({
  server: SERVER,
  token: `token-${artifactId}`,
  artifactId,
  ...over,
});
const place = (ref: string, over: Record<string, unknown> = {}) => ({
  ref,
  label: `Label ${ref}`,
  app: 'TimeHuddle',
  returnUrl: `https://host.test/${ref}`,
  ...over,
});

/** The pool's ids in its own order (newest first). */
const order = async () => (await destinationsQuery).map((row) => row.id);
const setCreatedAt = (id: string, createdAt: number) =>
  sqlite.prepare('UPDATE upload_destinations SET created_at = ? WHERE id = ?').run(createdAt, id);
/** A draft recorded for `ref` on SERVER, uploading or uploaded under `artifactId` if given. */
const insertDraft = (id: string, ref: string, status: string | null, artifactId?: string) =>
  sqlite
    .prepare(
      `INSERT INTO drafts (id, context_server, context_ref, upload_status, upload_artifact_id) VALUES (?, ?, ?, ?, ?)`,
    )
    .run(id, SERVER, ref, status, artifactId ?? null);

beforeEach(() => {
  sqlite.exec('DELETE FROM segments; DELETE FROM upload_destinations; DELETE FROM drafts;');
  mockTokens.clear();
  mockWrites.length = 0;
  mockFailure.nextTokenWrite = false;
});

describe('claiming a paired publish', () => {
  it('leaves both a replacement link and a cancelled draft alone', async () => {
    const original = { ...upload('original'), ref: 'place' };
    const changed = { ...upload('changed'), ref: 'place' };
    insertDraft('d', 'place', 'uploading', 'preparation');
    const id = await addDestination(original, place('place'));
    await addDestination(changed, place('place'));
    expect(await claimPublishDestination('d', 'preparation', id, original)).toBe(false);
    expect(await getDestination(id)).toMatchObject(changed);
    expect(await claimPublishDestination('d', 'cancelled-preparation', id, changed)).toBe(false);
    expect(await getDestination(id)).toMatchObject(changed);
    expect(
      sqlite.prepare('SELECT upload_artifact_id FROM drafts WHERE id=?').get('d'),
    ).toMatchObject({ upload_artifact_id: 'preparation' });
  });
});

describe('a plain link’s destination', () => {
  it('is stored with no place', async () => {
    const id = await addDestination(upload('art-1'));

    expect(await destinationsQuery).toMatchObject([
      {
        id,
        server: SERVER,
        artifactId: 'art-1',
        ref: null,
        label: null,
        app: null,
        returnUrl: null,
      },
    ]);
    expect(await getDestination(id)).toEqual({
      ...upload('art-1'),
      ref: null,
      app: null,
      returnUrl: null,
    });
  });

  it('the same link again refreshes its row’s token instead of adding one', async () => {
    const id = await addDestination(upload('art-1', { token: 'first' }));
    const again = await addDestination(upload('art-1', { token: 'second' }));

    expect(again).toBe(id);
    expect(await order()).toEqual([id]);
    expect(mockTokens.get(id)).toBe('second');
  });

  it('deleting says whether this call removed it, and drops its token', async () => {
    const id = await addDestination(upload('art-1'));

    expect(await deleteDestination(id)).toBe(true);
    expect(await deleteDestination(id)).toBe(false);
    expect(mockTokens.has(id)).toBe(false);
  });

  it('the expiry sweep removes it only if its stored token still reads as expired', async () => {
    const id = await addDestination(upload('art-1', { token: 'fresh' }));

    expect(await deleteDestinationIfExpired(id, (token) => token === 'stale')).toBe(false);
    expect(await order()).toEqual([id]);
    expect(await deleteDestinationIfExpired(id, (token) => token === 'fresh')).toBe(true);
    expect(await order()).toEqual([]);
    expect(mockTokens.has(id)).toBe(false);
  });
});

describe('a place’s destination', () => {
  it('is stored with the link’s upload and hints', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));

    expect(await destinationsQuery).toMatchObject([
      {
        id,
        server: SERVER,
        artifactId: 'art-1',
        ref: 'r1',
        label: 'Label r1',
        app: 'TimeHuddle',
        returnUrl: 'https://host.test/r1',
      },
    ]);
    expect(mockTokens.get(id)).toBe('token-art-1');
  });

  it('a newer link for the place replaces the older one’s upload, token and hints in its row', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    const again = await addDestination(
      upload('art-2'),
      place('r1', { label: 'Renamed', returnUrl: null }),
    );

    expect(again).toBe(id);
    expect(await destinationsQuery).toMatchObject([
      { id, artifactId: 'art-2', label: 'Renamed', returnUrl: null },
    ]);
    // Read as one link: its upload, its token and its way back.
    expect(await getDestination(id)).toEqual({
      ...upload('art-2'),
      ref: 'r1',
      app: 'TimeHuddle',
      returnUrl: null,
    });
  });

  it('registers an accepted renewal on the existing project before the recorder opens', async () => {
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42';
    insertDraft('mine', 'r1', null);
    sqlite.exec(
      "INSERT INTO segments (id,draft_id,sort_order,original_filename,duration_ms) VALUES ('clip','mine',0,'c.mp4',1)",
    );
    mockFailure.nextTokenWrite = true;
    await expect(
      addDestination(upload('rejected'), place('r1', { nativeReturnUrl })),
    ).rejects.toThrow();
    const registration = () =>
      sqlite.prepare("SELECT native_return_url FROM drafts WHERE id = 'mine'").get();
    expect(registration()).toEqual({ native_return_url: null });
    await addDestination(upload('fresh'), place('r1', { nativeReturnUrl }));
    expect(registration()).toEqual({ native_return_url: nativeReturnUrl });
    expect(sqlite.prepare('SELECT native_return_url FROM upload_destinations').get()).toEqual({
      native_return_url: null,
    });
  });

  it('leaves a failed registration retryable with the same link', async () => {
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42';
    sqlite.exec(`CREATE TEMP TRIGGER fail_registration BEFORE UPDATE OF native_return_url ON upload_destinations
      BEGIN SELECT raise(ABORT, 'storage unavailable'); END`);
    const destination = upload('art');
    const registration = place('r1', { nativeReturnUrl });
    try {
      await expect(addDestination(destination, registration)).rejects.toThrow();
      expect(await placeHoldsLink(destination, 'r1')).toBe(false);
    } finally {
      sqlite.exec('DROP TRIGGER fail_registration');
    }
    await addDestination(destination, registration);
    expect(await placeHoldsLink(destination, 'r1')).toBe(true);
  });

  it('registers a return approved later for the very link the place already holds', async () => {
    // Paired without a return (or before Pulse read callbacks), then opened again with one and
    // approved: the same link, accepted again, takes over its own row and registers the return.
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42';
    const destination = upload('art');
    const id = await addDestination(destination, place('r1'));
    expect(await placeHoldsLink(destination, 'r1')).toBe(true);
    expect(await hasNativeReturnForPlace(SERVER, 'r1')).toBe(false);

    expect(await addDestination(destination, place('r1', { nativeReturnUrl }))).toBe(id);
    expect(await placeHoldsLink(destination, 'r1')).toBe(true);
    expect(await hasNativeReturnForPlace(SERVER, 'r1')).toBe(true);
  });

  it('holds the first registered callback while the upload link is renewed before recording', async () => {
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42?team=one';
    const id = await addDestination(upload('art-1'), place('r1', { nativeReturnUrl }));
    await addDestination(upload('art-2'), place('r1'));
    await addDestination(
      upload('art-3'),
      place('r1', { nativeReturnUrl: 'timehuddle://open/app/tickets/other' }),
    );
    expect(
      sqlite
        .prepare('SELECT artifact_id, native_return_url FROM upload_destinations WHERE id = ?')
        .get(id),
    ).toEqual({
      artifact_id: 'art-3',
      native_return_url: nativeReturnUrl,
    });
    const qr = await addDestination(upload('qr'), place('other'));
    expect(
      sqlite.prepare('SELECT native_return_url FROM upload_destinations WHERE id = ?').get(qr),
    ).toEqual({ native_return_url: null });
  });

  it('is one row per ref, and per server', async () => {
    const a = await addDestination(upload('art-1'), place('r1'));
    const b = await addDestination(upload('art-2'), place('r2'));
    const c = await addDestination(upload('art-3', { server: 'https://other.test' }), place('r1'));

    expect(new Set([a, b, c]).size).toBe(3);
    expect((await order()).length).toBe(3);
  });

  it('is the same place only when ref and server are equal exactly (PROTOCOL.md §5.6)', async () => {
    const cp = String.fromCodePoint;
    const rows = [
      await addDestination(upload('art-1'), place('Ticket:42')),
      // No case folding, and no Unicode normalization: "é" in one code point or in two.
      await addDestination(upload('art-2'), place('ticket:42')),
      await addDestination(upload('art-3'), place(cp(0xe9))),
      await addDestination(upload('art-4'), place(`e${cp(0x301)}`)),
      // Nor of the server: its case, its port and its path are compared as written.
      await addDestination(upload('art-5', { server: SERVER.toUpperCase() }), place('Ticket:42')),
      await addDestination(
        upload('art-6', { server: SERVER.replace('.test', '.test:443') }),
        place('Ticket:42'),
      ),
    ];
    expect(new Set(rows).size).toBe(6);
    // The same ref on the same server is the one row.
    expect(await addDestination(upload('art-7'), place('Ticket:42'))).toBe(rows[0]);
  });

  it('moves to the front of the pool when its place gets a newer link', async () => {
    const old = await addDestination(upload('art-1'), place('old'));
    const plain = await addDestination(upload('art-2'));
    setCreatedAt(old, 100);
    setCreatedAt(plain, 200);
    expect(await order()).toEqual([plain, old]);

    await addDestination(upload('art-3'), place('old'));
    expect(await order()).toEqual([old, plain]);
  });

  it('is left alone by a link that doesn’t take over from the one it holds', async () => {
    const id = await addDestination(upload('art-2'), place('r1', { label: 'Newer' }));
    const asked: (string | null)[] = [];
    const older = (stored: string | null) => {
      asked.push(stored);
      return false;
    };

    // An older link for the place opened late, or one its server hasn't accepted: the place
    // keeps the link it holds, whole.
    expect(await addDestination(upload('art-1'), place('r1', { label: 'Older' }), older)).toBe(id);

    expect(asked).toEqual(['token-art-2']);
    expect(await destinationsQuery).toMatchObject([{ id, artifactId: 'art-2', label: 'Newer' }]);
    expect(mockTokens.get(id)).toBe('token-art-2');
  });

  it('registers an approved callback from an older link without replacing the newer upload', async () => {
    // The place holds a newer upload-only link; an older one, still accepted by its server, is
    // opened with a native return and approved. The place keeps the newer link, whole, and the
    // callback registers: Back to TimeHuddle appears after delivery.
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42';
    const newer = upload('art-2');
    const id = await addDestination(newer, place('r1', { label: 'Newer' }));
    const older = () => false;

    expect(
      await addDestination(
        upload('art-1'),
        place('r1', { label: 'Older', nativeReturnUrl }),
        older,
      ),
    ).toBe(id);
    expect(await hasNativeReturnForPlace(SERVER, 'r1')).toBe(true);
    expect(await destinationsQuery).toMatchObject([{ id, artifactId: 'art-2', label: 'Newer' }]);
    expect(await placeHoldsLink(newer, 'r1')).toBe(true);

    // Renewal never changes the first registration, from an older link either.
    await addDestination(
      upload('art-0'),
      place('r1', { nativeReturnUrl: 'timehuddle://open/app/tickets/other' }),
      older,
    );
    expect(
      sqlite.prepare('SELECT native_return_url FROM upload_destinations WHERE id = ?').get(id),
    ).toEqual({ native_return_url: nativeReturnUrl });
  });

  it('binds an older link’s approved callback to the open project, keeping one it has', async () => {
    const nativeReturnUrl = 'timehuddle://open/app/tickets/42';
    insertDraft('mine', 'r1', null);
    sqlite.exec(
      "INSERT INTO segments (id,draft_id,sort_order,original_filename,duration_ms) VALUES ('clip','mine',0,'c.mp4',1)",
    );
    const id = await addDestination(upload('art-2'), place('r1'));
    const registration = () =>
      sqlite.prepare("SELECT native_return_url FROM drafts WHERE id = 'mine'").get();

    await addDestination(upload('art-1'), place('r1', { nativeReturnUrl }), () => false);
    expect(registration()).toEqual({ native_return_url: nativeReturnUrl });
    expect(mockTokens.get(id)).toBe('token-art-2');

    await addDestination(
      upload('art-0'),
      place('r1', { nativeReturnUrl: 'timehuddle://open/app/tickets/other' }),
      () => false,
    );
    expect(registration()).toEqual({ native_return_url: nativeReturnUrl });
  });

  it('a failed registration from an older link leaves the newer link’s token in place', async () => {
    const id = await addDestination(upload('art-2'), place('r1'));
    sqlite.exec(`CREATE TEMP TRIGGER fail_registration BEFORE UPDATE OF native_return_url ON upload_destinations
      BEGIN SELECT raise(ABORT, 'storage unavailable'); END`);
    try {
      await expect(
        addDestination(
          upload('art-1'),
          place('r1', { nativeReturnUrl: 'timehuddle://open/app/tickets/42' }),
          () => false,
        ),
      ).rejects.toThrow();
    } finally {
      sqlite.exec('DROP TRIGGER fail_registration');
    }
    expect(mockTokens.get(id)).toBe('token-art-2');
    expect(await hasNativeReturnForPlace(SERVER, 'r1')).toBe(false);
  });

  it('takes any link when it holds no token to compare with, and a first link always', async () => {
    const asked: (string | null)[] = [];
    const never = (stored: string | null) => {
      asked.push(stored);
      return stored === null;
    };
    const id = await addDestination(upload('art-1'), place('r1'), never);
    expect(asked).toEqual([]);

    mockTokens.delete(id);
    await addDestination(upload('art-2'), place('r1'), never);
    expect(asked).toEqual([null]);
    expect(await getDestination(id)).toMatchObject(upload('art-2'));
  });

  it('clears the old token before the row takes the new upload, and writes the new token last', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    expect(mockWrites).toEqual(['row', 'token:token-art-1']);
    mockWrites.length = 0;

    await addDestination(upload('art-2'), place('r1'));
    expect(mockWrites).toEqual(['token:clear', 'row', 'token:token-art-2']);
    expect(await getDestination(id)).toMatchObject(upload('art-2'));
  });

  it('stopped before its token is written, never holds a new upload with the old token', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));

    mockFailure.nextTokenWrite = true;
    await expect(addDestination(upload('art-2'), place('r1'))).rejects.toThrow();

    // The row has the new upload and no token: it isn't offered until the link is opened again.
    expect(await getDestination(id)).toMatchObject({ ...upload('art-2'), token: null });

    // Opening the link again completes it, whatever `takesOver` would say of a stored token.
    await addDestination(upload('art-2'), place('r1'), (stored) => stored === null);
    expect(await getDestination(id)).toMatchObject(upload('art-2'));

    // The same for a place's first link: a row, then its token.
    mockFailure.nextTokenWrite = true;
    await expect(addDestination(upload('art-9'), place('r9'))).rejects.toThrow();
    const [first] = (await destinationsQuery).filter((row) => row.ref === 'r9');
    expect(await getDestination(first.id)).toMatchObject({ ...upload('art-9'), token: null });
  });

  it('takes the place of the same upload paired as a plain link before an upgrade', async () => {
    // What the released app stored for this link: no place.
    const before = await addDestination(upload('art-1'));
    const other = await addDestination(upload('art-other'));

    const id = await addDestination(upload('art-1'), place('r1'));

    expect((await order()).sort()).toEqual([id, other].sort());
    expect(mockTokens.has(before)).toBe(false);
    expect(mockTokens.get(id)).toBe('token-art-1');
  });

  it('is left as it is by a plain link for the same upload', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    mockWrites.length = 0;

    // The same upload id with a token Pulse can't read a place from (opaque, or altered): it was
    // never accepted, so it neither replaces the place's token nor becomes a second row.
    expect(await addDestination(upload('art-1', { token: 'opaque' }))).toBe(id);

    expect(mockWrites).toEqual([]);
    expect(await destinationsQuery).toMatchObject([{ id, artifactId: 'art-1', ref: 'r1' }]);
    expect(mockTokens.get(id)).toBe('token-art-1');
  });

  it('holds a link only as that very link: the same upload and the same token', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    expect(await placeHoldsLink(upload('art-1'), 'r1')).toBe(true);
    // Another upload, another token, another place or another server is another link.
    expect(await placeHoldsLink(upload('art-2'), 'r1')).toBe(false);
    expect(await placeHoldsLink(upload('art-1', { token: 'changed' }), 'r1')).toBe(false);
    expect(await placeHoldsLink(upload('art-1'), 'r2')).toBe(false);
    expect(await placeHoldsLink(upload('art-1', { server: `${SERVER}/` }), 'r1')).toBe(false);
    // A row cut short between its two writes holds nothing; nor does a place once claimed.
    mockTokens.delete(id);
    expect(await placeHoldsLink(upload('art-1'), 'r1')).toBe(false);
    expect(await placeHoldsLink(upload('art-1', { token: null }), 'r1')).toBe(false);
    await deleteDestination(id);
    expect(await placeHoldsLink(upload('art-1'), 'r1')).toBe(false);
  });

  it('is read in turn with a pairing, never between its writes', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));

    // A newer link replaces the place's link while the upload screen reads it: the read is the
    // whole of one link or the other, never the old upload id with the new token.
    const pairing = addDestination(upload('art-2'), place('r1'));
    const read = getDestination(id);

    expect(await read).toMatchObject(upload('art-2'));
    await pairing;
  });

  it('is spent by an upload’s claim only while it still holds the link that upload read', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    const read = await getDestination(id);

    // A newer link replaced it after the read: the claim leaves it for the next upload.
    await addDestination(upload('art-2'), place('r1'));
    expect(await deleteDestination(id, read!)).toBe(false);
    expect(await getDestination(id)).toMatchObject(upload('art-2'));

    // The link it holds is spent, once.
    expect(await deleteDestination(id, upload('art-2'))).toBe(true);
    expect(await deleteDestination(id, upload('art-2'))).toBe(false);
    expect(mockTokens.has(id)).toBe(false);
  });

  it('removed by the person while a newer link replaces it, is removed after that link, whole', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));

    // The person removes the place while its newer link is being written: the removal waits its
    // turn, so the pairing never writes a token for a row that is gone.
    const pairing = addDestination(upload('art-2'), place('r1'));
    const removed = deleteDestination(id);
    await pairing;

    expect(await removed).toBe(true);
    expect(await order()).toEqual([]);
    expect(mockTokens.has(id)).toBe(false);
  });

  it('is used up by a claim like any other, and the place’s next link makes a new row', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    // A draft claims it: the upload is running under art-1, and the row is gone.
    insertDraft('d1', 'r1', 'uploading', 'art-1');
    expect(await deleteDestination(id)).toBe(true);
    expect(mockTokens.has(id)).toBe(false);

    // A link for the same place while that upload runs is a fresh row, for the next draft.
    const next = await addDestination(upload('art-2'), place('r1'));
    expect(next).not.toBe(id);
    expect(await destinationsQuery).toMatchObject([{ id: next, artifactId: 'art-2', ref: 'r1' }]);
    expect(await getDestination(next)).toMatchObject(upload('art-2'));
  });

  it('expired, stays while a draft recorded for it is unsent, keeping its token', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    const expired = () => true;

    insertDraft('unsent', 'r1', null);
    expect(await deleteDestinationIfExpired(id, expired)).toBe(false);
    expect(await order()).toEqual([id]);
    expect(mockTokens.get(id)).toBe('token-art-1');

    // Once that draft is uploaded (or deleted), nothing needs the row.
    sqlite.exec(`UPDATE drafts SET upload_status = 'uploaded'`);
    expect(await deleteDestinationIfExpired(id, expired)).toBe(true);
    expect(await order()).toEqual([]);
  });

  it('expired, with a draft for another place only, is swept', async () => {
    const id = await addDestination(upload('art-1'), place('r1'));
    insertDraft('other', 'r2', null);

    expect(await deleteDestinationIfExpired(id, () => true)).toBe(true);
  });
});
