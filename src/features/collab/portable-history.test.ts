import { expect, it } from '@jest/globals';

import type { AddedStep, Step } from '@/core/types/editor-history';
import type { HistoryOwners, PersistedHistory } from '@/db/persisted-history';
import type { Segment } from '@/db/schema';
import {
  decodePortableHistory,
  encodePortableHistory,
  portableDeletion,
  portableHistoryEntries,
  portableHistorySource,
} from './portable-history';

const draftId = 'owner-draft';
const checkpoint = JSON.stringify([
  null,
  [
    {
      id: 'first',
      originalFilename: 'private-checkpoint',
      editedFilename: null,
      editState: null,
      captionEdit: null,
    },
  ],
]);
const owners: HistoryOwners = {
  clips: new Map([
    ['a', draftId],
    ['b', draftId],
  ]),
  takes: new Map(),
};
const asset = (id: string, ext = 'mp4') => id.repeat(64) + '.' + ext;
const source = (id: string) => 'drafts/' + draftId + '/segments/' + id + '.mp4';
const files = new Map([
  [source('a'), asset('a')],
  [source('b'), asset('b')],
]);
const words = [{ text: 'Café 🎬', t0: 0, t1: 30, start: true }];
const caption = (file: string) => JSON.stringify({ file, words });
const edit = JSON.stringify({
  speed: 2,
  rotation: 0,
  startMs: 0,
  endMs: 1000,
  undo: ['private-settings'],
});
const row = (id: string): Segment => ({
  id,
  draftId,
  order: 1,
  addedAt: 123,
  label: '7',
  title: 'Interview',
  originalFilename: source(id),
  durationMs: 1000,
  editedFilename: null,
  editedDurationMs: 500,
  editState: edit,
  thumbnail: 'drafts/owner-draft/segments/private-cover.jpg',
  captionEdit: caption(source(id)),
});
const take = (id: string) => ({
  draftId,
  order: ['first', id, 'last'],
  rows: [row(id)],
  transcripts: [
    {
      segmentId: id,
      model: 'tiny.en',
      file: source(id),
      status: 'done' as const,
      words: JSON.stringify(words),
      createdAt: 10,
    },
  ],
});
const deletion = (id = 'a', receipt = 'delete-a'): AddedStep => ({
  kind: 'added',
  ids: [],
  taken: null,
  splits: [{ rightId: receipt, fullyRemoved: true, appliedIds: [], before: take(id) }],
});
const added = (): AddedStep => ({
  kind: 'added',
  ids: ['a'],
  taken: null,
  batchKey: 'private-key',
});
const redo = (): AddedStep => ({ kind: 'added', ids: ['b'], taken: take('b') });
const state = (value: string | null): Step => ({
  kind: 'state',
  snapshot: {
    order: ['a'],
    edits: { a: value },
    captions: { a: caption(source('a')) },
    captionY: null,
  },
});
const saved = (past: Step[], future: Step[] = []): PersistedHistory => ({
  version: 1,
  checkpoint,
  past,
  future,
});
const prepare = (past: Step[], future: Step[] = []) =>
  portableHistorySource(JSON.stringify(saved(past, future)), draftId, checkpoint, owners)!;
const archive = () =>
  encodePortableHistory(
    prepare([added(), state(null), state(edit), deletion()], [redo()]).history,
    files,
  );

it('publishes both stacks without local paths, credentials, batch state or nested legacy snapshots', () => {
  const { paths } = prepare([added(), state(null), state(edit), deletion()], [redo()]);
  expect(paths).toEqual(new Set(files.keys()));
  const raw = archive();
  expect(raw).not.toMatch(/private|drafts\/|owner-draft|checkpoint|batchKey/);
  const decoded = decodePortableHistory(raw);
  expect(decoded.past).toHaveLength(4);
  expect(decoded.future).toHaveLength(1);
  expect(new Set(decoded.assets)).toEqual(new Set(files.values()));
  const receipt = portableDeletion(decoded, 'delete-a')!;
  expect(receipt.before.rows[0]).toMatchObject({
    id: 'a',
    draftId: 'shared',
    originalFilename: asset('a'),
    captionEdit: caption(asset('a')),
    thumbnail: null,
  });
  expect(receipt.before.transcripts[0].file).toBe(asset('a'));
  expect(JSON.parse(receipt.before.rows[0].editState!)).toMatchObject({ speed: 2 });
  const names = new Map([['first', 'Opening']]);
  expect(portableHistoryEntries(decoded, names)).toMatchObject([
    { id: 'past-3', title: 'Delete beat', detail: 'Interview', receiptId: 'delete-a' },
    { id: 'past-2', title: 'Edit timeline' },
    { id: 'past-1', title: 'Change speed', beatId: 'a' },
    { id: 'past-0', title: 'Add beat', beatId: 'a' },
    { id: 'future-0', title: 'Redo · Add beat', beatId: 'b' },
  ]);
  expect(portableDeletion(decoded, 'delete-a')).toBe(receipt);
});

