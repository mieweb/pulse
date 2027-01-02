import { afterEach, beforeEach, expect, it, jest } from '@jest/globals';
import { eq } from 'drizzle-orm';

import { fileA, fileB, words, mic } from '@/test-support/project-cut-fixture';
import { sampleCard } from '@/test-support/title-card-fixture';
import { Directory, File } from 'expo-file-system';
import { parse, stringify } from 'yaml';
import { commitPulseRevision } from '@/core/commit-pulse-revision';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { db } from '@/db/client';
import { addSegment, createDraft, deleteDraft, promoteHook, setDraftCaptionY } from '@/db/drafts';
import { findEditorProject, findLinkedProject, readEditorLink } from '@/db/editor-link';
import { HISTORY_MAX_MEDIA_BYTES } from '@/db/persisted-history';
import { drafts, localSettings, clipTranscripts, segments, voiceoverTakes } from '@/db/schema';
import { pendingDocumentRetirement } from '@/db/restore-staging';
import { editVoiceoverCaptionWithUndo } from '@/db/voiceovers';
import type { HistoryPreviewRow } from '@/features/editor/history-preview';
import { readTitleCard } from '@/db/title-card';
import {
  deleteTimelineClip,
  editorUndoSession,
  saveTitleCard,
} from '@/features/editor/persistent-editor-history';
import { runRecorderHistory } from '@/features/recorder/recorder-history';
import { absolutize } from '@/utils/file-store';
import { documentDir } from '@/utils/storage-root';
import { key, owned } from './access';
import { PulseDocument } from './document';
import { readEditorRows } from './draft-bridge';
import { beatMetadata, projectMetadata } from './editor-metadata';
import { originals, projectFolder } from './originals';
import { ownedPulses, ownedThumbnail } from './owned-pulses';
import { digest, Replica, type EditorRevision } from './replica';
import { rewindTimeline } from './timeline-change';
import { Room } from './room';
import { syncEditor } from './editor-sync';
import { sharedHistoryRows, restoreSharedBeat } from './shared-history';
import { enrollDocument, personalHistory, startWorkingDocuments } from './working-documents';

jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: () => {} }));
jest.mock('@/core/commit-pulse-revision', () => ({
  commitPulseRevision: jest.fn(),
  hashPulseFileSync(uri: string) {
    const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    return createHash('sha256')
      .update(readFileSync(new URL(uri)))
      .digest('hex');
  },
}));
jest.mock('./nearby', () => ({
  nearby: {
    available: false,
    subscribe: () => () => {},
    start: jest.fn(),
    stop: jest.fn(),
    send: jest.fn(),
  },
}));

const publish = jest.mocked(commitPulseRevision);
const owner = { id: 'b'.repeat(32), name: 'Alex' };
let stop: (() => void) | undefined;
let room: Room | undefined;
async function start() {
  stop?.();
  const result = await startWorkingDocuments(() => room);
  stop = result.stop;
  return result.failures;
}
function doc(draftId: string) {
  return PulseDocument.open(projectFolder(findEditorProject(draftId)!));
}
async function record(draftId: string, id: string) {
  const originalFilename = 'drafts/' + draftId + '/segments/' + id + '.mov';
  const file = new File(absolutize(originalFilename));
  file.parentDirectory.create({ intermediates: true, idempotent: true });
  file.write('footage:' + id);
  await addSegment(draftId, { id, originalFilename, durationMs: 3000 });
}
function rename(id: string, name: string) {
  db.update(drafts).set({ name }).where(eq(drafts.id, id)).run();
}
function clearProjection() {
  stop?.();
  db.delete(localSettings).run();
  db.delete(drafts).run();
}

function interruptAfterPublication() {
  const commit = publish.getMockImplementation()!;
  publish.mockImplementationOnce((...args) => {
    commit(...args);
    throw new Error('Interrupted after publication');
  });
}

function deletionKey(rows: HistoryPreviewRow[]) {
  const deleted = rows.find((row) => row.restore);
  if (!deleted?.restore) throw new Error('Missing Restore');
  return deleted.restore.receiptId;
}

beforeEach(() => {
  db.delete(localSettings).run();
  new File(absolutize('drafts/test/segments/legacy.mov')).write('pristine');
  publish.mockReset().mockImplementation((uri, expected, next, staged) => {
    const current = new File(uri, 'pulse.yaml');
    expect(current.exists ? current.textSync() : null).toBe(expected);
    for (const path of staged) expect(new File(uri, path).exists).toBe(true);
    if (current.exists) current.copySync(new File(uri, 'pulse.yaml.previous'));
    current.write(next);
  });
});
afterEach(() => {
  stop?.();
  room?.dispose();
  room = undefined;
});

