// PULSE_INTEGRATION=1 npx jest --runInBand history-size
// Exercise real recording, editor and Undo writes. Each edit finishes before the next,
// so coalescing cannot hide checkpoint growth as the oldest step starts rolling off.
import { expect, it, jest } from '@jest/globals';
import { randomUUID } from 'node:crypto';

import '@/test-support/project-cut-fixture';
import { Directory, File } from 'expo-file-system';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { db } from '@/db/client';
import { addSegment, createDraft } from '@/db/drafts';
import { findEditorProject } from '@/db/editor-link';
import { HISTORY_MAX_STEPS } from '@/db/persisted-history';
import { drafts, localSettings } from '@/db/schema';
import { flushDraftWrites, writeEdit } from '@/features/editor/draft-writes';
import { editorUndoSession } from '@/features/editor/persistent-editor-history';
import { absolutize } from '@/utils/file-store';
import { PulseDocument } from './document';
import { readEditorRows } from './draft-bridge';
import { beatMetadata } from './editor-metadata';
import { originals, projectFolder } from './originals';
import { parseManifest, Replica, type EditorRevision, type Manifest } from './replica';
import { Room } from './room';
import { rewindTimeline } from './timeline-change';
import { enrollDocument, startWorkingDocuments } from './working-documents';

jest.mock('@/features/transcription/clip-queue', () => ({ dropClipJobs: () => {} }));
jest.mock('@/core/commit-pulse-revision', () => ({
  commitPulseRevision(uri: string, expected: string | null, next: string) {
    const { File } = jest.requireActual<typeof import('@/test-support/expo-fs-node')>(
      '@/test-support/expo-fs-node',
    );
    const current = new File(uri, 'pulse.yaml');
    if ((current.exists ? current.textSync() : null) !== expected)
      throw new Error('Stale document');
    if (current.exists) current.copySync(new File(uri, 'pulse.yaml.previous'));
    current.write(next);
  },
  hashPulseFileSync(uri: string) {
    const { createHash } = jest.requireActual<typeof import('node:crypto')>('node:crypto');
    const { readFileSync } = jest.requireActual<typeof import('node:fs')>('node:fs');
    return createHash('sha256')
      .update(readFileSync(new URL(uri)))
      .digest('hex');
  },
}));
jest.mock('./nearby', () => ({ nearby: { available: false } }));

function measure(folder: Directory, label: string) {
  const history = new Directory(folder, 'history');
  const records = history.exists ? history.list() : [];
  const sizes = {
    yamlBytes: new File(folder, 'pulse.yaml').size,
    previousYamlBytes: new File(folder, 'pulse.yaml.previous').size,
    yjsFiles: records.length,
    yjsBytes: records.reduce((n, file) => n + (file instanceof File ? file.size : 0), 0),
  };
  console.log(label, sizes);
  return sizes;
}

const speed = (n: number) => 1.1 + Math.floor(n / 10) * 0.1;

// A list of labels alone would pass a row count check. Recover every actual speed,
// including the first 40 speed changes which have fallen off the local Undo stack.
function rewindToCreation(revision: Manifest) {
  let cut: EditorRevision = revision;
  const entries = revision.activity!;
  for (let i = entries.length - 1; i >= 0; i--) {
    const n = i - 10;
    if (n >= 0) expect(beatMetadata(cut.beats[n % 10].editor)?.edit?.speed).toBeCloseTo(speed(n));
    else expect(cut.beats).toHaveLength(i + 1);
    expect(entries[i].change).toBeDefined();
    cut = rewindTimeline(cut, entries[i].change!);
  }
  expect(cut.beats).toEqual([]);
}