it('offers only the latest standalone deletion and never offers actions on Redo or a live beat', () => {
  const restored = prepare([added(), deletion(), added(), deletion('a', 'newer')]);
  const decoded = decodePortableHistory(encodePortableHistory(restored.history, files));
  expect(portableDeletion(decoded, 'delete-a')).toBeUndefined();
  expect(portableDeletion(decoded, 'newer')).toBeDefined();
  const entries = portableHistoryEntries(decoded, new Map());
  expect(entries.filter((e) => e.receiptId)).toMatchObject([{ receiptId: 'newer' }]);
  expect(entries[1].title).toBe('Restore beat');
  expect(portableHistoryEntries(decoded, new Map([['a', 'Back']])).some((e) => e.receiptId)).toBe(
    false,
  );
  const removed = deletion();
  removed.taken = { draftId, order: ['a'], rows: [], transcripts: [], replaced: [row('a')] };
  const future = decodePortableHistory(
    encodePortableHistory(prepare([], [removed]).history, files),
  );
  expect(portableDeletion(future, 'delete-a')).toBeUndefined();
  expect(portableHistoryEntries(future, new Map())[0]).not.toHaveProperty('receiptId');
});

it('keeps narration text after audio deletion and validates all associated live take sources', () => {
  const filename = 'drafts/owner-draft/voiceovers/narration.caf';
  const narration: Step = {
    kind: 'narrationCaption',
    takeId: 'mic',
    before: null,
    after: caption(filename),
  };
  const archived = prepare([narration]);
  expect(archived.paths.size).toBe(0);
  const decoded = decodePortableHistory(encodePortableHistory(archived.history, new Map()));
  expect(decoded.past[0]).toMatchObject({ takeId: 'mic', after: caption('') });
  const live = portableHistorySource(JSON.stringify(saved([narration])), draftId, checkpoint, {
    ...owners,
    takes: new Map([['mic', { draftId, filename }]]),
  })!;
  expect(live.paths).toEqual(new Set([filename]));
  const raw = encodePortableHistory(live.history, new Map([[filename, asset('e', 'caf')]]));
  expect(decodePortableHistory(raw).past[0]).toMatchObject({ after: caption(asset('e', 'caf')) });
});

