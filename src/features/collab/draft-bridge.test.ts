import { beforeEach, expect, it, jest } from '@jest/globals';
import { edit, fileA, fileB, mic, words } from '@/test-support/project-cut-fixture';
import { env } from '@/test-support/expo-fs-node';
import { eq } from 'drizzle-orm';
import { Directory, File } from 'expo-file-system';
import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { deletedBeat } from '@/core/deleted-beat';
import { isMediaHeld } from '@/core/media-holds';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { db, expoDb } from '@/db/client';
import { addSegment } from '@/db/drafts';
import { readEditorLink, saveEditorLink } from '@/db/editor-link';
import {
  drafts,
  localSettings,
  segments,
  clipTranscripts,
  draftTranscripts,
  voiceoverTakes,
} from '@/db/schema';
import { trackDraftWrite } from '@/features/editor/draft-writes';
import {
  deleteTimelineClip,
  editorUndoSession,
  restoreDeletedBeat,
} from '@/features/editor/persistent-editor-history';
import { runRecorderHistory } from '@/features/recorder/recorder-history';
import { readCache, writeCache } from '@/features/library-catalog/cache';
import { browse } from '@/features/library-catalog/catalog';
import { discover } from '@/features/library-catalog/discovery';
import { absolutize } from '@/utils/file-store';
import { bakedAudioEdit, clipRender, parseEdit, segmentSignature } from '@/utils/segment-window';
import { documentDir } from '@/utils/storage-root';
import { librarySource } from './catalog-source';
import { PulseDocument } from './document';
import { digest } from './replica';
import { decodePortableHistory } from './portable-history';
import {
  copyToDraft,
  shareDraft,
  prepareSharedDraft,
  readEditorRows,
  recoverPrivateDraft,
} from './draft-bridge';
import { beatMetadata, cutBounds, projectMetadata, referencedAssets } from './editor-metadata';
import { commitEditor, enableSharedHistory, initialLink, syncEditor } from './editor-sync';
import { Room, type RoomStore } from './room';
import { sharing } from './sharing';
import { restoreSharedBeat, sharedHistoryRows } from './shared-history';
import { localStore } from './local-access';
import { accessSchema, owned, key, randomId } from './access';
import { originals, originalUri, projectFolder } from './originals';

jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: () => {} }));
jest.mock('@/core/commit-pulse-revision', () => ({ commitPulseRevision: jest.fn() }));
jest.mock('react-native', () => ({ AppState: { addEventListener: jest.fn() } }));
jest.mock('expo-secure-store', () => ({}));
jest.mock('./nearby', () => ({
  nearby: { available: true, subscribe: () => () => {} },
  hashFile: async (uri: string) => {
    const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    return createHash('sha256')
      .update(readFileSync(new URL(uri)))
      .digest('hex');
  },
}));

const owner = { id: 'a'.repeat(32), name: 'Marta' };
const legacy = 'drafts/test/segments/legacy.mov';
const share = () => shareDraft('test', 'shared', owner);
const clips = (id: string) =>
  db.select().from(segments).where(eq(segments.draftId, id)).orderBy(segments.order).all();
const draft = (id: string) => db.select().from(drafts).where(eq(drafts.id, id)).get()!;
const folders = () =>
  new Directory(documentDir(), 'drafts')
    .list()
    .map((f) => f.name)
    .sort();
const publish = jest.mocked(commitPulseRevision);

beforeEach(() => {
  db.delete(localSettings).run();
  new File(absolutize(legacy)).write('pristine');
  publish.mockReset().mockImplementation((uri, expected, next, staged) => {
    const current = new File(uri, 'pulse.yaml');
    expect(current.exists ? current.textSync() : null).toBe(expected);
    for (const path of staged) expect(new File(uri, path).exists).toBe(true);
    current.write(next);
  });
});

it('forks live edits and media without private host data, reopens from disk and materializes a separate editable copy', async () => {
  const spot = [{ id: 's1', type: 'arrow', x: 0.25, y: 0.5, startMs: 1600, endMs: 1840 }];
  const anchor = {
    version: 1,
    beats: [{ lineage: 'a', startMs: 0, inMs: 1000, outMs: 3000, speed: 2 }],
  };
  db.update(drafts)
    .set({
      name: '🎙 Interview',
      description: 'Episode',
      burnCaptions: true,
      captionY: 0.33,
      uploadServer: 'privateServer',
      uploadRef: 'privateRef',
      nativeReturnUrl: 'privateCallback',
      contextJson: 'privateHost',
      uploadArtifactId: 'privateGrant',
      sentAt: 42,
    })
    .run();
  db.update(segments)
    .set({
      label: '6',
      title: 'Intro',
      callouts: JSON.stringify(spot),
      holdEndMs: 300,
      editState: JSON.stringify({ ...edit, undo: ['privateEdit'] }),
    })
    .where(eq(segments.id, 'a'))
    .run();
  db.update(voiceoverTakes)
    .set({ pictureAnchor: JSON.stringify(anchor), name: 'Voice' })
    .run();
  const original = { draft: draft('test'), clips: clips('test') };
  const started = share();
  expect(isMediaHeld(fileA)).toBe(true);
  const shared = await started;
  expect(isMediaHeld(fileA)).toBe(false);
  const { revision } = shared;
  expect(revision.owner).toEqual(owner);
  expect(revision.beats[0]).toMatchObject({
    id: 'a',
    title: 'Intro',
    startMs: 1000,
    endMs: 3000,
    durationMs: 1300,
  });
  expect(referencedAssets(revision)).toHaveLength(4);
  expect(cutBounds(revision.beats[1].editor, 4000)).toEqual({
    startMs: 0,
    endMs: 4000,
    locked: true,
  });
  const [uri, , yaml, staged] = publish.mock.calls[0];
  expect(staged.filter((p) => p.startsWith('media/'))).toHaveLength(4);
  for (const data of [yaml, ...revision.history.map((h) => new File(uri, 'history', h).textSync())])
    expect(data).not.toMatch(/private|drafts\/test|uploadArtifactId|undoHistory/);
  expect(db.select().from(drafts).all()).toHaveLength(1);
  shared.commit(['renameProject', 'Interview — cut']);
  shared.commit(['rename', 'a', 'Opening']);
  shared.commit(['trim', 'a', 1200.5, 2800.5]);
  shared.commit(['placeAfter', 'b', null]);
  const restored = PulseDocument.open(projectFolder('shared'));
  const id = await copyToDraft(restored.revision);
  expect(draft(id)).toMatchObject({
    name: 'Interview — cut',
    description: 'Episode',
    sourceAudioMuted: false,
    burnCaptions: true,
    captionY: 0.33,
    uploadServer: null,
    uploadRef: null,
    contextJson: null,
    nativeReturnUrl: null,
    undoHistory: null,
    sentAt: null,
  });
  const [b, a] = clips(id);
  expect(a).toMatchObject({
    title: 'Opening',
    label: '6',
    editedDurationMs: 800,
    holdEndMs: null,
    voiceoverLineage: 'a',
  });
  expect(a.id).not.toBe('a');
  expect(JSON.parse(a.callouts!)).toEqual(spot);
  expect(parseEdit(a.editState)).toMatchObject({
    rotation: 1,
    speed: 2,
    flipped: true,
    muted: true,
    crop: edit.crop,
    startMs: 1200.5,
    endMs: 2800.5,
  });
  expect(JSON.parse(a.captionEdit!)).toEqual({ file: a.originalFilename, words });
  expect(
    db.select().from(clipTranscripts).where(eq(clipTranscripts.segmentId, a.id)).get(),
  ).toMatchObject({ model: 'existing', words: JSON.stringify(words), file: a.originalFilename });
  expect(b).toMatchObject({ durationMs: 8000, editedDurationMs: 4000, editState: null });
  const narration = db.select().from(voiceoverTakes).where(eq(voiceoverTakes.draftId, id)).get()!;
  expect(narration).toMatchObject({
    name: 'Voice',
    startMs: 500,
    durationMs: 4000,
    trimStartMs: 250,
    trimEndMs: 2750,
    playbackRate: 1.25,
    sequence: 4,
  });
  expect(JSON.parse(narration.pictureAnchor!)).toEqual(anchor);
  expect(JSON.parse(narration.captionEdit!)).toEqual({ file: narration.filename, words });
  for (const [path, content] of [
    [a.originalFilename, fileA],
    [b.editedFilename!, fileB],
    [b.originalFilename, 'pristine'],
    [narration.filename, mic],
  ]) {
    expect(path.startsWith('drafts/' + id + '/')).toBe(true);
    expect(new File(absolutize(path)).textSync()).toBe(content);
  }
  new File(absolutize(a.originalFilename)).delete();
  expect(new File(originalUri('shared', revision.beats[0].assetId)).textSync()).toBe(fileA);
  expect(new File(absolutize(fileA)).textSync()).toBe(fileA);
  expect({ draft: draft('test'), clips: clips('test') }).toEqual(original);
});