async function edit(draftId: string, folder: Directory, label: string) {
  const session = editorUndoSession(draftId);
  const failed = jest.fn();
  const close = session.open(failed);
  try {
    for (let n = 0; n < 140; n++) {
      const { clips, draft } = readEditorRows(draftId);
      session.store.record(
        {
          clips: clips.map((row) => ({ id: row.id, editKey: row.editState })),
          captions: new Map(clips.map((row) => [row.id, row.captionEdit])),
          captionY: draft.captionY,
        },
        null,
      );
      writeEdit(
        clips[n % 10].id,
        JSON.stringify({
          startMs: 0,
          endMs: 3000,
          rotation: 0,
          flipped: false,
          crop: null,
          muted: false,
          speed: speed(n),
        }),
        draftId,
      );
      await flushDraftWrites();
      await waitForUndoHistory();
      if (n === 89) measure(folder, label + ' at 100 steps');
    }
  } finally {
    close();
    await waitForUndoHistory();
  }
  expect(failed).not.toHaveBeenCalled();
}

const benchmark = process.env.PULSE_INTEGRATION === '1' ? it : it.skip;
benchmark.each(['private', 'shared'])(
  'retains all 150 edits with bounded checkpoint growth on a %s Pulse',
  async (mode) => {
    db.delete(drafts).run();
    db.delete(localSettings).run();
    const room = new Room(
      { start: jest.fn(), stop: jest.fn(), send: jest.fn() },
      {
        list: () => [],
        access: () => null,
        save: jest.fn(),
        media: originals,
        open: (id) => PulseDocument.open(projectFolder(id)),
        join: () => {
          throw new Error('Unexpected join');
        },
      },
    );
    const { stop, failures } = await startWorkingDocuments(() => room);
    try {
      expect(failures.size).toBe(0);
      const draftId = await createDraft({ name: 'Private Pulse' });
      const id = findEditorProject(draftId)!;
      const folder = projectFolder(id);
      const enroll = () =>
        room.useNew(
          db.transaction(() => enrollDocument(draftId, { id: 'b'.repeat(32), name: 'Alex' })),
        );
      const ids = Array.from({ length: 10 }, () => randomUUID());
      for (const beat of ids) {
        const originalFilename = 'drafts/' + draftId + '/segments/' + beat + '.mov';
        const file = new File(absolutize(originalFilename));
        file.parentDirectory.create({ intermediates: true, idempotent: true });
        file.write('footage:' + beat);
        await addSegment(draftId, { id: beat, originalFilename, durationMs: 3000 });
        await waitForUndoHistory();
        // A first recording is required to start collaboration.
        if (mode === 'shared' && beat === ids[0]) enroll();
      }
      measure(folder, mode + ' after 10 recordings');
      await edit(draftId, folder, mode);
      const before = PulseDocument.open(folder).revision;
      expect(before.activity?.map((item) => item.beatId)).toEqual(
        Array.from({ length: 150 }, (_, i) => ids[i % ids.length]),
      );
      expect(before.undoByWriter?.[id].past).toHaveLength(HISTORY_MAX_STEPS);
      if (mode === 'private') {
        expect(measure(folder, 'private at 150 steps').yjsFiles).toBe(0);
        expect(new Directory(folder, 'history').exists).toBe(false);
        rewindToCreation(before);
        enroll();
      }
      const size = measure(folder, mode === 'private' ? 'at first share' : 'shared at 150 steps');
      // The original fixed-offset chunks wrote 15.96 MB for these 150 edits.
      expect(size.yjsBytes).toBeGreaterThan(0);
      expect(size.yjsBytes).toBeLessThan(4 * 1024 * 1024);
      const doc = PulseDocument.open(folder);
      const [seed, ...updates] = doc.revision.history;
      const guest = Replica.fromUpdate(doc.update(seed));
      guest.receive(...updates.reverse().map((key) => doc.update(key)));
      const received = parseManifest(Replica.open(guest.save()).toYAML());
      expect(received.activity).toEqual(before.activity);
      expect(received.undoByWriter).toEqual(before.undoByWriter);
      expect(received.beats).toEqual(before.beats);
      // Both runs have a single editor. The guest can walk the whole sequence
      // regardless of when the owner first tapped Collaborate.
      rewindToCreation(received);
    } finally {
      stop();
      room.dispose();
    }
  },
  120_000,
);
