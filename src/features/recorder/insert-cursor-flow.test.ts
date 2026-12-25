import { afterAll, describe, expect, it, jest } from '@jest/globals';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The recorder's insert cursor following real inserts and deletes, as use-recorder keeps it, on the
// real migrations (node:sqlite behind the drizzle expo driver).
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
jest.mock('expo-file-system', () => jest.requireActual('@/test-support/expo-fs-node'));
jest.mock('@/utils/video', () => ({ generateThumbnailFile: async () => false }));
jest.mock('@/db/secure-token', () => ({ deleteSavedLink: async () => {} }));
jest.mock('expo-crypto', () => {
  let n = 0;
  return { randomUUID: () => `draft${++n}` };
});

/* eslint-disable import/first -- the mocks above must be registered before these load */
import { END, anchorFromRouteParam, anchorToRouteParam, type ClipAnchor } from '@/core/clip-anchor';
import { expoDb } from '@/db/client';
import { addSegment, createDraft, deleteSegment, segmentsForDraft } from '@/db/drafts';
import { env } from '@/test-support/expo-fs-node';
import { parseEdit, renderKey } from '@/utils/segment-window';
import { insertionPicker } from './insertion-picker';
import {
  anchorAtBoundary,
  boundaryOf,
  cursorAfterRemoval,
  cursorBeforeDelete,
} from './insert-point';
/* eslint-enable import/first */

const conn = expoDb as unknown as {
  getAllSync: <T>(sql: string, ...params: unknown[]) => T[];
  getFirstSync: <T>(sql: string, ...params: unknown[]) => T | null;
};
// A split checks that the original and the inserted recording can both be replayed.
const root = mkdtempSync(join(tmpdir(), 'pulse-insert-cursor-'));
env.docDir = root;
mkdirSync(join(root, 'drafts/x/segments'), { recursive: true });
afterAll(() => rmSync(root, { recursive: true, force: true }));
const clip = (id: string) => {
  const originalFilename = `drafts/x/segments/${id}.mp4`;
  writeFileSync(join(root, originalFilename), id);
  return { id, originalFilename, durationMs: 1 };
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
  for (const id of ['a', 'b', 'c']) await addSegment(draftId, clip(`${draftId}${id}`));
  return draftId;
}
const s = (draftId: string, id: string) => `${draftId}${id}`;

