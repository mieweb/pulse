import { expect, it } from '@jest/globals';

import { beatDelta, beatSettings } from './editor-delta';
import {
  beatMetadata,
  projectMetadata,
  type BeatMetadata,
  type ProjectMetadata,
} from './editor-metadata';
import { parseManifest, Replica, undoBaseline, type EditorRevision } from './replica';
import { beat, seedReplica } from './replica.fixture';

const snapshot = (r: Replica) => parseManifest(r.save().yaml);
const order = (r: Replica) => r.beats.map((b) => b.id).join('');
const clip = (id: string) => ({ ...beat(id), startMs: 0, endMs: 10000, caption: '' });
const transform = { speed: 1, muted: false, flipped: false, rotation: 0, crop: null };
const settings: BeatMetadata = {
  addedAt: 20,
  label: null,
  voiceoverLineage: null,
  edit: null,
  hold: null,
  bakedFrom: null,
  stillImage: null,
  stabilization: null,
  stabilizationSource: null,
  captionEdit: null,
  transcripts: [],
  spotlights: null,
};
const project: ProjectMetadata = {
  description: null,
  descriptionGenerated: false,
  isSummary: false,
  summaryCutoffAt: null,
  captionY: null,
  burnCaptions: false,
  sourceAudioMuted: false,
  voiceoverMuted: false,
  captionsOff: false,
  lastClipNumber: 1,
  createdAt: 2,
  voiceovers: [],
  merged: null,
};
function voice(id: string): ProjectMetadata['voiceovers'][number] {
  return {
    id,
    sequence: 1,
    name: null,
    assetId: 'f'.repeat(64) + '.m4a',
    startMs: 0,
    recordStartMs: null,
    durationMs: 1000,
    trimStartMs: 0,
    trimEndMs: 1000,
    playbackRate: 1,
    pictureAnchor: null,
    createdAt: 10,
    transcriptModel: null,
    transcriptStatus: null,
    transcriptWords: null,
    captionEdit: null,
    replacedSequence: null,
    replacedTrimEndMs: null,
  };
}
function initial() {
  return Replica.create({
    id: 'pulse',
    title: 'Pulse',
    editor: JSON.stringify(project),
    beats: [{ ...beat('A'), editor: JSON.stringify(settings) }],
  });
}
function send(one: Replica, two: Replica) {
  two.receive(...one.pending, ...one.pending);
  one.receive(...two.pending);
  expect(Replica.open(two.save()).beats).toEqual(Replica.open(one.save()).beats);
  expect(snapshot(one).editor).toEqual(snapshot(two).editor);
}

it('propagates both a chosen frame and its removal to another editor', () => {
  const a = initial();
  const b = Replica.open(a.save());
  const titleCard = JSON.stringify({ kind: 'frame', lineage: 'A', sourceMs: 14 });
  for (const card of [titleCard, undefined]) {
    const before = snapshot(a);
    a.applyEditor(before, { ...before, editor: JSON.stringify({ ...project, titleCard: card }) });
    send(a, b);
    expect(projectMetadata(snapshot(b).editor)?.titleCard).toBe(card);
  }
});

it('binds Undo to the normalized editor result without absorbing unseen peer changes', () => {
  const local = initial();
  local.enableHistory();
  const stale = Replica.open(local.save());
  const before = { ...snapshot(local), writerId: 'phone' };
  const after = {
    ...before,
    editor: JSON.stringify({ ...project, burnCaptions: true }),
    undoHistory: JSON.stringify({ version: 1, past: [], future: [] }),
  };
  local.applyEditor(before, after);
  const saved = snapshot(local);
  expect(saved.editor === after.editor).toBe(false);
  expect(saved.undoAt?.phone).toBe(undoBaseline(saved));
  stale.rename('A', 'Arrived remotely');
  stale.applyEditor(before, after);
  const merged = snapshot(stale);
  expect(merged.undoAt?.phone).toBe(saved.undoAt?.phone);
  expect(merged.undoAt?.phone === undoBaseline(merged)).toBe(false);
});