it('preserves individual baked and narration mutes and linked recording pieces without old history', async () => {
  const [, baked] = clips('test');
  db.update(segments)
    .set({ editState: JSON.stringify({ ...edit, muted: false }) })
    .where(eq(segments.id, 'a'))
    .run();
  db.update(segments)
    .set({ editState: bakedAudioEdit({ ...baked, editState: 'privateHistory' }, true) })
    .where(eq(segments.id, baked.id))
    .run();
  const take = db.select().from(voiceoverTakes).get()!;
  const piece = { ...take, muted: true, recordingId: 'one-recording' };
  db.insert(voiceoverTakes)
    .values([
      { ...piece, id: 'first', sequence: 5 },
      { ...piece, id: 'second', sequence: 6 },
    ])
    .run();
  await share();
  const { revision } = PulseDocument.open(projectFolder('shared'));
  expect(revision.beats[1].editor).not.toContain('privateHistory');
  const id = await copyToDraft(revision);
  const [a, b] = clips(id);
  expect(clipRender(a).muted).toBe(false);
  expect(clipRender(b)).toMatchObject({ file: b.editedFilename, muted: true });
  expect(bakedAudioEdit(b, false)).toBeNull();
  const takes = db
    .select({ muted: voiceoverTakes.muted, recordingId: voiceoverTakes.recordingId })
    .from(voiceoverTakes)
    .where(eq(voiceoverTakes.draftId, id))
    .orderBy(voiceoverTakes.sequence)
    .all();
  expect(takes).toEqual([
    { muted: false, recordingId: null },
    { muted: true, recordingId: 'one-recording' },
    { muted: true, recordingId: 'one-recording' },
  ]);
});

it('imports earlier Nearby snapshots through the draft-copy migration for project-wide mutes', async () => {
  db.update(drafts).set({ sourceAudioMuted: true, voiceoverMuted: true }).run();
  const { revision } = await share();
  const [take] = projectMetadata(revision.editor)!.voiceovers;
  expect(take).not.toHaveProperty('muted');
  expect(take).not.toHaveProperty('recordingId');
  expect(beatMetadata(revision.beats[1].editor)!.bakedFrom).not.toHaveProperty('muted');
  const id = await copyToDraft(revision);
  expect(draft(id)).toMatchObject({ sourceAudioMuted: false, voiceoverMuted: false });
  expect(clips(id).map((clip) => clipRender(clip).muted)).toEqual([true, true]);
  expect(
    db.select().from(voiceoverTakes).where(eq(voiceoverTakes.draftId, id)).get(),
  ).toMatchObject({
    muted: true,
    recordingId: null,
  });
  expect(draft('test')).toMatchObject({ sourceAudioMuted: true, voiceoverMuted: true });
});

it('retains split boundaries, still and stabilization sources and detects conflicting or unsafe edits', async () => {
  const image = 'drafts/test/segments/photo.heic';
  const input = 'drafts/test/segments/raw.mp4';
  new File(absolutize(image)).write('photo');
  new File(absolutize(input)).write('raw');
  const baseWindow = { startMs: 800, endMs: 3200 };
  const recipe = {
    schemaVersion: 1,
    algorithm: { name: 'pulse-landmark-stabilization', version: 10 },
    fullSource: true,
    referenceMs: 1000,
  };
  db.update(segments)
    .set({
      stillImage: image,
      stabilization: JSON.stringify(recipe),
      stabilizationSource: input,
      editState: JSON.stringify({ ...edit, baseWindow }),
    })
    .where(eq(segments.id, 'a'))
    .run();
  const { revision } = await share();
  expect(referencedAssets(revision)).toHaveLength(6);
  const [a] = clips(await copyToDraft(revision));
  expect(parseEdit(a.editState)?.baseWindow).toEqual(baseWindow);
  expect(new File(absolutize(a.stillImage!)).textSync()).toBe('photo');
  expect(new File(absolutize(a.stabilizationSource!)).textSync()).toBe('raw');
  expect(JSON.parse(a.stabilization!)).toEqual(recipe);
  const beat = revision.beats[0];
  const saved = folders();
  beat.startMs = 0;
  await expect(copyToDraft(revision)).rejects.toThrow('cut');
  beat.startMs = 1000;
  beat.conflicts = [{ id: 'choice', startMs: 1000, endMs: 2900, observed: [] }];
  await expect(copyToDraft(revision)).rejects.toThrow('conflicting');
  beat.conflicts = [];
  const meta = beatMetadata(beat.editor)!;
  for (const forged of [
    { undoHistory: 'secret' },
    { stillImage: '../credentials' },
    { stabilization: { ...recipe, uri: '/secret' } },
    {
      spotlights: [
        { id: 'x', type: 'arrow', x: 0.2, y: 0.2, startMs: 10, endMs: 20, unknown: 'private' },
      ],
    },
  ]) {
    beat.editor = JSON.stringify({ ...meta, ...forged });
    await expect(copyToDraft(revision)).rejects.toThrow('editor settings');
  }
  expect(folders()).toEqual(saved);
});