it('keeps a baked mute with its media but strips opaque legacy settings and stabilization origin', () => {
  const step = deletion();
  const clip = step.splits![0].before.rows[0];
  clip.editedFilename = source('b');
  clip.editState = JSON.stringify({ bakedAudioMuted: true, prior: 'private-baked' });
  clip.captionEdit = caption(source('b'));
  clip.stabilizationSource = source('a');
  clip.stabilization = JSON.stringify({
    schemaVersion: 1,
    algorithm: { name: 'point', version: 10 },
    originBeatId: 'private-beat',
    originDraftId: 'private-draft',
  });
  const raw = encodePortableHistory(prepare([step]).history, files);
  expect(raw).not.toMatch(/private|drafts\//);
  const restored = portableDeletion(decodePortableHistory(raw), 'delete-a')!;
  expect(JSON.parse(restored.before.rows[0].editState!)).toEqual({
    bakedAudioMuted: true,
    prior: null,
  });
  expect(restored.before.rows[0].stabilizationSource).toBe(asset('a'));
});

it('refuses mismatched checkpoints, foreign clip ownership and missing or invalid assets', () => {
  expect(portableHistorySource(null, draftId, checkpoint, owners)).toBeUndefined();
  const raw = JSON.stringify(saved([deletion()]));
  expect(() => portableHistorySource(raw, draftId, 'stale', owners)).toThrow(/history/);
  expect(() =>
    portableHistorySource(raw, draftId, checkpoint, {
      ...owners,
      clips: new Map([['a', 'other']]),
    }),
  ).toThrow(/history/);
  expect(() => encodePortableHistory(prepare([deletion()]).history, new Map())).toThrow(/history/);
  expect(() =>
    encodePortableHistory(prepare([deletion()]).history, new Map([[source('a'), 'not-an-asset']])),
  ).toThrow(/history/);
});

it.each([
  'drafts/other/segments/a.mp4',
  'drafts/owner-draft/private.json',
  'drafts/owner-draft/segments/%2e%2e/other.mp4',
  'drafts/owner-draft/voiceovers/a.caf',
])('rejects an out-of-scope original before staging %s', (path) => {
  const step = deletion();
  const clip = step.splits![0].before.rows[0];
  clip.originalFilename = path;
  clip.captionEdit = caption(path);
  expect(() => prepare([step])).toThrow(/history/);
});

it.each([
  ['foreign clip', { draftId: 'other' }],
  ['unsafe path', { originalFilename: 'drafts/other/segments/file.mp4' }],
  ['invalid asset', { originalFilename: asset('a') + '/x' }],
  ['untrusted cover', { thumbnail: 'drafts/other/segments/cover.jpg' }],
  ['opaque edit', { editState: edit }],
  [
    'nested caption fields',
    { captionEdit: JSON.stringify({ file: asset('a'), words, token: 'secret' }) },
  ],
  ['wrong caption source', { captionEdit: caption(asset('f')) }],
  [
    'hidden spotlight fields',
    {
      callouts: JSON.stringify([
        { id: 's', type: 'arrow', x: 0, y: 0, startMs: 0, endMs: 50, token: 'secret' },
      ]),
    },
  ],
])('rejects forged %s in a peer archive', (_, fields) => {
  const raw = JSON.parse(archive());
  Object.assign(raw.past[3].splits[0].before.rows[0], fields);
  expect(() => decodePortableHistory(JSON.stringify(raw))).toThrow(/history/);
});

it('rejects an injected checkpoint, duplicate receipts and malformed transcripts', () => {
  const data = JSON.parse(archive());
  expect(() => decodePortableHistory(JSON.stringify({ ...data, checkpoint: 'private' }))).toThrow(
    /history/,
  );
  expect(() =>
    decodePortableHistory(JSON.stringify({ ...data, past: [...data.past, data.past[3]] })),
  ).toThrow(/history/);
  data.past[3].splits[0].before.transcripts[0].words = JSON.stringify([
    { ...words[0], path: 'private' },
  ]);
  expect(() => decodePortableHistory(JSON.stringify(data))).toThrow(/history/);
});

it('uses only the verified cut to label the latest state and stages every earlier caption source', () => {
  const fixture = saved([state(null)], [state(edit)]);
  fixture.checkpoint = JSON.stringify([
    null,
    [
      {
        id: 'a',
        order: 0,
        originalFilename: source('a'),
        editedFilename: null,
        editState: edit,
        captionEdit: caption(source('a')),
        ignored: 'private-opaque',
      },
    ],
  ]);
  const future = fixture.future[0];
  if (future.kind !== 'state') throw new Error('fixture');
  future.snapshot.captions.a = caption(source('b'));
  const { history, paths } = portableHistorySource(
    JSON.stringify(fixture),
    draftId,
    fixture.checkpoint,
    owners,
  )!;
  expect(paths).toEqual(new Set(files.keys()));
  const raw = encodePortableHistory(history, files);
  expect(raw).not.toMatch(/drafts\/|owner-draft|private|originalFilename/);
  const decoded = decodePortableHistory(raw);
  expect(new Set(decoded.assets)).toEqual(new Set([...paths].map((path) => files.get(path))));
  expect(portableHistoryEntries(decoded, new Map([['a', 'Opening']]))).toMatchObject([
    { title: 'Change speed', beatId: 'a', detail: 'Opening' },
    { title: 'Redo · Edit captions', beatId: 'a', detail: 'Opening' },
  ]);
  const forged = JSON.parse(raw);
  forged.current.edits.a = edit;
  expect(() => decodePortableHistory(JSON.stringify(forged))).toThrow(/history/);
});

it('remaps dormant row, receipt and nested snapshot IDs without exposing local filenames', () => {
  const history = prepare([added(), state(null), deletion()]).history;
  const raw = encodePortableHistory(history, files, {
    clip: (id) => 'wire-' + id,
    take: (id) => 'take-' + id,
  });
  const decoded = decodePortableHistory(raw);
  expect(decoded.past[1]).toMatchObject({
    snapshot: { order: ['wire-a'], captions: { 'wire-a': caption(asset('a')) } },
  });
  expect(portableDeletion(decoded, 'wire-delete-a')!.before).toMatchObject({
    rows: [{ id: 'wire-a', draftId: 'shared' }],
    transcripts: [{ segmentId: 'wire-a' }],
  });
});

it('includes original photos, edited media and stabilized input once per canonical asset', () => {
  const step = deletion();
  const clip = step.splits![0].before.rows[0];
  const photo = 'drafts/owner-draft/segments/photo.heic';
  clip.stillImage = photo;
  clip.stabilizationSource = source('b');
  clip.stabilization = JSON.stringify({
    schemaVersion: 1,
    algorithm: { name: 'stable', version: 10 },
  });
  const { history, paths } = prepare([step]);
  const staged = new Map([
    [source('a'), asset('a')],
    [source('b'), asset('a')],
    [photo, asset('c', 'heic')],
  ]);
  expect(paths).toEqual(new Set(staged.keys()));
  const decoded = decodePortableHistory(encodePortableHistory(history, staged));
  expect(new Set(decoded.assets)).toEqual(new Set(staged.values()));
  expect(portableDeletion(decoded, 'delete-a')?.before.rows[0]).toMatchObject({
    originalFilename: asset('a'),
    stillImage: asset('c', 'heic'),
    stabilizationSource: asset('a'),
  });
});