it('publishes one editor transaction and leaves independent remote placements and names intact', () => {
  const a = seedReplica(),
    b = Replica.open(a.save());
  const before = snapshot(a);
  const [A, B, C, D, E] = before.beats;
  b.rename('A', 'Opening');
  b.placeAfter('C', 'D');
  b.insertAfter(beat('G'), 'B');
  a.applyEditor(before, {
    id: before.id,
    title: 'Shared',
    beats: [E, A, { ...B, startMs: 2000, endMs: 8000 }, C, D, clip('F')],
  });
  expect(a.pending.length).toBe(1);
  send(a, b);
  expect(order(b)).toContain('EABG');
  expect(b.beat('A').title).toBe('Opening');
  expect(b.beat('B').startMs).toBe(2000);
  expect(order(a).indexOf('D') < order(a).indexOf('C')).toBe(true);
  a.undo();
  send(a, b);
  expect(order(b)).toBe('ABGDCE');
  expect(b.beat('A').title).toBe('Opening');
  expect(b.beat('B').startMs).toBe(0);
});

it('merges changes to separate transforms, project fields and narrations with colliding sequences', () => {
  const a = initial(),
    b = Replica.open(a.save());
  const before = snapshot(a);
  a.applyEditor(before, {
    ...before,
    editor: JSON.stringify({ ...project, description: 'Title', voiceovers: [voice('one')] }),
    beats: [
      {
        ...before.beats[0],
        editor: JSON.stringify({ ...settings, edit: { ...transform, muted: true } }),
      },
    ],
  });
  b.applyEditor(before, {
    ...before,
    editor: JSON.stringify({ ...project, burnCaptions: true, voiceovers: [voice('two')] }),
    beats: [
      {
        ...before.beats[0],
        editor: JSON.stringify({ ...settings, edit: { ...transform, speed: 2 } }),
      },
    ],
  });
  send(a, b);
  expect(beatMetadata(a.beat('A').editor)?.edit).toMatchObject({ speed: 2, muted: true });
  expect(a.beat('A').durationMs).toBe(5000);
  const merged = projectMetadata(snapshot(a).editor)!;
  expect(merged).toMatchObject({ burnCaptions: true, description: 'Title' });
  expect(merged.voiceovers.map((t) => [t.id, t.sequence])).toEqual([
    ['one', 1],
    ['two', 2],
  ]);
  a.undo();
  send(a, b);
  expect(projectMetadata(snapshot(b).editor)?.voiceovers).toEqual([voice('two')]);
  expect(beatMetadata(b.beat('A').editor)?.edit).toMatchObject({ speed: 2, muted: false });
});

for (const orientation of [{ rotation: 1 }, { flipped: true }]) {
  const operation = 'rotation' in orientation ? 'rotation' : 'flip';
  it(`keeps an offline crop with its frame across a concurrent ${operation}, Undo and Redo`, () => {
    const a = initial();
    const b = Replica.open(a.save());
    const before = snapshot(a);
    const crop = { x: 0, y: 0.2, w: 0.3, h: 0.7 };
    const cropped = { ...transform, crop, speed: 2 };
    const oriented = { ...transform, ...orientation, muted: true };
    const apply = (device: Replica, edit: BeatMetadata['edit']) =>
      device.applyEditor(before, {
        ...before,
        beats: [{ ...before.beats[0], editor: JSON.stringify({ ...settings, edit }) }],
      });
    const sync = () => {
      send(a, b);
      return beatMetadata(a.beat('A').editor)!.edit!;
    };
    apply(a, cropped);
    apply(b, oriented);
    const merged = sync();
    const winner = merged.crop ? a : b;
    expect(merged).toEqual(winner === a ? { ...cropped, muted: true } : { ...oriented, speed: 2 });
    winner.undo();
    expect(sync()).toEqual(winner === a ? oriented : cropped);
    winner.redo();
    expect(sync()).toEqual(merged);
  });
}