describe('the recorder’s insert cursor over real inserts', () => {
  // The recorder's cursor as use-recorder keeps it: moved off a clip the trash deletes, and kept
  // up to date with the draft's clips (`cursorAfterRemoval`, as its live query runs).
  function recorderCursor(draftId: string, start: ClipAnchor) {
    let cursor = start;
    let shown = ids(draftId);
    return {
      get: () => cursor,
      // As the trash does: the cursor moves off the clip first, then the clip goes.
      remove: async (id: string) => {
        cursor = cursorBeforeDelete(cursor, ids(draftId), id);
        await deleteSegment(id);
      },
      // The live query catching up with the draft.
      sync: () => {
        const now = ids(draftId);
        cursor = cursorAfterRemoval(cursor, shown, now);
        shown = now;
      },
    };
  }

  it.each([0, 1, 2, 3])('records at wheel boundary %i of a three-clip draft', async (index) => {
    const draft = await abc();
    const before = ids(draft);
    const beats = await segmentsForDraft(draft);
    beats[1].title = 'Crossing';
    const picker = insertionPicker(before, beats, END)!;
    expect(picker.config).toMatchObject({
      titles: ['Start', 'Before Crossing', 'Before Beat 3', 'End'],
      selectedIndex: 3,
    });
    const cursor =
      picker.selection({ index, revision: picker.config.revision, selectionId: 1 }, END) ?? END;
    const take = s(draft, 'take');
    await addSegment(draft, clip(take), () => cursor);
    expect(ids(draft)).toEqual([...before.slice(0, index), take, ...before.slice(index)]);
  });

  it('reflects a touch move, rejects an outdated clip order, and accepts rapid wheel selections', async () => {
    const draft = await abc();
    const rows = await segmentsForDraft(draft);
    const original = ids(draft);
    const order = [...original].reverse();
    const beforeDrop = insertionPicker(original, rows, END)!;
    const touch = anchorAtBoundary(1, order);
    const afterDrop = insertionPicker(order, rows, touch)!;
    expect(afterDrop.config.selectedIndex).toBe(1);
    expect(afterDrop.config.titles).toEqual(['Start', 'Before Beat 2', 'Before Beat 1', 'End']);
    expect(
      afterDrop.selection(
        { index: 0, revision: beforeDrop.config.revision, selectionId: 1 },
        touch,
      ),
    ).toBeNull();
    const event = (index: number) => ({
      index,
      revision: afterDrop.config.revision,
      selectionId: index + 2,
    });
    for (const index of [-1, 0.5, 4]) expect(afterDrop.selection(event(index), touch)).toBeNull();
    const first = afterDrop.selection(event(2), touch)!;
    expect(first).toEqual(anchorAtBoundary(2, order));
    expect(afterDrop.selection(event(1), first)).toEqual(touch);
    expect(insertionPicker([], [], END)).toBeNull();
  });

  it('keeps an exact editor point through the route and first load, then adds later takes before the right half', async () => {
    const d = await createDraft();
    const a = s(d, 'a');
    const right = s(d, 'right');
    await addSegment(d, { ...clip(a), durationMs: 4000 });
    const [original] = await segmentsForDraft(d);
    const exact: ClipAnchor = {
      before: a,
      split: { sourceMs: 1500, sourceKey: renderKey(original), rightId: right, offsetMs: 1500 },
    };
    const received = anchorFromRouteParam(anchorToRouteParam(exact));
    expect(cursorAfterRemoval(received, [], ids(d))).toEqual(exact);
    const cursor = recorderCursor(d, received);
    cursor.sync();
    expect(cursor.get()).toEqual(exact);

    const wheel = insertionPicker(ids(d), [original], received, received)!;
    expect(wheel.config.titles).toEqual(['Start', 'Editor position', 'End']);
    expect(wheel.config.selectedIndex).toBe(1);
    const select = (index: number, current: ClipAnchor) =>
      wheel.selection({ index, revision: wheel.config.revision, selectionId: index + 1 }, current);
    expect(select(1, received)).toBeNull();
    expect(select(2, received)).toEqual(END);
    expect(select(1, END)).toBe(received);
    expect(
      insertionPicker(ids(d), [{ ...original, originalFilename: 'replacement.mp4' }], received),
    ).toBeNull();
    expect(insertionPicker(ids(d), [original], END, received)?.config.revision).toBe(
      wheel.config.revision,
    );

    await addSegment(d, clip(s(d, 'x')), cursor.get);
    cursor.sync();
    expect(cursor.get()).toEqual({ before: right });
    await addSegment(d, clip(s(d, 'y')), cursor.get);
    cursor.sync();
    expect(ids(d)).toEqual([a, s(d, 'x'), s(d, 'y'), right]);
    const rows = await segmentsForDraft(d);
    expect(rows[0].originalFilename).toBe(original.originalFilename);
    expect(rows[3].originalFilename).toBe(original.originalFilename);
    const afterSplit = insertionPicker(ids(d), rows, cursor.get(), received)!;
    expect(afterSplit.config.titles).not.toContain('Editor position');
    expect(afterSplit.config.selectedIndex).toBe(3);
    expect(parseEdit(rows[0].editState)?.endMs).toBe(1500);
    expect(parseEdit(rows[3].editState)?.startMs).toBe(1500);
  });

  it('preserves an exact point in a saved screen-take row and rejects it if its original disappears', async () => {
    const d = await createDraft();
    const a = s(d, 'a');
    const b = s(d, 'b');
    await addSegment(d, { ...clip(a), durationMs: 4000 });
    await addSegment(d, clip(b));
    const [original] = await segmentsForDraft(d);
    const saved = {
      anchor: anchorToRouteParam({
        before: a,
        next: b,
        split: {
          sourceMs: 1500,
          sourceKey: renderKey(original),
          rightId: s(d, 'right'),
          offsetMs: 1500,
        },
      }),
    };
    const cursor = recorderCursor(d, anchorFromRouteParam(saved.anchor));
    await cursor.remove(a);
    cursor.sync();
    await expect(
      addSegment(d, clip(s(d, 'screen')), anchorFromRouteParam(saved.anchor)),
    ).rejects.toThrow('insertion point changed');
    expect(ids(d)).toEqual([b]);
  });

  it('a run of takes at the cursor stays in order, and a retake goes back in its place', async () => {
    const d = await abc();
    const cursor = recorderCursor(d, anchorAtBoundary(1, ids(d)));
    for (const id of ['x', 'y']) await addSegment(d, clip(s(d, id)), cursor.get);
    expect(ids(d)).toEqual(['a', 'x', 'y', 'b', 'c'].map((id) => s(d, id)));
    // Retake: the last take dragged to the trash, then recorded again.
    await cursor.remove(s(d, 'y'));
    await addSegment(d, clip(s(d, 'y2')), cursor.get);
    expect(ids(d)).toEqual(['a', 'x', 'y2', 'b', 'c'].map((id) => s(d, id)));
    // The clip after the cursor deleted (in the editor, say): the next take still goes there,
    // whether the cursor has caught up with the delete yet or not.
    await deleteSegment(s(d, 'b'));
    await addSegment(d, clip(s(d, 'w')), cursor.get);
    cursor.sync();
    await addSegment(d, clip(s(d, 'v')), cursor.get);
    expect(ids(d)).toEqual(['a', 'x', 'y2', 'w', 'v', 'c'].map((id) => s(d, id)));
    expect(cursor.get()).toEqual({ before: s(d, 'c') });
  });

  it('a cursor from the editor (through its route param) stays before its clip', async () => {
    const d = await abc();
    const param = anchorToRouteParam(anchorAtBoundary(1, ids(d)));
    const cursor = recorderCursor(d, anchorFromRouteParam(param));
    for (const id of ['x', 'y']) await addSegment(d, clip(s(d, id)), cursor.get);
    expect(cursor.get()).toEqual({ before: s(d, 'b'), next: s(d, 'c') });
    expect(ids(d)).toEqual(['a', 'x', 'y', 'b', 'c'].map((id) => s(d, id)));
  });

  it('a screen take lands where the cursor was at its tap, through its saved row', async () => {
    const d = await abc();
    const cursor = recorderCursor(d, anchorAtBoundary(1, ids(d)));
    // Record screen tapped: the take's row keeps the cursor as text (screen-capture.ts).
    const row = { anchor: anchorToRouteParam(cursor.get()) };
    // A camera take lands at the cursor during the screen take.
    await addSegment(d, clip(s(d, 'x')), cursor.get);
    // The screen take's import, after a kill even: the row's anchor, read back.
    await addSegment(d, clip(`${d}-screen-1700000000000`), anchorFromRouteParam(row.anchor));
    expect(ids(d)).toEqual([
      s(d, 'a'),
      s(d, 'x'),
      `${d}-screen-1700000000000`,
      s(d, 'b'),
      s(d, 'c'),
    ]);
    expect(cursor.get()).toEqual({ before: s(d, 'b'), next: s(d, 'c') });
  });

  it('a cursor whose clip went before the recorder loaded shows where the take lands', async () => {
    const d = await abc();
    // From the editor, between a and b; b is deleted before the recorder's first clips load.
    const cursor = recorderCursor(d, anchorAtBoundary(1, ids(d)));
    await deleteSegment(s(d, 'b'));
    const loaded = ids(d);
    expect(cursorAfterRemoval(cursor.get(), [], loaded)).toEqual(cursor.get()); // never saw b
    const shown = boundaryOf(cursor.get(), loaded);
    expect(shown).toBe(1); // before c, not at the end
    await addSegment(d, clip(s(d, 'x')), cursor.get);
    expect(ids(d).indexOf(s(d, 'x'))).toBe(shown);
  });

  it.each<[string, (d: string) => ClipAnchor, string[]]>([
    ['its clip there', (d) => ({ before: s(d, 'b'), next: s(d, 'c') }), []],
    ['its clip gone, next there', (d) => ({ before: s(d, 'b'), next: s(d, 'c') }), ['b']],
    ['both gone', (d) => ({ before: s(d, 'b'), next: s(d, 'c') }), ['b', 'c']],
    ['the last clip, gone', (d) => ({ before: s(d, 'c') }), ['c']],
    ['the end', () => ({ at: 'end' }), ['a']],
  ])('the cursor and the write agree: %s', async (_name, anchorOf, deleted) => {
    const d = await abc();
    const anchor = anchorOf(d);
    for (const id of deleted) await deleteSegment(s(d, id));
    const shown = boundaryOf(anchor, ids(d));
    await addSegment(d, clip(s(d, 'x')), anchor);
    expect(ids(d).indexOf(s(d, 'x'))).toBe(shown);
  });

  it('a screen take keeps its spot when the clip after it goes while it converts', async () => {
    const d = await abc();
    // Pinned at the tap between a and b.
    const row = { anchor: anchorToRouteParam(anchorAtBoundary(1, ids(d))) };
    await deleteSegment(s(d, 'b'));
    await addSegment(d, clip(`${d}-screen-1`), anchorFromRouteParam(row.anchor));
    expect(ids(d)).toEqual([s(d, 'a'), `${d}-screen-1`, s(d, 'c')]);
    // At the start, its clip gone: the new start.
    const atStart = { anchor: anchorToRouteParam(anchorAtBoundary(0, ids(d))) };
    await deleteSegment(s(d, 'a'));
    await addSegment(d, clip(`${d}-screen-2`), anchorFromRouteParam(atStart.anchor));
    expect(ids(d)[0]).toBe(`${d}-screen-2`);
  });
});