it('retains valid merged caption timing only on the matching cut', async () => {
  const editedLines = JSON.stringify([{ text: 'Spoken', t0: 100, t1: 120 }]);
  db.update(segments).set({ captionEdit: null }).run();
  db.insert(draftTranscripts)
    .values({
      draftId: 'test',
      status: 'done',
      signature: segmentSignature(clips('test')),
      editedLines,
    })
    .run();
  const shared = await share();
  const id = await copyToDraft(shared.revision);
  const merged = db.select().from(draftTranscripts).where(eq(draftTranscripts.draftId, id)).get();
  expect(merged).toMatchObject({ editedLines, signature: segmentSignature(clips(id)) });
  shared.commit(['trim', 'a', 1100, 2500]);
  await expect(copyToDraft(shared.revision)).rejects.toThrow('merged captions');
});

it('refuses to overwrite either source, rolls back missing or corrupt copies and releases media holds', async () => {
  await expect(shareDraft('test', 'test', owner)).rejects.toThrow('already exists');
  new File(absolutize(legacy)).delete();
  await expect(share()).rejects.toThrow('missing');
  expect(folders()).toEqual(['test']);
  expect(isMediaHeld(fileA)).toBe(false);
  new File(absolutize(legacy)).write('pristine');
  const { revision } = await share();
  await expect(share()).rejects.toThrow('already exists');
  new File(originalUri('shared', revision.beats[1].assetId)).write('damaged');
  await expect(copyToDraft(revision)).rejects.toThrow('damaged');
  expect(folders()).toEqual(['shared', 'test']);
  expect(db.select().from(drafts).all()).toHaveLength(1);
  expect(new File(absolutize(fileB)).textSync()).toBe(fileB);
});

it('rolls back a database insert failure after copying files', async () => {
  const { revision } = await share();
  expoDb.execSync(
    "CREATE TRIGGER stopInsert BEFORE INSERT ON segments BEGIN SELECT RAISE(ABORT, 'disk full'); END;",
  );
  try {
    await expect(copyToDraft(revision)).rejects.toThrow();
  } finally {
    expoDb.execSync('DROP TRIGGER stopInsert');
  }
  expect(folders()).toEqual(['shared', 'test']);
  expect(db.select().from(drafts).all()).toHaveLength(1);
});

it('seeds only the cut’s caption, keeps hidden words and source times, and places new shared text on the cut', async () => {
  const before = { text: 'Hidden', t0: 25, t1: 50 };
  const after = { text: 'Later', t0: 320, t1: 350 };
  const original = [before, ...words, after];
  db.update(segments)
    .set({ captionEdit: JSON.stringify({ file: fileA, words: original }) })
    .where(eq(segments.id, 'a'))
    .run();
  const doc = await share();
  expect(doc.revision.beats[0].caption).toBe('beep');
  doc.commit(['setCaption', 'a', 'Hello']);
  doc.commit(['setCaption', 'b', 'A new caption']);
  const [a, b] = clips(await copyToDraft(doc.revision));
  expect(JSON.parse(a.captionEdit!).words).toEqual([before, { ...words[0], text: 'Hello' }, after]);
  expect(JSON.parse(b.captionEdit!)).toEqual({
    file: b.editedFilename,
    words: [{ text: 'A new caption', t0: 0, t1: 400, start: true }],
  });
  doc.commit(['setCaption', 'a', '']);
  const [cleared] = clips(await copyToDraft(doc.revision));
  expect(JSON.parse(cleared.captionEdit!).words).toEqual([before, after]);
  expect(JSON.parse(clips('test')[0].captionEdit!).words).toEqual(original);
});

it('rejects a damaged edit or an unsafe path without publishing or modifying the source', async () => {
  db.update(segments).set({ editState: 'unreadable' }).where(eq(segments.id, 'a')).run();
  await expect(share()).rejects.toThrow('saved edit');
  expect(clips('test')[0].editState).toBe('unreadable');
  db.update(segments)
    .set({ originalFilename: 'drafts/test/segments/%2e%2e/private.txt' })
    .where(eq(segments.id, 'a'))
    .run();
  await expect(share()).rejects.toThrow('path');
  expect(folders()).toEqual(['test']);
  expect(publish).not.toHaveBeenCalled();
});

it('indexes every shared media owner without duplicating repeated narration sources', async () => {
  env.cacheDir = env.docDir + '/catalog-cache';
  const photo = 'drafts/test/segments/source.heic';
  new File(absolutize(photo)).write('photo');
  // One recording is both the stabilization input of A and the original behind baked edit B.
  db.update(segments)
    .set({
      title: 'A',
      stillImage: photo,
      stabilizationSource: legacy,
      stabilization: JSON.stringify({
        schemaVersion: 1,
        algorithm: { name: 'pulse-landmark-stabilization', version: 10 },
      }),
    })
    .where(eq(segments.id, 'a'))
    .run();
  db.update(drafts).set({ name: null }).run();
  db.update(segments).set({ label: '12' }).where(eq(segments.id, 'b')).run();
  const take = db.select().from(voiceoverTakes).get()!;
  db.insert(voiceoverTakes)
    .values({ ...take, id: 'repeat', sequence: take.sequence + 1 })
    .run();
  const { revision } = await share();
  const snapshot = await discover(librarySource, null, new AbortController().signal);
  writeCache(snapshot!);
  const cached = readCache()!;
  const project = cached.projects.find((p) => p.id === revision.id)!;
  const ids = [...project.assets!, ...project.beats.flatMap((b) => b.assets)].map((a) => a.id);
  expect([...new Set(ids)].sort()).toEqual(referencedAssets(revision).sort());
  expect(project.assets).toHaveLength(1);
  const media = browse(cached).files.filter((row) => row.path.startsWith('drafts/shared/media/'));
  const owners = (id: string) => media.find((entry) => entry.path.endsWith('/' + id))!.owners;
  const meta = beatMetadata(revision.beats[0].editor)!;
  expect(owners(project.assets![0].id)).toEqual(['Untitled']);
  expect(owners(meta.stillImage!)).toEqual(['Untitled · A']);
  expect(owners(meta.stabilizationSource!)).toEqual(['Untitled · A', 'Untitled · Beat 12']);
  expect(owners(revision.beats[1].assetId)).toEqual(['Untitled · Beat 12']);
  new File(originalUri('shared', meta.stillImage!)).delete();
  const refreshed = await discover(librarySource, cached, new AbortController().signal);
  expect(
    browse(refreshed!)
      .beats.filter((row) => row.projectId === 'shared')
      .map((b) => b.availability),
  ).toEqual(['missing', 'local']);
});