it('resets the complete frame without clearing an independent mute or changing legacy replay', () => {
  const seed = { ...settings, edit: { ...transform, rotation: 1 } };
  const reset = beatDelta(seed, settings);
  const prior = { fields: {}, edit: { flipped: true, muted: true } };
  const replay = (changes: Parameters<typeof beatSettings>[1]) =>
    beatMetadata(beatSettings(JSON.stringify(seed), changes))?.edit;
  expect(replay([prior])).toEqual({ ...seed.edit, flipped: true, muted: true });
  expect(replay([prior, reset])).toEqual({ ...transform, muted: true });
  expect(replay([reset])).toBe(null);
});

it('preserves unseen caption text, conflicting trims and insertions when staging races a remote save', () => {
  const a = Replica.create({ id: 'p', title: 'p', beats: [{ ...beat('A'), caption: 'middle' }] });
  const b = Replica.open(a.save());
  const before = { ...snapshot(a), submission: 'first' };
  b.setCaption('A', 'new middle');
  b.trim('A', 100, 9000);
  b.insertAfter(beat('B'), 'A');
  a.receive(...b.pending);
  const after = {
    ...before,
    beats: [{ ...before.beats[0], startMs: 200, endMs: 8000, caption: 'middle too' }],
  };
  a.applyEditor(before, after);
  expect(a.pending.length).toBe(1);
  send(a, b);
  expect(order(a)).toBe('AB');
  expect(b.beat('A').caption).toBe('new middle too');
  expect(b.beat('A').conflicts.length).toBe(2);
  expect(a.atHistory(before.history).beats).toEqual(before.beats);
  const reopened = Replica.open(a.save());
  const revision = snapshot(reopened);
  reopened.applyEditor(before, after);
  expect(snapshot(reopened)).toEqual(revision);
  a.undo();
  send(a, b);
  expect(b.beat('A')).toMatchObject({
    caption: 'new middle',
    startMs: 100,
    endMs: 9000,
    conflicts: [],
  });
});

it('restores only this editor’s removal after restart and preserves late changes on the hidden beat', () => {
  const a = seedReplica(),
    b = Replica.open(a.save());
  const before = snapshot(a);
  const hidden = { ...before, beats: before.beats.slice(1) };
  a.applyEditor({ ...before, writerId: 'a' }, hidden);
  b.rename('A', 'Late');
  b.applyEditor({ ...before, writerId: 'b' }, hidden);
  send(a, b);
  const reopened = Replica.open(a.save());
  reopened.applyEditor({ ...snapshot(reopened), writerId: 'a' }, before);
  send(reopened, b);
  expect(order(b)).toBe('BCDE');
  b.applyEditor({ ...snapshot(b), writerId: 'b' }, before);
  send(reopened, b);
  expect(order(reopened)).toBe('ABCDE');
  expect(reopened.beat('A').title).toBe('Late');
});

it('keeps source-specific trim history across replacement, subsequent trim and undo', () => {
  const a = initial();
  a.trim('A', 1000, 8000);
  const before = snapshot(a);
  const after: EditorRevision = {
    ...before,
    beats: [
      {
        ...before.beats[0],
        assetId: 'other-movie',
        sourceDurationMs: 5000,
        startMs: 50,
        endMs: 4600,
      },
    ],
  };
  a.applyEditor(before, after);
  expect(a.beat('A')).toMatchObject({ assetId: 'other-movie', startMs: 50, endMs: 4600 });
  a.trim('A', 1000, 2500);
  expect(Replica.open(a.save()).beat('A').endMs).toBe(2500);
  a.undo();
  expect(a.beat('A').endMs).toBe(4600);
  a.undo();
  expect(a.beat('A')).toMatchObject({ assetId: 'asset-A', startMs: 1000, endMs: 8000 });
});