it('creates the offline document before the first recording, commits every edit and enrolls the same timeline', async () => {
  const create = jest.spyOn(Replica, 'create');
  const load = jest.spyOn(Replica, 'load');
  expect([...(await start())]).toEqual([]);
  const id = await createDraft({ name: 'Personal' });
  const initial = doc(id).revision;
  expect(initial.beats).toEqual([]);
  expect(initial.owner).toBeUndefined();
  expect(findLinkedProject(id)).toBeUndefined();
  await record(id, 'first');
  rename(id, 'Take two');
  rename(id, 'Take three');
  await deleteTimelineClip(id, 'first');
  await waitForUndoHistory();
  const before = doc(id).revision;
  expect(before.activity?.map((item) => item.kind)).toEqual([
    'add',
    'project',
    'project',
    'delete',
  ]);
  expect(before.undoByWriter?.[initial.id].past).toHaveLength(2);
  const folder = projectFolder(initial.id);
  const yaml = parse(new File(folder, 'pulse.yaml').textSync());
  expect(yaml.history).toEqual(before.activity);
  expect(yaml.undo.past).toHaveLength(2);
  expect(new Directory(folder, 'history').exists).toBe(false);
  expect(create).not.toHaveBeenCalled();
  expect(load).not.toHaveBeenCalled();
  let cut: EditorRevision = before;
  for (const item of [...before.activity!].reverse()) cut = rewindTimeline(cut, item.change!);
  expect(cut).toMatchObject({ title: 'Personal', beats: [] });
  const published = db.transaction(() => enrollDocument(id, owner));
  expect(create).toHaveBeenCalledTimes(1);
  expect(published.revision.id).toBe(initial.id);
  expect(findLinkedProject(id)).toBe(initial.id);
  expect(new Directory(folder, 'history').exists).toBe(true);
  expect(published.personalOrigin).toBe(before.revision);
  expect(published.revision.activity).toEqual(before.activity);
  const [seed, ...updates] = published.revision.history;
  const guest = Replica.fromUpdate(published.update(seed));
  expect(guest.atHistory([seed]).privateHistoryPending).toBe(true);
  guest.receive(...updates.reverse().map((key) => published.update(key)));
  const loaded = Replica.open(guest.save());
  expect(loaded.beats).toEqual([]);
  expect(loaded.save().yaml).toContain('kind: delete');
  room = new Room(
    { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
    {
      list: () => [],
      access: () => null,
      save: jest.fn(),
      media: originals,
      open: () => doc(id),
      join: () => {
        throw new Error('unexpected join');
      },
    },
  );
  room.useNew(published);
  rename(id, 'After sharing');
  expect(doc(id).revision.title).toBe('After sharing');
  const row = sharedHistoryRows(room).find((r) => r.restore)!;
  await restoreSharedBeat(room, row.restore!.receiptId);
  await syncEditor(room);
  expect(readEditorRows(id).clips[0].id).toBe('first');
  expect(doc(id).revision.title).toBe('After sharing');
  expect(doc(id).revision.activity?.filter((item) => item.kind === 'restore')).toHaveLength(1);
});

it('converts an earlier offline Yjs draft without losing its actual edits or requiring the old files on subsequent launches', async () => {
  await start();
  const old = doc('test').revision;
  const folder = projectFolder(old.id);
  const { id, title, editor, beats } = old;
  const earlier = Replica.create({ id, title, editor, beats, shareHistory: true });
  earlier.renameProject('Intermediate');
  earlier.renameProject('Final');
  const saved = earlier.save();
  const history = new Directory(folder, 'history');
  history.create();
  for (const [key, bytes] of saved.files) new File(history, key).write(bytes);
  const file = new File(folder, 'pulse.yaml');
  file.write(saved.yaml);
  const warning = jest.spyOn(console, 'warn').mockImplementation(() => {});
  publish.mockImplementationOnce(() => {
    throw new Error('Out of space');
  });
  expect((await start()).size).toBeGreaterThan(0);
  expect(warning).toHaveBeenCalled();
  expect(file.textSync()).toBe(saved.yaml);
  expect(readEditorRows('test').draft.name).toBe('Original');
  expect((await start()).size).toBe(0);
  expect(new File(folder, 'pulse.yaml.previous').textSync()).toBe(saved.yaml);
  expect(history.list()).toHaveLength(saved.files.size);
  const upgraded = doc('test').revision;
  expect(upgraded.version).toBe(2);
  expect(upgraded.activity?.map((entry) => entry.change?.title)).toEqual([
    'Original',
    'Intermediate',
  ]);
  // Only the current YAML and hashed recordings are needed to rebuild this copy.
  history.delete();
  new File(folder, 'pulse.yaml.previous').delete();
  clearProjection();
  projectFolder('test').delete();
  expect((await start()).size).toBe(0);
  const restored = readEditorRows(readEditorLink(old.id)!.draftId);
  expect(restored.draft.name).toBe('Final');
  expect(restored.clips).toHaveLength(2);
  expect(restored.transcripts[0].words).toBe(JSON.stringify(words));
  expect(doc(restored.draft.id).revision).toEqual(upgraded);
});

it('rejects a damaged private journal, retains the last verified cut read-only and refuses a stale save', async () => {
  await start();
  const first = doc('test');
  const folder = projectFolder(first.revision.id);
  const file = new File(folder, 'pulse.yaml');
  rename('test', 'Later');
  expect(() => first.commit(['renameProject', 'Stale'])).toThrow();
  const data = parse(file.textSync());
  data.history[0].change.title = 'Damaged';
  file.write(stringify(data));
  const backup = doc('test');
  expect(backup.recovered).toBe(true);
  expect(backup.revision.title).toBe('Original');
  expect(() => backup.commit(['renameProject', 'Stale'])).toThrow('read-only');
  expect(parse(file.textSync()).history[0].change.title).toBe('Damaged');
});

it('retains the private cut after a failed first share and retries without duplicating its journal', async () => {
  await start();
  rename('test', 'Final');
  const first = doc('test').revision;
  const file = new File(projectFolder(first.id), 'pulse.yaml');
  const bytes = file.textSync();
  publish.mockImplementationOnce(() => {
    throw new Error('Disk full');
  });
  expect(() => db.transaction(() => enrollDocument('test', owner))).toThrow('Disk full');
  expect(file.textSync()).toBe(bytes);
  expect(doc('test').revision).toEqual(first);
  expect(findLinkedProject('test')).toBeUndefined();
  const shared = db.transaction(() => enrollDocument('test', owner));
  expect(shared.revision.activity).toEqual(first.activity);
  expect(shared.personalOrigin).toBe(first.revision);
  const { checksum, ...data } = parse(
    new File(projectFolder(first.id), 'pulse.yaml.previous').textSync(),
  );
  expect(checksum).toBe(digest(JSON.stringify(data)));
});

it.each([
  { kind: 'frame' as const, timeMs: 250 },
  { kind: 'image' as const, jpegBase64: sampleCard.toString('base64') },
])(
  'recovers a title card ($kind) and its Undo from the private working document alone',
  async (card) => {
    await start();
    await saveTitleCard('test', card);
    await waitForUndoHistory();
    const saved = doc('test').revision;
    expect(projectMetadata(saved.editor)?.titleCard).toContain(card.kind);
    clearProjection();
    projectFolder('test').delete();
    expect([...(await start())]).toEqual([]);
    const id = readEditorLink(saved.id)!.draftId;
    expect(await readTitleCard(id)).toEqual(card);
    const session = editorUndoSession(id);
    const failed = jest.fn();
    const close = session.open(failed);
    try {
      expect(await runRecorderHistory(id, session.store, 'undo', failed)).toBe(true);
      await waitForUndoHistory();
      expect(failed).not.toHaveBeenCalled();
      expect(await readTitleCard(id)).toBeNull();
      expect(projectMetadata(doc(id).revision.editor)?.titleCard).toBeUndefined();
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it('converts a legacy cut, preserves transcripts and narration, and rebuilds the editor with working Undo from the folder alone', async () => {
  db.update(drafts).set({ summaryCutoffAt: 123 }).where(eq(drafts.id, 'test')).run();
  await record('test', 'third');
  await deleteTimelineClip('test', 'a');
  await waitForUndoHistory();
  const old = readEditorRows('test');
  expect([...(await start())]).toEqual([]);
  const saved = doc('test').revision;
  expect(readEditorRows('test')).toEqual(old);
  expect(saved.priorHistory?.past).toHaveLength(2);
  expect(saved.archive).toBeUndefined();
  expect(projectMetadata(saved.editor)?.voiceovers[0]).toMatchObject({
    startMs: 500,
    transcriptWords: words,
  });
  expect(new File(absolutize(mic)).exists).toBe(true);
  clearProjection();
  projectFolder('test').delete();
  expect([...(await start())]).toEqual([]);
  const link = readEditorLink(saved.id)!;
  const restored = readEditorRows(link.draftId);
  expect(restored.draft.summaryCutoffAt).toBe(123);
  expect(restored.clips.map((s) => s.id)).toEqual(['b', 'third']);
  expect(JSON.parse(restored.draft.undoHistory!).past).toHaveLength(2);
  expect(new File(absolutize(restored.takes[0].filename)).textSync()).toBe(mic);
  const session = editorUndoSession(link.draftId);
  const failed = jest.fn();
  const close = session.open(failed);
  try {
    expect(await runRecorderHistory(link.draftId, session.store, 'undo', failed)).toBe(true);
    await waitForUndoHistory();
    const result = readEditorRows(link.draftId);
    expect(result.transcripts[0].words).toBe(JSON.stringify(words));
    expect(new File(absolutize(result.clips[0].originalFilename)).textSync()).toBe(fileA);
    expect(doc(link.draftId).revision.undoByWriter?.[saved.id].future).toHaveLength(1);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    close();
    await waitForUndoHistory();
  }
});

it('persists transcript changes and rolls a failed publication back without advancing the projection', async () => {
  await start();
  db.update(clipTranscripts)
    .set({ words: JSON.stringify([{ ...words[0], text: 'updated' }]) })
    .run();
  const before = doc('test').revision;
  expect(beatMetadata(before.beats[0].editor)?.transcripts[0].words?.[0].text).toBe('updated');
  publish.mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  expect(() => rename('test', 'Failed')).toThrow('disk full');
  expect(readEditorRows('test').draft.name).toBe('Original');
  expect(doc('test').revision).toEqual(before);
  rename('test', 'Retried');
  expect(doc('test').revision.title).toBe('Retried');
});

it('recovers a manifest committed before the SQLite commit and refuses to push stale catalog edits back', async () => {
  await start();
  const id = findEditorProject('test')!;
  doc('test').commit(['renameProject', 'Committed before restart']);
  expect(() => rename('test', 'Stale')).toThrow(/Reopen/);
  expect([...(await start())]).toEqual([]);
  expect(readEditorRows('test').draft.name).toBe('Committed before restart');
  expect(findEditorProject('test')).toBe(id);
  expect(doc('test').revision.activity).toHaveLength(1);
});

it('does not switch a legacy draft with missing media and completes conversion after recovery', async () => {
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const file = new File(absolutize(fileA));
  file.delete();
  const old = readEditorRows('test');
  expect((await start()).has('test')).toBe(true);
  expect(findEditorProject('test')).toBeUndefined();
  expect(readEditorRows('test')).toEqual(old);
  expect(warn).toHaveBeenCalled();
  file.write(fileA);
  expect((await start()).size).toBe(0);
  expect(doc('test').revision.beats).toHaveLength(2);
});

it('does not resurrect an explicitly deleted personal Pulse on restart', async () => {
  await start();
  const id = findEditorProject('test')!;
  await deleteDraft('test');
  expect(projectFolder(id).exists).toBe(false);
  expect((await start()).size).toBe(0);
  expect(db.select().from(drafts).all()).toEqual([]);
});

it('recovers the exact personal document when deletion stops after the rename and SQL rolls back', async () => {
  await start();
  await record('test', 'interview');
  await deleteTimelineClip('test', 'interview');
  await waitForUndoHistory();
  const saved = doc('test').revision;
  const move = Directory.prototype.moveSync;
  const interruption = jest.spyOn(Directory.prototype, 'moveSync').mockImplementationOnce(function (
    this: Directory,
    dest,
  ) {
    move.call(this, dest);
    throw new Error('Interrupted after moving the document');
  });
  try {
    await expect(deleteDraft('test')).rejects.toThrow(/commit/);
  } finally {
    interruption.mockRestore();
  }
  expect(projectFolder(saved.id).exists).toBe(false);
  expect(findEditorProject('test')).toBe(saved.id);
  // A conflicting destination must not be overwritten or hide the staged copy.
  const target = projectFolder(saved.id);
  target.create();
  const unrelated = new File(target, 'unrelated.mov');
  unrelated.write('keep');
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    expect((await start()).has(saved.id)).toBe(true);
    expect(unrelated.textSync()).toBe('keep');
  } finally {
    warn.mockRestore();
  }
  target.delete();
  expect((await start()).size).toBe(0);
  expect(doc('test').revision).toEqual(saved);
  expect(deletionKey(personalHistory('test').rows())).toBeTruthy();
  rename('test', 'Still editable');
  expect(doc('test').revision.title).toBe('Still editable');
  await deleteDraft('test');
  expect((await start()).size).toBe(0);
  expect(db.select().from(drafts).all()).toEqual([]);
});

it('keeps a deletion committed before interrupted cleanup out of discovery', async () => {
  await start();
  const saved = doc('test').revision;
  const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
  const interruption = jest.spyOn(Directory.prototype, 'delete').mockImplementationOnce(() => {
    throw new Error('Interrupted after SQL commit');
  });
  try {
    await deleteDraft('test');
    expect(warn).toHaveBeenCalled();
  } finally {
    interruption.mockRestore();
    warn.mockRestore();
  }
  expect(findEditorProject('test')).toBeUndefined();
  expect((await start()).size).toBe(0);
  expect(db.select().from(drafts).all()).toEqual([]);
  expect(projectFolder(saved.id).exists).toBe(false);
  const [quarantined] = new Directory(documentDir(), 'retired').list();
  if (!(quarantined instanceof Directory)) throw new Error('Missing recovery copy');
  expect(PulseDocument.open(quarantined).revision).toEqual(saved);
});

it('resumes an interrupted enrollment only for the original owner without a second document', async () => {
  await start();
  rename('test', 'Personal cut');
  const saved = doc('test').revision;
  expect(() =>
    db.transaction(() => {
      enrollDocument('test', owner);
      throw new Error('Keychain unavailable');
    }),
  ).toThrow('Keychain unavailable');
  expect(findLinkedProject('test')).toBeUndefined();
  expect((await start()).size).toBe(0);
  expect(() => enrollDocument('test', { ...owner, id: 'f'.repeat(32) })).toThrow('different owner');
  const resumed = db.transaction(() => enrollDocument('test', owner));
  expect(resumed.revision.id).toBe(saved.id);
  expect(resumed.revision.activity).toEqual(saved.activity);
  expect(resumed.personalOrigin).toBe(saved.revision);
});

it('restores the same replay cursor after an unrelated project rename and database loss', async () => {
  await start();
  const id = await createDraft();
  await record(id, 'first');
  await record(id, 'last');
  rename(id, 'Not another Undo action');
  clearProjection();
  expect((await start()).size).toBe(0);
  expect(JSON.parse(readEditorRows(id).draft.undoHistory!).past).toHaveLength(2);
  expect(doc(id).revision.activity?.map((row) => row.kind)).toEqual(['add', 'add', 'project']);
});

it('repairs a missing Undo-only recording from the document while the catalog is still present', async () => {
  await start();
  const id = await createDraft();
  await record(id, 'kept');
  await record(id, 'removed');
  const removed = new File(absolutize(readEditorRows(id).clips[1].originalFilename));
  await deleteTimelineClip(id, 'removed');
  await waitForUndoHistory();
  const journal = doc(id).revision;
  removed.delete();
  expect((await start()).size).toBe(0);
  expect(removed.textSync()).toBe('footage:removed');
  expect(JSON.parse(readEditorRows(id).draft.undoHistory!).past).toHaveLength(3);
  expect(doc(id).revision).toEqual(journal);
});

it('repairs playback while skipping the text-only caption step of a deleted narration take', async () => {
  await start();
  await editVoiceoverCaptionWithUndo('test', 'vo', null, JSON.stringify({ file: mic, words }));
  db.delete(voiceoverTakes).run();
  new File(absolutize(mic)).delete();
  await record('test', 'later');
  const { id, undoByWriter } = doc('test').revision;
  expect(readEditorLink(id)!.takes).toContainEqual(['vo', 'vo']);
  expect(undoByWriter?.[id].past[0]).toMatchObject({ kind: 'narrationCaption', takeId: 'vo' });
  const missing = new File(absolutize(fileA));
  missing.delete();
  expect([...(await start())]).toEqual([]);
  expect(missing.textSync()).toBe(fileA);
  expect(readEditorRows('test').takes).toEqual([]);
  expect(JSON.parse(readEditorRows('test').draft.undoHistory!).past).toEqual([
    expect.objectContaining({ kind: 'added', ids: ['later'] }),
  ]);
});

it('retains the original checkpoint when migration is interrupted just after publishing', async () => {
  await record('test', 'extra');
  await deleteTimelineClip('test', 'a');
  await waitForUndoHistory();
  const source = readEditorRows('test');
  interruptAfterPublication();
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await start()).size).toBe(0);
  expect(readEditorRows('test')).toEqual(source);
  expect(doc('test').revision.priorHistory?.past).toHaveLength(2);
  expect(publish).toHaveBeenCalledTimes(1);
  // A new take must commit on this launch, even with a non-UUID legacy ID.
  await record('test', 'after-interruption');
  expect((await start()).size).toBe(0);
  expect(doc('test').revision.beats.at(-1)?.id).toBe('after-interruption');
  expect(JSON.parse(readEditorRows('test').draft.undoHistory!).past).toHaveLength(3);
});

it.each(['before', 'after'])(
  'does not discover rolled-back imports when publication fails %s the rename',
  async (when) => {
    await start();
    const commit = publish.getMockImplementation()!;
    publish.mockImplementationOnce(commit).mockImplementationOnce((...args) => {
      if (when === 'after') commit(...args);
      throw new Error(when === 'after' ? 'Uncertain publication' : 'Out of space');
    });
    expect(() =>
      db.transaction((tx) => {
        tx.insert(drafts)
          .values([{ id: 'new-1' }, { id: 'new-2' }])
          .run();
      }),
    ).toThrow(/commit/);
    expect((await start()).size).toBe(0);
    expect(db.select({ id: drafts.id }).from(drafts).all()).toEqual([{ id: 'test' }]);
  },
);

async function endSharing() {
  await start();
  const id = await createDraft();
  await record(id, 'mine');
  const published = db.transaction(() => enrollDocument(id, owner));
  room = new Room(
    { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
    {
      list: () => [],
      access: () => null,
      save: jest.fn(),
      media: originals,
      open: () => doc(id),
      join: () => {
        throw new Error('unexpected join');
      },
    },
  );
  room.useNew(published);
  await room.endSharing();
  return { id, published, ended: room };
}

it.each(['normal', 'interrupted'])(
  'keeps the first caption edit private after ending sharing (%s publication)',
  async (mode) => {
    const { id, published, ended } = await endSharing();
    if (mode === 'interrupted') interruptAfterPublication();
    await syncEditor(ended);
    expect(findLinkedProject(id)).toBeUndefined();
    const timeline = personalHistory(id);
    // Moving the captions changes the cut before the editor saves its next
    // checkpoint. Detaching must have captured the earlier stack already.
    expect(doc(id).revision.priorHistory?.past).toHaveLength(1);
    await setDraftCaptionY(id, 0.66);
    expect(readEditorRows(id).draft.captionY).toBe(0.66);
    expect(doc(id).revision.activity).toHaveLength(1);
    expect(projectMetadata(doc(id).revision.editor)?.captionY).toBe(0.66);
    expect(projectMetadata(published.revision.editor)?.captionY).not.toBe(0.66);
    rename(id, 'Independent');
    expect(doc(id).revision.owner).toBeUndefined();
    expect(doc(id).revision.title).toBe('Independent');
    expect(doc(id).revision.id).not.toBe(published.revision.id);
    await deleteTimelineClip(id, 'mine');
    await waitForUndoHistory();
    expect(timeline.rows()).toContainEqual(expect.objectContaining({ restore: expect.anything() }));
    expect((await start()).size).toBe(0);
    expect(readEditorRows(id).draft.captionY).toBe(0.66);
  },
);

it('keeps a concurrent private edit instead of publishing the stale cut when leaving', async () => {
  const { id, published, ended } = await endSharing();
  const copying = syncEditor(ended);
  rename(id, 'Private rename');
  await expect(copying).rejects.toThrow('Draft changed during migration.');
  expect(readEditorRows(id).draft.name).toBe('Private rename');
  expect((await start()).size).toBe(0);
  expect(doc(id).revision.title).toBe('Private rename');
  expect(published.revision.title).not.toBe('Private rename');
});

it('keeps the detached draft editable when publication fails and retries migration on launch', async () => {
  const { id, published, ended } = await endSharing();
  publish.mockImplementationOnce(() => {
    throw new Error('disk full');
  });
  await expect(syncEditor(ended)).rejects.toThrow(/disk full/);
  expect(readEditorLink(published.revision.id)?.left).toBe(true);
  expect(findEditorProject(id)).toBeUndefined();
  await record(id, 'private');
  expect(readEditorRows(id).clips.map((c) => c.id)).toEqual(['mine', 'private']);
  expect((await start()).size).toBe(0);
  expect(doc(id).revision.beats.map((b) => b.id)).toEqual(['mine', 'private']);
  expect(published.revision.beats.map((b) => b.id)).toEqual(['mine']);
});

it('can restore a private Timeline deletion after eviction from the local replay stack', async () => {
  await start();
  const id = await createDraft();
  await record(id, 'left');
  await record(id, 'deleted');
  await record(id, 'right');
  const path = readEditorRows(id).clips[1].originalFilename;
  await deleteTimelineClip(id, 'deleted');
  await waitForUndoHistory();
  db.update(drafts).set({ undoHistory: null }).where(eq(drafts.id, id)).run();
  new File(absolutize(path)).delete();
  rename(id, 'Keep the newer name');
  const timeline = personalHistory(id);
  const key = deletionKey(timeline.rows());
  await timeline.restore(key);
  expect(readEditorRows(id).clips.map((c) => c.id)).toEqual(['left', 'deleted', 'right']);
  expect(new File(absolutize(path)).textSync()).toBe('footage:deleted');
  expect(doc(id).revision.title).toBe('Keep the newer name');
  expect(doc(id).revision.activity?.at(-1)?.kind).toBe('restore');
  expect(JSON.parse(readEditorRows(id).draft.undoHistory!).past).toHaveLength(1);
  await expect(timeline.restore(key)).rejects.toThrow('no longer available');
  expect((await start()).size).toBe(0);
  expect(doc(id).revision.activity?.filter((e) => e.kind === 'delete')).toHaveLength(1);
});

it.each(['readable', 'damaged'])(
  'sets aside a damaged private folder with a %s previous revision before restoring the same ID',
  async (fallback) => {
    await start();
    rename('test', 'Before restore');
    const { id, beats } = doc('test').revision;
    const folder = projectFolder(id);
    const current = new File(folder, 'pulse.yaml');
    const previous = new File(folder, 'pulse.yaml.previous');
    current.write('damaged current revision');
    if (fallback === 'damaged') previous.write('damaged previous revision');
    const backup = previous.textSync();
    const history = new Directory(folder, 'history');
    history.create();
    new File(history, 'retained-update').write('keep this update');
    stop?.();
    db.delete(localSettings).run();
    rename('test', 'Restored snapshot');
    pendingDocumentRetirement().write('123');
    expect((await start()).size).toBe(0);
    expect(pendingDocumentRetirement().exists).toBe(false);
    expect(doc('test').revision.title).toBe('Restored snapshot');
    const [archive] = new Directory(documentDir(), 'previous-libraries').list();
    if (!(archive instanceof Directory)) throw new Error('Missing old library');
    const saved = new Directory(archive, id);
    expect(new File(saved, 'pulse.yaml').textSync()).toBe('damaged current revision');
    expect(new File(saved, 'pulse.yaml.previous').textSync()).toBe(backup);
    expect(new File(saved, 'history', 'retained-update').textSync()).toBe('keep this update');
    expect(new File(saved, 'media', beats[0].assetId).textSync()).toBe(fileA);
    await record('test', 'after-restore');
    expect((await start()).size).toBe(0);
    expect(doc('test').revision.beats.at(-1)?.id).toBe('after-restore');
  },
);

it('keeps a verified room recovery revision available beside a restored private draft', async () => {
  await start();
  const shared = db.transaction(() => enrollDocument('test', owner));
  const { id } = shared.revision;
  shared.commit(['renameProject', 'Later room cut']);
  new File(projectFolder(id), 'pulse.yaml').write('damaged room');
  stop?.();
  db.delete(localSettings).run();
  rename('test', 'Restored snapshot');
  pendingDocumentRetirement().write('123');
  expect((await start()).size).toBe(0);
  expect(doc('test').revision.id).not.toBe(id);
  expect(doc('test').revision.title).toBe('Restored snapshot');
  const retained = PulseDocument.open(projectFolder(id));
  expect(retained.recovered).toBe(true);
  expect(retained.revision.owner).toEqual(owner);
  expect(() => retained.commit(['renameProject', 'Stale'])).toThrow('read-only');
});

it('resumes setting aside previous documents before discovering a restored library', async () => {
  await start();
  const id = await createDraft({ name: 'Removed by backup restore' });
  const earlier = doc('test').revision;
  stop?.();
  db.delete(localSettings).run();
  db.delete(drafts).where(eq(drafts.id, id)).run();
  rename('test', 'Restored snapshot');
  pendingDocumentRetirement().write('123');
  const move = Directory.prototype.moveSync;
  let moved = 0;
  const interrupted = jest.spyOn(Directory.prototype, 'moveSync').mockImplementation(function (
    this: Directory,
    dest,
  ) {
    if (moved === 1) throw new Error('Interrupted retirement');
    move.call(this, dest);
    moved++;
  });
  try {
    await expect(start()).rejects.toThrow('Interrupted retirement');
    expect(moved).toBe(1);
    expect(pendingDocumentRetirement().exists).toBe(true);
    expect(publish).toHaveBeenCalledTimes(2);
  } finally {
    interrupted.mockRestore();
  }
  expect((await start()).size).toBe(0);
  expect(pendingDocumentRetirement().exists).toBe(false);
  expect(doc('test').revision.title).toBe('Restored snapshot');
  expect(doc('test').revision.revision).not.toBe(earlier.revision);
  expect((await start()).size).toBe(0);
  expect(db.select({ id: drafts.id }).from(drafts).all()).toEqual([{ id: 'test' }]);
});

it('recovers an enrolled guest’s own Undo from the shared document without taking over the owner’s stack', async () => {
  await start();
  const draftId = await createDraft();
  await record(draftId, 'opening');
  await record(draftId, 'interview');
  await deleteTimelineClip(draftId, 'interview');
  await waitForUndoHistory();
  const published = db.transaction(() => enrollDocument(draftId, owner));
  const { id } = published.revision;
  const access = {
    ...owned(id, owner),
    hosting: false,
    self: { ...key(), name: 'Sam', role: 'editor' as const },
  };
  async function reopenGuest() {
    room?.dispose();
    clearProjection();
    await start();
    room = new Room(
      { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
      {
        list: () => [id],
        access: () => access,
        save: jest.fn(),
        media: originals,
        open: () => PulseDocument.open(projectFolder(id)),
        join: () => {
          throw new Error('unexpected join');
        },
      },
    );
    room.restore(access);
    const { link } = await syncEditor(room);
    return { guest: room, link: link! };
  }
  const { guest, link } = await reopenGuest();
  expect(readEditorRows(link.draftId).draft.undoHistory).toBeNull();
  const before = sharedHistoryRows(guest);
  const receipt = before.find((row) => row.restore)!.restore!;
  await restoreSharedBeat(guest, receipt.receiptId);
  // Lose the whole editor projection before the first post-Restore sync.
  const after = doc(link.draftId).revision;
  expect(after.undoByWriter?.[link.writerId].past).toHaveLength(1);
  expect(after.undoByWriter?.[id].past).toHaveLength(3);
  const reopened = await reopenGuest();
  expect(reopened.link.writerId).toBe(link.writerId);
  const restored = readEditorRows(reopened.link.draftId);
  expect(restored.clips).toHaveLength(2);
  expect(JSON.parse(restored.draft.undoHistory!).past).toEqual([
    { kind: 'added', ids: [restored.clips[1].id], taken: null },
  ]);
  expect(doc(reopened.link.draftId).revision.activity).toEqual(after.activity);
});

it('retains Restore when a long caption no longer fits both the live checkpoint and the old deletion', async () => {
  const captionEdit = JSON.stringify({
    file: fileA,
    words: [{ ...words[0], text: 'a'.repeat(1_100_000) }],
  });
  await deleteTimelineClip('test', 'a');
  await waitForUndoHistory();
  // A valid legacy stack can fit its deleted clip, but not a second copy in the live cut.
  const legacy = JSON.parse(readEditorRows('test').draft.undoHistory!);
  legacy.past[0].splits[0].before.rows[0].captionEdit = captionEdit;
  db.update(drafts)
    .set({ undoHistory: JSON.stringify(legacy) })
    .where(eq(drafts.id, 'test'))
    .run();
  expect((await start()).size).toBe(0);
  const timeline = personalHistory('test');
  interruptAfterPublication();
  await expect(timeline.restore(deletionKey(timeline.rows()))).rejects.toThrow(
    'Interrupted after publication',
  );
  expect((await start()).size).toBe(0);
  const { clips, draft } = readEditorRows('test');
  expect(clips[0].captionEdit).toBe(captionEdit);
  expect(JSON.parse(draft.undoHistory!).past).toEqual([{ kind: 'added', ids: ['a'], taken: null }]);
}, 15000);

it('counts a missing playback copy against the Redo media limit using its saved original', async () => {
  await start();
  const id = await createDraft();
  await record(id, 'large');
  const path = readEditorRows(id).clips[0].originalFilename;
  await deleteTimelineClip(id, 'large');
  await waitForUndoHistory();
  db.update(drafts).set({ undoHistory: null }).where(eq(drafts.id, id)).run();
  new File(absolutize(path)).delete();
  const timeline = personalHistory(id);
  const key = deletionKey(timeline.rows());
  const before = doc(id).revision;
  const asset = before.activity!.at(-1)!.deleted!.assetId;
  const size = Object.getOwnPropertyDescriptor(File.prototype, 'size')!.get!;
  const mock = jest.spyOn(File.prototype, 'size', 'get').mockImplementation(function (this: File) {
    return this.name === asset ? HISTORY_MAX_MEDIA_BYTES + 1 : size.call(this);
  });
  try {
    await expect(timeline.restore(key)).rejects.toThrow(/too large.*Undo/i);
    expect(doc(id).revision).toEqual(before);
    expect(readEditorRows(id).clips).toEqual([]);
  } finally {
    mock.mockRestore();
  }
  await timeline.restore(key);
  expect(readEditorRows(id).clips[0].id).toBe('large');
});

function shareDraft(draftId: string) {
  const id = findEditorProject(draftId)!;
  const published = db.transaction(() => enrollDocument(draftId, owner));
  const active = new Room(
    { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
    {
      list: () => [id],
      access: () => owned(id, owner),
      save: jest.fn(),
      media: originals,
      open: () => PulseDocument.open(projectFolder(id)),
      join: () => {
        throw new Error('unexpected join');
      },
    },
  );
  active.useNew(published);
  return active;
}

it.each([
  ['private', 'caption'],
  ['shared', 'caption'],
  ['private', 'transcript'],
  ['shared', 'transcript'],
])(
  'rejects %s Restore before publication when the restored %s prevents replay',
  async (mode, payload) => {
    await deleteTimelineClip('test', 'a');
    await waitForUndoHistory();
    const legacy = JSON.parse(readEditorRows('test').draft.undoHistory!);
    const removed = legacy.past[0].splits[0].before;
    const longWords = [{ t0: 0, t1: 1, text: 'a'.repeat(1_100_000) }];
    if (payload === 'caption')
      removed.rows[0].captionEdit = JSON.stringify({ file: fileA, words: longWords });
    else removed.transcripts[0].words = JSON.stringify(longWords);
    db.update(drafts)
      .set({ undoHistory: JSON.stringify(legacy) })
      .where(eq(drafts.id, 'test'))
      .run();
    expect((await start()).size).toBe(0);
    // The deletion outlives its old replay step. A transcript only counts
    // when Undo must save the restored beat for Redo.
    db.transaction((tx) => {
      tx.update(drafts).set({ undoHistory: null }).where(eq(drafts.id, 'test')).run();
      const captionEdit = JSON.stringify({
        file: fileB,
        words: [{ t0: 550, t1: 551, text: 'b'.repeat(1_200_000) }],
      });
      tx.update(segments).set({ captionEdit }).where(eq(segments.id, 'b')).run();
    });
    await record('test', 'later');
    if (mode === 'shared') room = shareDraft('test');
    const timeline = personalHistory('test');
    const key = deletionKey(room ? sharedHistoryRows(room) : timeline.rows());
    const before = readEditorRows('test');
    const { id, revision } = doc('test').revision;
    const link = readEditorLink(id);
    expect(JSON.parse(before.draft.undoHistory!).past).toMatchObject([
      { kind: 'added', ids: ['later'] },
    ]);
    publish.mockClear();
    await expect(room ? restoreSharedBeat(room, key) : timeline.restore(key)).rejects.toThrow(
      /too large.*Undo/i,
    );
    expect(publish).not.toHaveBeenCalled();
    expect(readEditorRows('test')).toEqual(before);
    expect(readEditorLink(id)).toEqual(link);
    expect(doc('test').revision.revision).toBe(revision);
    if (room) expect(room.getSnapshot().current!.revision.revision).toBe(revision);
  },
  30000,
);

it.each(['private', 'shared', 'shared with a later edit'])(
  'recovers Restore and earlier Undo after an interruption between publication and projection (%s)',
  async (mode) => {
    await start();
    const draftId = await createDraft();
    await record(draftId, 'opening');
    await record(draftId, 'interview');
    await deleteTimelineClip(draftId, 'interview');
    await waitForUndoHistory();
    const id = findEditorProject(draftId)!;
    if (mode !== 'private') room = shareDraft(draftId);
    const timeline = personalHistory(draftId);
    const key = deletionKey(room ? sharedHistoryRows(room) : timeline.rows());
    interruptAfterPublication();
    await expect(room ? restoreSharedBeat(room, key) : timeline.restore(key)).rejects.toThrow(
      'Interrupted after publication',
    );
    expect(readEditorRows(draftId).clips).toHaveLength(1);
    expect(readEditorLink(id)!.restoring).toBeUndefined();
    const saved = doc(draftId).revision;
    expect(saved.beats).toHaveLength(2);
    expect(saved.undoByWriter?.[id].past).toHaveLength(4);
    expect(saved.undoByWriter?.[id].past.at(-1)).toMatchObject({
      kind: 'added',
      ids: ['interview'],
    });
    expect((await start()).size).toBe(0);
    if (room) {
      room.restore(owned(id, owner));
      if (mode === 'shared with a later edit') room.edit(['rename', 'opening', 'New title']);
      await syncEditor(room);
      await syncEditor(room);
    }
    expect(readEditorRows(draftId).clips).toHaveLength(2);
    expect(JSON.parse(readEditorRows(draftId).draft.undoHistory!).past).toHaveLength(4);
    const session = editorUndoSession(draftId);
    const failed = jest.fn();
    const close = session.open(failed);
    try {
      for (const count of [1, 2]) {
        expect(await runRecorderHistory(draftId, session.store, 'undo', failed)).toBe(true);
        await waitForUndoHistory();
        expect(readEditorRows(draftId).clips).toHaveLength(count);
        if (mode === 'shared with a later edit')
          expect(readEditorRows(draftId).clips[0].title).toBe('New title');
      }
      expect(failed).not.toHaveBeenCalled();
    } finally {
      close();
      await waitForUndoHistory();
    }
  },
);

it('lists only active personal drafts and rooms hosted by the local owner, using document IDs', async () => {
  await start();
  const project = doc('test').revision.id;
  const list = () => ownedPulses((id) => (id === project ? room : undefined), owner.id);
  await createDraft({ name: 'Empty' });
  const host = await createDraft({ name: 'Host app' });
  await record(host, 'embedded');
  db.update(drafts).set({ createdVia: 'host' }).where(eq(drafts.id, host)).run();
  db.insert(localSettings)
    .values({ key: 'nearby.editor.' + 'e'.repeat(32), value: '{' })
    .run();
  expect(list()).toEqual([
    {
      id: project,
      title: 'Original',
      lastModified: expect.any(Number),
      segmentCount: 2,
      durationMs: expect.any(Number),
      hasThumbnail: false,
    },
  ]);
  expect(ownedPulses(() => undefined, owner.id, 'a'.repeat(32))).toEqual([]);
  const published = db.transaction(() => enrollDocument('test', owner));
  // Do not assume an orphaned or still-restoring shared draft belongs to this installation.
  expect(list()).toEqual([]);
  const access = owned(project, owner);
  room = new Room(
    { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
    {
      list: () => [],
      access: () => access,
      save: jest.fn(),
      media: originals,
      open: () => published,
      join: () => {
        throw new Error('unexpected join');
      },
    },
  );
  room.restore(access);
  expect(list().map(({ id }) => id)).toEqual([project]);
  expect(ownedPulses(() => room, 'c'.repeat(32))).toEqual([]);
  await room.setHosting(false);
  expect(list()).toEqual([]);
  for (const role of ['editor', 'host'] as const) {
    room.restore({ ...access, self: { ...key(), role, name: 'Guest' } });
    expect(list()).toEqual([]);
  }
  room.restore({ ...access, left: true });
  expect(list()).toEqual([]);
});

it('selects the right draft when local Collaborate races a pull, and rechecks consent before enrollment', async () => {
  jest.useFakeTimers({ doNotFake: ['setImmediate'] });
  jest.doMock('react-native', () => ({ AppState: { addEventListener: jest.fn() } }));
  jest.doMock('./local-access', () => ({
    ownerId: () => owner.id,
    localStore: { access: () => null, save: jest.fn(), list: () => [], media: originals },
  }));
  try {
    const { sharing } = jest.requireActual<typeof import('./sharing')>('./sharing');
    stop = (await sharing.startDocuments()).stop;
    const other = await createDraft({ name: 'Other' });
    await record(other, 'other');
    await waitForUndoHistory();
    await sharing.create('test', owner.name);
    expect(sharing.getSnapshot().current?.id).toBe(findLinkedProject('test'));
    const project = findEditorProject(other)!;
    let granted = true;
    const cancelled = sharing.offerLinked(project, () => granted);
    granted = false;
    await expect(cancelled).rejects.toThrow();
    expect(readEditorLink(project)?.personal).toBe(true);
    const remote = sharing.offerLinked(project, () => true);
    const local = sharing.create(other, owner.name);
    const [code] = await Promise.all([remote, local]);
    expect(sharing.getSnapshot().current?.id).toBe(project);
    expect(sharing.getSnapshot().projects).toHaveLength(2);
    sharing.cancelInvitation(project, code);
  } finally {
    jest.useRealTimers();
  }
});

it('matches the Home duration and reads only a bounded local cover for the requested owner draft', async () => {
  await start();
  const project = doc('test').revision.id;
  const cover = 'drafts/test/segments/legacy.thumb.jpg';
  const file = new File(absolutize(cover));
  file.write(Uint8Array.of(255, 216, 255, 0));
  db.update(segments)
    .set({ thumbnail: cover, editedDurationMs: 1275, holdEndMs: 400 })
    .where(eq(segments.draftId, 'test'))
    .run();
  const fetch = () => ownedThumbnail(() => undefined, owner.id, project);
  const list = () => ownedPulses(() => undefined, owner.id);
  expect(list()[0]).toMatchObject({ segmentCount: 2, durationMs: 3350, hasThumbnail: true });
  expect(JSON.stringify(list())).not.toContain('legacy');
  expect(fetch()).toBe('/9j/AA==');
  expect(ownedThumbnail(() => undefined, owner.id, 'a'.repeat(32))).toBeUndefined();
  file.write(new Uint8Array(100_000));
  expect(fetch()).toBeUndefined();
  file.write('non-jpeg');
  expect(fetch()).toBeUndefined();
  db.update(segments).set({ thumbnail: 'drafts/other/segments/legacy.thumb.jpg' }).run();
  expect(list()[0].hasThumbnail).toBe(false);
  expect(fetch()).toBeUndefined();
});

it('rebuilds the chosen hook, stand-up links and one-step Undo from the offline document', async () => {
  await start();
  const id = await createDraft({ tutorFormat: 'stand-up' });
  await record(id, 'intro');
  await record(id, 'proof');
  db.update(segments)
    .set({ sourceDraftId: 'pr', sourceSegmentId: 'demo' })
    .where(eq(segments.id, 'proof'))
    .run();
  await promoteHook(id, 'proof');
  await waitForUndoHistory();
  const saved = doc(id).revision;
  expect(projectMetadata(saved.editor)?.tutorFormat).toBe('stand-up');
  expect(beatMetadata(saved.beats[0].editor)).toMatchObject({
    isHook: true,
    source: { draftId: 'pr', segmentId: 'demo' },
  });
  clearProjection();
  expect([...(await start())]).toEqual([]);
  const restoredId = readEditorLink(saved.id)!.draftId;
  const restored = readEditorRows(restoredId);
  expect(restored.draft.tutorFormat).toBe('stand-up');
  expect(restored.clips).toMatchObject([
    { id: 'proof', isHook: true, sourceDraftId: 'pr', sourceSegmentId: 'demo' },
    { id: 'intro', isHook: null },
  ]);
  const session = editorUndoSession(restoredId);
  const failed = jest.fn();
  const close = session.open(failed);
  try {
    expect(await runRecorderHistory(restoredId, session.store, 'undo', failed)).toBe(true);
    await waitForUndoHistory();
    expect(readEditorRows(restoredId).clips).toMatchObject([
      { id: 'intro', isHook: null },
      { id: 'proof', isHook: null, sourceDraftId: 'pr', sourceSegmentId: 'demo' },
    ]);
    expect(failed).not.toHaveBeenCalled();
  } finally {
    close();
    await waitForUndoHistory();
  }
});

it('projects a replacement hook through a shared document without retaining the old choice', async () => {
  await start();
  const id = await createDraft({ tutorFormat: 'feature' });
  await record(id, 'intro');
  await record(id, 'proof');
  await promoteHook(id, 'intro');
  room = shareDraft(id);
  await promoteHook(id, 'proof');
  await waitForUndoHistory();
  const markers = () =>
    doc(id).revision.beats.map((beat) => [beat.id, !!beatMetadata(beat.editor)?.isHook]);
  expect(markers()).toEqual([
    ['proof', true],
    ['intro', false],
  ]);
  room.edit(['rename', 'proof', 'What changed']);
  await syncEditor(room);
  expect(readEditorRows(id).clips).toMatchObject([
    { id: 'proof', title: 'What changed', isHook: true },
    { id: 'intro', isHook: null },
  ]);
  expect(markers()).toEqual([
    ['proof', true],
    ['intro', false],
  ]);
});