const projectId = '1'.repeat(32);
function openRoom(asEditor = false, membership?: Pick<RoomStore, 'access' | 'save'>) {
  const room = new Room(
    { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
    {
      list: () => [projectId],
      save: jest.fn(),
      access: () => null,
      ...membership,
      open: () => PulseDocument.open(projectFolder(projectId)),
      join: () => {
        throw new Error('unexpected join');
      },
      media: originals,
    },
  );
  const access = owned(projectId, owner);
  room.restore(
    membership?.access(projectId) ??
      (asEditor
        ? { ...access, hosting: false, self: { ...key(), name: 'Sam', role: 'editor' } }
        : access),
  );
  return room;
}
async function linkedOwner() {
  const prepared = await prepareSharedDraft('test', projectId, owner);
  saveEditorLink(projectId, initialLink(prepared));
  return openRoom();
}

it('checks the shared cut before standalone export, even on a cold route or during a camera write', async () => {
  jest.useFakeTimers();
  try {
    Object.assign(jest.requireMock<object>('expo-sqlite'), {
      addDatabaseChangeListener: jest.fn(),
    });
    jest.spyOn(localStore, 'access').mockReturnValue(owned(projectId, owner));
    expect(await sharing.prepareExport('test')).toBeUndefined();
    await linkedOwner();
    expect(await sharing.prepareExport('test')).toBeUndefined();
    await sharing.open(projectId);

    // The local edit is pending when the other editor's trim arrives. Only the
    // trailing projection discovers the conflict. The previous local cut is playable.
    const pending = Promise.withResolvers<void>();
    const saved = trackDraftWrite(
      'test',
      pending.promise.then(() => {
        db.update(segments)
          .set({ editState: JSON.stringify({ ...edit, startMs: 1500 }), editedDurationMs: 750 })
          .where(eq(segments.id, 'a'))
          .run();
      }),
    );
    await sharing.edit(['trim', 'a', 1000, 2500]);
    const exporting = sharing.prepareExport('test');
    await jest.advanceTimersByTimeAsync(0);
    pending.resolve();
    await saved;
    expect(await exporting).toBe(projectId);
    expect(sharing.getSnapshot().projects[0].conflicts).toBe(true);
    await sharing.edit(['trim', 'a', 1500, 2500]);
    expect(await sharing.prepareExport('test')).toBeUndefined();
    expect(parseEdit(clips('test')[0].editState)).toMatchObject({ startMs: 1500, endMs: 2500 });

    const asset = sharing.getSnapshot().current!.revision.beats[0].assetId;
    const media = new File(originalUri(projectId, asset));
    const bytes = media.bytesSync();
    media.delete();
    await sharing.edit(['rename', 'a', 'Incoming']);
    expect(await sharing.prepareExport('test')).toBe(projectId);
    expect(sharing.getSnapshot().projects[0].waiting).toBe(true);
    media.write(bytes);
    expect(await sharing.prepareExport('test')).toBeUndefined();
    expect(clips('test')[0].title).toBe('Incoming');

    // A locked projection reports retry without an error or a missing recording.
    db.update(drafts).set({ uploadStatus: 'uploading' }).run();
    await sharing.edit(['rename', 'a', 'After upload']);
    await expect(sharing.prepareExport('test')).rejects.toThrow('pending editor changes');
    db.update(drafts).set({ uploadStatus: null }).run();
    expect(await sharing.prepareExport('test')).toBeUndefined();
    expect(clips('test')[0].title).toBe('After upload');
  } finally {
    jest.useRealTimers();
  }
});

it('keeps the same draft, beat IDs, media and private fields while applying incoming edits and reopening', async () => {
  db.update(drafts).set({ uploadServer: 'private', nativeReturnUrl: 'privateCallback' }).run();
  const room = await linkedOwner();
  await syncEditor(room);
  expect(publish).toHaveBeenCalledTimes(1);
  room.edit(['rename', 'a', 'Incoming']);
  room.edit(['placeAfter', 'b', null]);
  await syncEditor(room);
  expect(draft('test')).toMatchObject({
    uploadServer: 'private',
    nativeReturnUrl: 'privateCallback',
  });
  expect(clips('test').map((c) => c.id)).toEqual(['b', 'a']);
  expect(clips('test')[1]).toMatchObject({ title: 'Incoming', originalFilename: fileA });
  db.update(segments).set({ title: 'From the regular editor' }).where(eq(segments.id, 'b')).run();
  await syncEditor(room);
  const restarted = openRoom();
  await syncEditor(restarted);
  expect(restarted.getSnapshot().current!.revision.beats[0].title).toBe('From the regular editor');
  expect(db.select().from(drafts).all()).toHaveLength(1);
  expect(publish).toHaveBeenCalledTimes(4);
  expect(publish.mock.calls.at(-1)![2]).not.toContain('private');
});

it('merges a local write with an unseen remote change and replays an interrupted acknowledgement only once', async () => {
  const room = await linkedOwner();
  db.update(segments).set({ title: 'Local' }).where(eq(segments.id, 'a')).run();
  room.edit(['rename', 'b', 'Remote']);
  await syncEditor(room);
  expect(clips('test').map((c) => c.title)).toEqual(['Local', 'Remote']);
  const saved = readEditorLink(projectId)!;
  db.update(drafts).set({ name: 'New name' }).run();
  await syncEditor(room);
  const version = room.getSnapshot().current!.revision.revision;
  saveEditorLink(projectId, saved);
  const restarted = openRoom();
  await syncEditor(restarted);
  expect(restarted.getSnapshot().current!.revision.revision).toBe(version);
  expect(readEditorLink(projectId)!.history).toEqual(
    restarted.getSnapshot().current!.revision.history,
  );
  expect(draft('test').name).toBe('New name');
});

it('waits for media, materializes one normal editor on a guest, and stops sharing after leave', async () => {
  const doc = await shareDraft('test', projectId, owner);
  const guest = openRoom(true);
  const media = new File(originalUri(projectId, doc.revision.beats[0].assetId));
  const bytes = media.bytesSync();
  media.delete();
  expect(await syncEditor(guest)).toMatchObject({ waiting: true });
  expect(db.select().from(drafts).all()).toHaveLength(1);
  media.write(bytes);
  const { link } = await syncEditor(guest);
  const id = link!.draftId;
  expect(id).not.toBe('test');
  expect(clips(id)[0].id).not.toBe('a');
  expect(new File(absolutize(clips(id)[0].originalFilename)).bytesSync()).toEqual(bytes);
  db.update(segments)
    .set({ title: 'Guest edit' })
    .where(eq(segments.id, clips(id)[0].id))
    .run();
  await syncEditor(guest);
  expect(guest.getSnapshot().current!.revision.beats[0]).toMatchObject({
    id: 'a',
    title: 'Guest edit',
  });
  expect(clips('test')[0].title).toBeNull();
  expect((await syncEditor(openRoom(true))).link!.draftId).toBe(id);
  expect(db.select().from(drafts).all()).toHaveLength(2);
  await guest.leave();
  db.update(drafts).set({ name: 'Only mine' }).where(eq(drafts.id, id)).run();
  await syncEditor(guest);
  expect(guest.getSnapshot().current!.revision.title).not.toBe('Only mine');
  expect(readEditorLink(projectId)!.left).toBe(true);
});

it('publishes new camera footage once, and will not replace a local change arriving during staging', async () => {
  const room = await linkedOwner();
  const path = 'drafts/test/segments/new.mov';
  new File(absolutize(path)).write('camera');
  db.insert(segments)
    .values({ id: 'cam', draftId: 'test', order: 2, originalFilename: path, durationMs: 1234 })
    .run();
  await syncEditor(room);
  const last = room.getSnapshot().current!.revision.beats[2];
  expect(last.id).toBe('cam');
  expect(new File(originalUri(projectId, last.assetId)).textSync()).toBe('camera');
  room.edit(['rename', 'a', 'Peer']);
  const projecting = syncEditor(room);
  db.update(drafts).set({ name: 'Concurrent' }).run();
  expect(await projecting).toMatchObject({ retry: true });
  await syncEditor(room);
  expect(draft('test').name).toBe('Concurrent');
  expect(clips('test')[0].title).toBe('Peer');
  expect(room.getSnapshot().current!.revision.title).toBe('Concurrent');
  expect(
    publish.mock.calls.flatMap((c) => c[3]).filter((p) => p === 'media/' + last.assetId),
  ).toHaveLength(1);
});

it('recovers a verified previous cut to Home without changing its shared files or resolving its proposals', async () => {
  await linkedOwner();
  const folder = projectFolder(projectId);
  const yaml = new File(folder, 'pulse.yaml');
  const previous = new File(folder, 'pulse.yaml.previous');
  const verified = yaml.textSync();
  previous.write(verified);
  yaml.write('broken');
  const room = openRoom();
  expect(room.getSnapshot().current?.recovered).toBe(true);
  const baseline = readEditorLink(projectId);
  await syncEditor(room);
  const revision = room.getSnapshot().current!.revision;
  revision.beats[0].conflicts = [{ id: 'choice', startMs: 1200, endMs: 2800, observed: [] }];
  const id = await recoverPrivateDraft(revision);
  expect(id).not.toBe('test');
  expect(draft(id).name).toBe('Original (Recovered)');
  expect(parseEdit(clips(id)[0].editState)).toMatchObject({ startMs: 1000, endMs: 3000 });
  expect(revision.beats[0].conflicts).toHaveLength(1);
  expect(readEditorLink(projectId)).toEqual(baseline);
  expect(previous.textSync()).toBe(verified);
  expect(yaml.textSync()).toBe('broken');
});

it('retains an editable agreed cut when a guest leaves during a trim conflict', async () => {
  await shareDraft('test', projectId, owner);
  const guest = openRoom(true);
  const { link } = await syncEditor(guest);
  const localId = link!.draftId;
  const [clip] = clips(localId);
  db.update(segments)
    .set({ editState: JSON.stringify({ ...edit, startMs: 1500 }), editedDurationMs: 750 })
    .where(eq(segments.id, clip.id))
    .run();
  guest.edit(['trim', 'a', 1000, 2500]);
  await syncEditor(guest);
  expect(guest.getSnapshot().current!.revision.beats[0].conflicts).toHaveLength(2);
  await guest.leave();
  await syncEditor(guest);
  expect(parseEdit(clips(localId)[0].editState)).toMatchObject({ startMs: 1000, endMs: 3000 });
  db.update(segments).set({ title: 'New private title' }).where(eq(segments.id, clip.id)).run();
  await syncEditor(guest);
  expect(clips(localId)[0].title).toBe('New private title');
  expect(guest.getSnapshot().current!.revision.beats[0].title).not.toBe('New private title');
});

async function recordBeat(draftId: string, id: string) {
  const originalFilename = `drafts/${draftId}/segments/${id}.mp4`;
  new File(absolutize(originalFilename)).write(id);
  await addSegment(draftId, { id, originalFilename, durationMs: 1000 });
}

it.each(['owner', 'guest'])(
  'keeps local additions and whole-beat Delete across unrelated edits and reopening (%s)',
  async (role) => {
    db.delete(segments).run();
    db.delete(voiceoverTakes).run();
    for (const id of ['a', 'b', 'c']) await recordBeat('test', id);
    const guest = role === 'guest';
    if (guest) await shareDraft('test', projectId, owner);
    const room = guest ? openRoom(true) : await linkedOwner();
    const { link } = await syncEditor(room);
    const id = link!.draftId;
    if (guest) {
      expect(draft(id).undoHistory).toBeNull();
      await recordBeat(id, 'd');
      await syncEditor(room);
    }
    const target = guest ? 'd' : 'c';
    await deleteTimelineClip(id, target);
    await waitForUndoHistory();
    await syncEditor(room);
    const count = guest ? 2 : 4;
    expect(JSON.parse(draft(id).undoHistory!).past).toHaveLength(count);
    room.edit(['rename', 'a', 'Peer title']);
    await syncEditor(room);
    expect(JSON.parse(draft(id).undoHistory!).past).toHaveLength(count);

    const session = editorUndoSession(id);
    const failed = jest.fn();
    const close = session.open(failed);
    const replay = async (action: 'undo' | 'redo') => {
      expect(await runRecorderHistory(id, session.store, action, failed)).toBe(true);
      await waitForUndoHistory();
      await syncEditor(room);
      expect(failed).not.toHaveBeenCalled();
    };
    try {
      await waitForUndoHistory();
      expect(session.store.getState().past).toHaveLength(count);
      await replay('undo');
      expect(clips(id).at(-1)?.id).toBe(target);
      room.edit(['rename', 'b', 'Another title']);
      const first = room.getSnapshot().current!.revision.beats[0];
      room.edit(['insertAfter', { ...first, id: 'intro', title: 'Inserted' }, null]);
      await syncEditor(room);
      expect(session.store.getState().future).toHaveLength(1);
      await replay('redo');
      expect(clips(id).some((clip) => clip.id === target)).toBe(false);
      await replay('undo');
      await replay('undo'); // The addition immediately before Delete is still reachable.
      expect(clips(id).some((clip) => clip.id === target)).toBe(false);
      expect(
        clips(id)
          .slice(0, 3)
          .map((clip) => clip.title),
      ).toEqual(['Inserted', 'Peer title', 'Another title']);
      expect(session.store.getState().past).toHaveLength(count - 2);
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it('keeps a selective Restore paired with its Delete until a peer edits that beat', async () => {
  const room = await linkedOwner();
  const session = editorUndoSession('test');
  const failed = jest.fn();
  const close = session.open(failed);
  const sync = async () => {
    await waitForUndoHistory();
    await syncEditor(room);
    expect(failed).not.toHaveBeenCalled();
  };
  try {
    await sync();
    await deleteTimelineClip('test', 'a');
    await sync();
    const deletion = deletedBeat(session.store.getState().past.at(-1)!)!;
    await restoreDeletedBeat('test', deletion.rightId);
    await sync();
    room.edit(['rename', 'b', 'Peer title']);
    await sync();
    expect(session.store.getState().past).toHaveLength(2);
    for (const direction of ['undo', 'redo'] as const) {
      for (const ids of [['b'], ['a', 'b']]) {
        expect(await runRecorderHistory('test', session.store, direction, failed)).toBe(true);
        await sync();
        expect(clips('test').map((row) => row.id)).toEqual(ids);
      }
      room.edit(['rename', 'b', direction]);
      await sync();
    }
    room.edit(['setCaption', 'a', 'Peer caption']);
    await sync();
    expect(session.store.getState().past).toEqual([]);
    expect(draft('test').undoHistory).toBeNull();
    expect(JSON.parse(clips('test')[0].captionEdit!).words[0].text).toBe('Peer caption');
  } finally {
    close();
    await waitForUndoHistory();
  }
});

it.each([true, false])(
  'undoes an offline Delete before reconnecting, with the deletion already saved to the document: %s',
  async (saveDeletion) => {
    const room = await linkedOwner();
    const session = editorUndoSession('test');
    const failed = jest.fn();
    const close = session.open(failed);
    const ids = (r: Room) => r.getSnapshot().current!.revision.beats.map((beat) => beat.id);
    const replay = async (action: 'undo' | 'redo') => {
      expect(await runRecorderHistory('test', session.store, action, failed)).toBe(true);
      await waitForUndoHistory();
      await syncEditor(room);
      expect(failed).not.toHaveBeenCalled();
    };
    try {
      await waitForUndoHistory();
      await syncEditor(room);
      expect(ids(room)).toEqual(['a', 'b']);
      const source = clips('test')[0];
      await deleteTimelineClip('test', 'a');
      await waitForUndoHistory();
      expect(clips('test').map((row) => row.id)).toEqual(['b']);
      if (saveDeletion) {
        await syncEditor(room);
        expect(ids(room)).toEqual(['b']);
      }
      await replay('undo');
      expect(ids(room)).toEqual(['a', 'b']);
      expect(clips('test')[0]).toEqual(source);
      await replay('redo');
      expect(ids(room)).toEqual(['b']);
      await replay('undo');
      expect(ids(openRoom())).toEqual(['a', 'b']);
      expect(clips('test')[0]).toEqual(source);
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it('repairs a previously stamped local restoration that the shared cut still deletes', async () => {
  const room = await linkedOwner();
  room.edit(['remove', 'a']);
  // Older checkpoints recorded the merged history alongside the local two-clip stamp.
  const revision = room.getSnapshot().current!.revision;
  saveEditorLink(projectId, { ...readEditorLink(projectId)!, history: revision.history });
  await syncEditor(openRoom());
  expect(clips('test').map((row) => row.id)).toEqual(['b']);
  expect(openRoom().getSnapshot().current!.revision.revision).toBe(revision.revision);
});

it('does not keep projecting a peer trim that hides the original caption', async () => {
  const room = await linkedOwner();
  room.edit(['trim', 'a', 1000, 2000]);
  await syncEditor(room);
  expect(room.getSnapshot().current!.revision.beats[0].caption).toBe('beep');
  const changes = () => expoDb.getFirstSync('SELECT total_changes() AS changes');
  const before = changes();
  await syncEditor(openRoom());
  expect(changes()).toEqual(before);
});

it.each(['delete', 'rename', 'speed', 'redo', 'edit another beat'] as const)(
  'reconciles a local Undo with changes to a hidden beat (%s)',
  async (change) => {
    const room = await linkedOwner();
    const original = room.getSnapshot().current!.revision;
    const session = editorUndoSession('test');
    const failed = jest.fn();
    const close = session.open(failed);
    const replay = async (action: 'undo' | 'redo') => {
      expect(await runRecorderHistory('test', session.store, action, failed)).toBe(true);
      await waitForUndoHistory();
    };
    try {
      await waitForUndoHistory();
      await deleteTimelineClip('test', 'a');
      await waitForUndoHistory();
      await syncEditor(room);
      // A second writer edited the cut before seeing our deletion.
      const [first, second] = original.beats;
      const meta = beatMetadata(first.editor)!;
      const faster = JSON.stringify({ ...meta, edit: { ...meta.edit, speed: 3 } });
      const updated =
        change === 'speed' ? { ...first, editor: faster } : { ...first, title: 'Peer title' };
      const beats = change === 'delete' ? [second] : [updated, second];
      room.edit(['applyEditor', { ...original, writerId: 'peer' }, { ...original, beats }]);
      await syncEditor(room);
      const localIds = () => clips('test').map((row) => row.id);
      expect(localIds()).toEqual(['b']);
      await replay('undo');
      expect(localIds()).toEqual(['a', 'b']);

      if (change === 'speed' || change === 'redo' || change === 'edit another beat') {
        // Interrupt the correction after saving the Undo to the document.
        db.update(drafts).set({ uploadStatus: 'uploading' }).run();
        expect(await syncEditor(room)).toMatchObject({ retry: true });
        db.update(drafts).set({ uploadStatus: null }).run();
        if (change === 'redo') await replay('redo');
        if (change === 'edit another beat')
          db.update(segments).set({ title: 'Local title' }).where(eq(segments.id, 'b')).run();
      }
      const resumed = openRoom();
      await syncEditor(resumed);
      const expected = change === 'delete' || change === 'redo' ? ['b'] : ['a', 'b'];
      expect(resumed.getSnapshot().current!.revision.beats.map((b) => b.id)).toEqual(expected);
      expect(localIds()).toEqual(expected);
      expect(readEditorLink(projectId)?.pendingProjection).toBeUndefined();
      if (change === 'edit another beat') {
        expect(clips('test').map((c) => c.title)).toEqual(['Peer title', 'Local title']);
      }
      if (change === 'rename') expect(clips('test')[0].title).toBe('Peer title');
      if (change === 'speed') expect(parseEdit(clips('test')[0].editState)?.speed).toBe(3);
      if (change === 'speed' || change === 'delete' || change === 'rename')
        expect(session.store.getState().future).toHaveLength(0);
      const writes = publish.mock.calls.length;
      await syncEditor(openRoom());
      expect(localIds()).toEqual(expected);
      expect(publish).toHaveBeenCalledTimes(writes);
      expect(failed).not.toHaveBeenCalled();
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it.each(['owner', 'guest'])(
  'shares the retained history and restores a pre-sharing deletion as a single local edit (%s)',
  async (role) => {
    db.update(segments).set({ title: 'Interview' }).where(eq(segments.id, 'a')).run();
    db.update(drafts).set({ uploadServer: 'privateHost', uploadRef: 'privateToken' }).run();
    await recordBeat('test', 'closing');
    await deleteTimelineClip('test', 'a');
    await waitForUndoHistory();
    const guest = role === 'guest';
    if (guest) await shareDraft('test', projectId, owner);
    const room = guest ? openRoom(true) : await linkedOwner();
    const { link } = await syncEditor(room);
    const id = link!.draftId;
    if (guest) expect(draft(id).undoHistory).toBeNull();
    const { priorHistory, activity } = room.getSnapshot().current!.revision;
    expect(activity).toEqual([]);
    const raw = JSON.stringify(priorHistory);
    expect(raw).not.toMatch(/privateHost|privateToken|drafts\/test|thumbnail\.jpg|checkpoint/);
    expect(JSON.parse(raw).past).toHaveLength(2);
    const initial = sharedHistoryRows(room);
    expect(initial.map((r) => r.title)).toEqual(['Delete beat', 'Add beat']);
    expect(initial[0].restore?.name).toBe('Interview');
    const key = initial[0].restore!.receiptId;
    room.edit(['rename', 'b', 'Edited later']);
    await syncEditor(room);
    await restoreSharedBeat(room, key);
    await syncEditor(room);
    const [restored, next] = clips(id);
    expect(restored.title).toBe('Interview');
    expect(next.title).toBe('Edited later');
    expect(new File(absolutize(restored.originalFilename)).textSync()).toBe(fileA);
    expect(JSON.parse(restored.captionEdit!)).toEqual({ file: restored.originalFilename, words });
    expect(
      db.select().from(clipTranscripts).where(eq(clipTranscripts.segmentId, restored.id)).get(),
    ).toMatchObject({
      file: restored.originalFilename,
      model: 'existing',
      words: JSON.stringify(words),
    });
    if (guest) expect(restored.id).not.toBe('a');
    else expect(restored.id).toBe('a');
    const past = JSON.parse(draft(id).undoHistory!).past;
    expect(past).toHaveLength(guest ? 1 : 3);
    expect(past.at(-1)).toMatchObject({ kind: 'added', ids: [restored.id] });
    const reopened = openRoom(guest);
    await syncEditor(reopened);
    expect(sharedHistoryRows(reopened).map((r) => r.title)).toEqual([
      'Restore beat',
      'Rename beat',
      'Delete beat',
      'Add beat',
    ]);
    expect(sharedHistoryRows(reopened).some((row) => row.restore)).toBe(false);
    await expect(restoreSharedBeat(reopened, key)).rejects.toThrow('no longer available');
    const session = editorUndoSession(id);
    const failed = jest.fn();
    const close = session.open(failed);
    try {
      await waitForUndoHistory();
      expect(await runRecorderHistory(id, session.store, 'undo', failed)).toBe(true);
      await waitForUndoHistory();
      await syncEditor(reopened);
      expect(clips(id).map((clip) => clip.title)).toEqual(['Edited later', null]);
      expect(sharedHistoryRows(reopened).filter((row) => row.restore)).toHaveLength(1);
      expect(
        sharedHistoryRows(reopened)
          .slice(0, 2)
          .map((row) => row.title),
      ).toEqual(['Delete beat', 'Restore beat']);
      expect(sharedHistoryRows(reopened)[0].restore!.receiptId).not.toBe(key);
      await expect(restoreSharedBeat(reopened, key)).rejects.toThrow('no longer available');
      expect(failed).not.toHaveBeenCalled();
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it('retains a new recording deleted before the next sync and verifies its bytes on restore', async () => {
  const room = await linkedOwner();
  await recordBeat('test', 'gone');
  await deleteTimelineClip('test', 'gone');
  await waitForUndoHistory();
  await syncEditor(room);
  await syncEditor(room);
  const rows = sharedHistoryRows(room);
  expect(rows.map((r) => r.title)).toEqual(['Delete beat', 'Add beat']);
  const key = rows[0].restore!.receiptId;
  const { revision } = room.getSnapshot().current!;
  const recording = new File(room.mediaUri(revision.activity!.at(-1)!.deleted!.assetId)!);
  expect(recording.textSync()).toBe('gone');
  recording.write('damaged');
  await expect(restoreSharedBeat(room, key)).rejects.toThrow('damaged');
  expect(room.getSnapshot().current!.revision.revision).toBe(revision.revision);
  recording.write('gone');
  const restoring = restoreSharedBeat(room, key);
  room.edit(['rename', 'b', 'During verification']);
  await expect(restoring).rejects.toThrow('timeline changed');
  await syncEditor(room);
  await restoreSharedBeat(room, key);
  await syncEditor(room);
  expect(clips('test').map((c) => c.id)).toEqual(['a', 'b', 'gone']);
  expect(clips('test')[1].title).toBe('During verification');
});

it('keeps the current cut playable if earlier history is missing or damaged and rejects stale buttons', async () => {
  await deleteTimelineClip('test', 'a');
  await waitForUndoHistory();
  // Legacy hash-addressed archives remain readable. New writers store these records in Yjs.
  const create = PulseDocument.create.bind(PulseDocument);
  jest.spyOn(PulseDocument, 'create').mockImplementationOnce((directory, initial, media) => {
    const raw = initial.priorHistory!;
    const document = digest(raw) + '.json';
    new File(originalUri(projectId, document)).write(raw);
    const archive = { document, assets: decodePortableHistory(raw).assets };
    return create(directory, { ...initial, priorHistory: undefined, archive }, media);
  });
  await shareDraft('test', projectId, owner);
  const room = openRoom(true);
  const archive = room.getSnapshot().current!.revision.archive!;
  const file = new File(originalUri(projectId, archive.document));
  const raw = file.textSync();
  file.delete();
  const { link } = await syncEditor(room);
  expect(clips(link!.draftId)).toHaveLength(1);
  expect(sharedHistoryRows(room)[0].title).toContain('Waiting');
  file.write(raw);
  const key = sharedHistoryRows(room)[0].restore!.receiptId;
  file.write('{}');
  await expect(restoreSharedBeat(room, key)).rejects.toThrow('no longer available');
  expect(sharedHistoryRows(openRoom(true))[0].title).toContain('unavailable');
  expect(clips(link!.draftId)).toHaveLength(1);
});

it('refuses to publish a damaged local history while keeping the recovery input intact', async () => {
  db.update(drafts).set({ undoHistory: 'unreadable' }).run();
  await expect(share()).rejects.toThrow('history');
  expect(draft('test').undoHistory).toBe('unreadable');
  expect(publish).not.toHaveBeenCalled();
});

async function legacyOwner() {
  const create = PulseDocument.create.bind(PulseDocument);
  jest
    .spyOn(PulseDocument, 'create')
    .mockImplementationOnce((directory, initial, media) =>
      create(
        directory,
        { ...initial, shareHistory: false, priorHistory: undefined, archive: undefined },
        media,
      ),
    );
  const room = await linkedOwner();
  const legacyLink = readEditorLink(projectId)!;
  legacyLink.writerId = randomId();
  delete legacyLink.undoStamp;
  delete legacyLink.archivedDeletions;
  saveEditorLink(projectId, legacyLink);
  return { room, legacyLink };
}

it('keeps a legacy Pulse private until the owner enables history on that same membership', async () => {
  const { room, legacyLink } = await legacyOwner();
  await recordBeat('test', 'neverSent');
  await deleteTimelineClip('test', 'neverSent');
  await waitForUndoHistory();
  await syncEditor(room);
  expect(room.getSnapshot().current!.revision.activity).toBeUndefined();
  expect(sharedHistoryRows(room)).toEqual([]);
  expect(readEditorLink(projectId)!.files.some(([path]) => path.includes('neverSent'))).toBe(false);
  await expect(enableSharedHistory(openRoom(true))).rejects.toThrow('Only the owner');
  await enableSharedHistory(room);
  const reopened = openRoom();
  await syncEditor(reopened);
  expect(readEditorLink(projectId)!.writerId).toBe(legacyLink.writerId);
  expect(reopened.getSnapshot().current!.revision.activity).toEqual([]);
  const rows = sharedHistoryRows(reopened);
  expect(rows.map((r) => r.title)).toEqual(['Delete beat', 'Add beat']);
  await restoreSharedBeat(reopened, rows[0].restore!.receiptId);
  await syncEditor(reopened);
  expect(clips('test').map((clip) => clip.id)).toEqual(['a', 'b', 'neverSent']);
  await expect(enableSharedHistory(reopened)).rejects.toThrow();
});

it('imports an offline guest deletion once when an older room enables history', async () => {
  const { legacyLink } = await legacyOwner();
  db.delete(localSettings).run();
  const guest = openRoom(true);
  const { link } = await syncEditor(guest);
  const draftId = link!.draftId;
  // Both devices know the first deletion, but only the guest has seen the second recording.
  await deleteTimelineClip(draftId, clips(draftId)[0].id);
  await waitForUndoHistory();
  await syncEditor(guest);
  await recordBeat(draftId, 'offline');
  await deleteTimelineClip(draftId, 'offline');
  await waitForUndoHistory();
  const first = deletedBeat(JSON.parse(draft(draftId).undoHistory!).past.at(-1))!;
  await restoreDeletedBeat(draftId, first.rightId);
  db.update(segments).set({ title: 'Latest version' }).where(eq(segments.id, 'offline')).run();
  await deleteTimelineClip(draftId, 'offline');
  await waitForUndoHistory();
  const guestLink = readEditorLink(projectId)!;
  expect(guestLink.archivedDeletions).toBeUndefined();
  saveEditorLink(projectId, legacyLink);
  const host = openRoom();
  await syncEditor(host);
  await enableSharedHistory(host);
  const ownerLink = readEditorLink(projectId)!;
  expect(sharedHistoryRows(host).filter((r) => r.restore)).toHaveLength(1);
  saveEditorLink(projectId, guestLink);
  const upgraded = openRoom(true);
  await syncEditor(upgraded);
  await syncEditor(upgraded);
  // The owner can still restore the beat after the guest evicts the local step.
  db.update(drafts).set({ undoHistory: null }).where(eq(drafts.id, draftId)).run();
  commitEditor(upgraded, readEditorLink(projectId)!, readEditorRows(draftId));
  saveEditorLink(projectId, ownerLink);
  const reopened = openRoom();
  await syncEditor(reopened);
  const revision = reopened.getSnapshot().current!.revision;
  expect(revision.activity?.filter((entry) => entry.deleted).map((entry) => entry.beatId)).toEqual([
    'offline',
  ]);
  const rows = sharedHistoryRows(reopened).filter((row) => row.restore);
  expect(rows).toHaveLength(2);
  const latest = rows.find((row) => row.key.startsWith('shared:'))!.restore!;
  expect(latest.name).toBe('Latest version');
  await restoreSharedBeat(reopened, latest.receiptId);
  await syncEditor(reopened);
  expect(new File(absolutize(clips('test').at(-1)!.originalFilename)).textSync()).toBe('offline');
  expect(sharedHistoryRows(reopened).filter((r) => r.restore)).toHaveLength(1);
});

it.each(['owner', 'guest'])(
  'recovers a legacy %s writer and its own replay steps after SQLite loss',
  async (role) => {
    const { room, legacyLink } = await legacyOwner();
    let access = owned(projectId, owner);
    const membership: Pick<RoomStore, 'access' | 'save'> = {
      access: () => access,
      save: (next) => {
        access = accessSchema.parse(next);
      },
    };
    const writerId = role === 'owner' ? legacyLink.writerId : randomId();
    if (role === 'owner') {
      await recordBeat('test', 'new');
      await syncEditor(room);
      await enableSharedHistory(openRoom(false, membership));
    } else {
      await enableSharedHistory(room);
      db.delete(localSettings).run();
      access = { ...access, hosting: false, self: { ...key(), name: 'Sam', role: 'editor' } };
      const guest = openRoom(true, membership);
      const { link } = await syncEditor(guest);
      // An existing guest can save before the first sync pass after the owner upgrades.
      const legacy = { ...link!, writerId };
      saveEditorLink(projectId, legacy);
      await deleteTimelineClip(legacy.draftId, clips(legacy.draftId)[0].id);
      await waitForUndoHistory();
      commitEditor(guest, legacy, readEditorRows(legacy.draftId));
    }
    db.delete(localSettings).run();
    db.delete(drafts).run();
    const restarted = openRoom(role === 'guest', membership);
    expect(restarted.getSnapshot().current!.revision.undoByWriter?.[writerId].past).toHaveLength(1);
    const { link } = await syncEditor(restarted);
    expect(link!.writerId).toBe(writerId);
    expect(JSON.parse(draft(link!.draftId).undoHistory!).past).toHaveLength(1);
  },
);

it('does not publish a legacy checkpoint until its writer can survive a restart', async () => {
  await recordBeat('test', 'before');
  const { legacyLink } = await legacyOwner();
  const save = jest.fn<RoomStore['save']>().mockImplementationOnce(() => {
    throw new Error('Keychain unavailable');
  });
  const room = openRoom(false, { access: () => owned(projectId, owner), save });
  await expect(enableSharedHistory(room)).rejects.toThrow('Keychain unavailable');
  expect(room.getSnapshot().current!.revision.activity).toBeUndefined();
  expect(room.localWriterId).toBe(projectId);
  await enableSharedHistory(room);
  expect(room.localWriterId).toBe(legacyLink.writerId);
  expect(save).toHaveBeenCalledTimes(2);
});

it('recovers a deletion retained by the old working document even without a local Undo entry', async () => {
  const { room } = await legacyOwner();
  room.edit(['rename', 'a', 'Missing interview']);
  room.edit(['remove', 'a']);
  await syncEditor(room);
  expect(draft('test').undoHistory).toBeNull();
  expect(clips('test').map((clip) => clip.id)).toEqual(['b']);
  expect(sharedHistoryRows(room)).toEqual([]);
  await enableSharedHistory(room);
  const reopened = openRoom();
  const rows = sharedHistoryRows(reopened);
  expect(rows).toHaveLength(1);
  expect(rows[0].restore?.name).toBe('Missing interview');
  await restoreSharedBeat(reopened, rows[0].restore!.receiptId);
  await syncEditor(reopened);
  expect(clips('test').map((clip) => clip.id)).toEqual(['a', 'b']);
  expect(clips('test')[0].title).toBe('Missing interview');
  expect(JSON.parse(draft('test').undoHistory!).past).toHaveLength(1);
});

it('publishes only one restore action for an older beat retained in both histories', async () => {
  const { room } = await legacyOwner();
  await deleteTimelineClip('test', 'a');
  await waitForUndoHistory();
  await syncEditor(room);
  await enableSharedHistory(room);
  expect(sharedHistoryRows(room).map((row) => row.title)).toEqual(['Delete beat']);
  expect(sharedHistoryRows(room)[0].restore?.receiptId).toMatch(/^prior:/);
});