it('fails closed on foreign projects, duplicate beats, unsafe metadata or invalid source windows', () => {
  const a = initial();
  const before = snapshot(a);
  expect(() => a.applyEditor(before, { ...before, id: 'another' })).toThrow('Wrong Pulse');
  expect(() =>
    a.applyEditor(before, { ...before, beats: [...before.beats, ...before.beats] }),
  ).toThrow('Duplicate');
  expect(() =>
    a.applyEditor(before, { ...before, editor: JSON.stringify({ ...project, token: 'private' }) }),
  ).toThrow('settings');
  expect(() =>
    a.applyEditor(
      { ...before, submission: 'retry' },
      {
        ...before,
        title: 'Do not apply',
        beats: [clip('F'), { ...before.beats[0], endMs: 10001 }],
      },
    ),
  ).toThrow('cut');
  expect(snapshot(a)).toEqual(before);
  expect(a.pending.length).toBe(0);
  a.applyEditor({ ...before, submission: 'retry' }, { ...before, title: 'Corrected' });
  expect(snapshot(a).title).toBe('Corrected');
});

it('replays a mixed insertion, deletion and trim exactly once after an interrupted save', () => {
  const a = seedReplica();
  const before = { ...snapshot(a), submission: 'submit-once', writerId: 'phone' };
  const after = {
    ...before,
    beats: [clip('F'), { ...before.beats[0], endMs: 7000 }, ...before.beats.slice(2)],
  };
  a.applyEditor(before, after);
  const saved = snapshot(a);
  const reopened = Replica.open(a.save());
  reopened.applyEditor(before, after);
  expect(snapshot(reopened)).toEqual(saved);
  expect(reopened.pending.length).toBe(1);
  expect(order(reopened)).toBe('FACDE');
  a.undo();
  const undone = snapshot(a);
  a.applyEditor(before, after);
  expect(snapshot(a)).toEqual(undone);
  expect(order(a)).toBe('ABCDE');
});

it('ignores reordered metadata keys and emits no empty edits', () => {
  const a = initial();
  const before = snapshot(a);
  a.applyEditor(before, {
    ...before,
    editor: JSON.stringify(Object.fromEntries(Object.entries(project).reverse())),
    beats: [
      {
        ...before.beats[0],
        editor: JSON.stringify(Object.fromEntries(Object.entries(settings).reverse())),
      },
    ],
  });
  expect(snapshot(a)).toEqual(before);
});

it('keeps a concurrent rename when a narrator unmutes the same take and when deletion is undone', () => {
  const take = voice('intro');
  const editor = (voiceovers: ProjectMetadata['voiceovers']) =>
    JSON.stringify({ ...project, voiceovers });
  const a = Replica.create({
    id: 'p',
    title: 'p',
    editor: editor([{ ...take, muted: true, recordingId: 'before' }]),
    beats: [beat('A')],
  });
  const b = Replica.open(a.save());
  const before = snapshot(a);
  a.applyEditor(before, { ...before, editor: editor([take]) });
  b.applyEditor(before, {
    ...before,
    editor: editor([{ ...take, muted: true, recordingId: 'before', name: 'Arrival' }]),
  });
  send(a, b);
  expect(projectMetadata(snapshot(a).editor)?.voiceovers).toEqual([{ ...take, name: 'Arrival' }]);
  const next = snapshot(a);
  a.applyEditor(next, { ...next, editor: editor([]) });
  b.applyEditor(next, { ...next, editor: editor([{ ...take, name: 'Opening' }]) });
  send(a, b);
  expect(projectMetadata(snapshot(a).editor)?.voiceovers).toEqual([]);
  a.undo();
  send(a, b);
  expect(projectMetadata(snapshot(a).editor)?.voiceovers).toEqual([{ ...take, name: 'Opening' }]);
});

it('clears a previously designated hook when another beat is promoted', () => {
  const first = { ...settings, isHook: true };
  const changed = beatSettings(JSON.stringify(first), [beatDelta(first, settings)]);
  expect(beatMetadata(changed)?.isHook).toBe(false);
});
