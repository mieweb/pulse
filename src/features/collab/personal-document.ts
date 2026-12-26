import { stringify } from 'yaml';

import type { Command } from './document';
import { playbackDuration, projectMetadata, referencedAssets } from './editor-metadata';
import { decodePortableHistory } from './portable-history';
import {
  digest,
  unchangedOrder,
  undoBaseline,
  type EditorRevision,
  type InlineHistory,
  type Manifest,
} from './replica';
import {
  activityEntry,
  archivedBeat,
  checkAnchors,
  editorActivity,
  validateSharedHistory,
  type SharedActivity,
} from './shared-activity';
import { timelineChange } from './timeline-change';

type Cut = Pick<EditorRevision, 'id' | 'title' | 'editor' | 'beats'>;
type History = Omit<InlineHistory, 'assets'>;

// Version 2 has no room, peer identities, delivery receipts or external change records.
// Keep the original imported stack only when it predates the journal. The current replay
// cursor can initially refer to that same stack without writing a second copy.
type Personal = Cut & {
  format: 'pulse-document';
  version: 2;
  history: SharedActivity[];
  priorHistory?: History;
  undo?: History | 'priorHistory';
  undoAt?: string;
};

function inline(data: History): InlineHistory {
  return { ...data, assets: decodePortableHistory(JSON.stringify(data)).assets };
}

function portableStack({ assets: _assets, ...data }: InlineHistory): History {
  return data;
}

function cut({ id, title, editor, beats }: Cut): Cut {
  if (
    typeof id !== 'string' ||
    !/^[a-f0-9]{32}$/.test(id) ||
    typeof title !== 'string' ||
    !projectMetadata(editor) ||
    !Array.isArray(beats) ||
    new Set(beats.map((b) => b.id)).size !== beats.length
  )
    throw new Error('Invalid private Pulse.');
  return { id, title, editor, beats: beats.map(archivedBeat) };
}

function materialize(data: Personal, checksum: string): Manifest {
  const { id, title, editor, beats } = cut(data);
  if (!Array.isArray(data.history)) throw new Error('Missing Pulse history.');
  validateSharedHistory({ activity: data.history });
  const priorHistory = data.priorHistory && inline(data.priorHistory);
  const undo = data.undo === 'priorHistory' ? priorHistory : data.undo && inline(data.undo);
  if (
    (data.undo !== undefined && !undo) ||
    (undo
      ? typeof data.undoAt !== 'string' || !/^[a-f0-9]{64}$/.test(data.undoAt)
      : data.undoAt !== undefined)
  )
    throw new Error('Invalid private Undo checkpoint.');
  const revision: Manifest = {
    format: 'pulse-document',
    version: 2,
    id,
    title,
    editor,
    beats: beats.map((b) => ({
      ...b,
      conflicts: [],
      durationMs: playbackDuration(b.editor, b.startMs, b.endMs),
    })),
    activity: data.history,
    ...(priorHistory && { priorHistory }),
    ...(undo && { undoByWriter: { [id]: undo }, undoAt: { [id]: data.undoAt! } }),
    // The local editor link compares a set of revision keys. A private cut needs
    // just its own checksum. This key never names a file or travels on the wire.
    history: [checksum],
    pending: [],
    revision: digest(checksum),
  };
  referencedAssets(revision);
  return revision;
}

export function readPersonal(value: Personal & { checksum: string }) {
  const { checksum, ...data } = value;
  if (
    data.format !== 'pulse-document' ||
    data.version !== 2 ||
    Object.keys(data).some(
      (key) =>
        ![
          'format',
          'version',
          'id',
          'title',
          'editor',
          'beats',
          'history',
          'priorHistory',
          'undo',
          'undoAt',
        ].includes(key),
    ) ||
    digest(JSON.stringify(data)) !== checksum
  )
    throw new Error('Damaged private Pulse.');
  return materialize(data, checksum);
}

function writePersonal(
  next: Cut,
  history: SharedActivity[],
  prior?: History,
  undo?: History,
  at?: string,
) {
  const data: Personal = {
    format: 'pulse-document',
    version: 2,
    ...cut(next),
    history,
    ...(prior && { priorHistory: prior }),
    ...(undo && {
      undo: prior && JSON.stringify(prior) === JSON.stringify(undo) ? 'priorHistory' : undo,
      undoAt: at,
    }),
  };
  const checksum = digest(JSON.stringify(data));
  const revision = materialize(data, checksum);
  const yaml = stringify({ ...data, checksum }, { aliasDuplicateObjects: false, lineWidth: 0 });
  return { yaml, revision };
}

export function createPersonal(initial: Cut, raw?: string) {
  const prior: History | undefined = raw && JSON.parse(raw);
  return writePersonal(initial, [], prior, prior, undoBaseline(initial));
}

export function convertPersonal(revision: Manifest, activity: SharedActivity[]) {
  const { id, priorHistory, undoByWriter, undoAt } = revision;
  if (
    revision.owner ||
    !revision.activity ||
    revision.archive ||
    revision.priorHistoryPending ||
    Object.keys(undoByWriter ?? {}).some((writer) => writer !== id) ||
    revision.beats.some((b) => b.conflicts.length)
  )
    throw new Error('This Pulse cannot be converted to a private draft.');
  return writePersonal(
    revision,
    activity,
    priorHistory && portableStack(priorHistory),
    undoByWriter?.[id] && portableStack(undoByWriter[id]),
    undoAt?.[id],
  );
}

function restore(
  before: Manifest,
  input: Parameters<typeof archivedBeat>[0],
  previous?: string,
  next?: string,
) {
  const beat = archivedBeat(input);
  checkAnchors(beat.id, previous, next);
  const beats = before.beats.slice();
  if (beats.some((b) => b.id === beat.id)) throw new Error('This beat is already on the timeline.');
  const left = beats.findIndex((b) => b.id === previous);
  const right = beats.findIndex((b) => b.id === next);
  const at = left >= 0 ? left + 1 : right >= 0 ? right : beats.length;
  return { ...before, beats: [...beats.slice(0, at), beat, ...beats.slice(at)] };
}

export function editPersonal(before: Manifest, command: Command) {
  const { id, priorHistory, undoByWriter, undoAt } = before;
  const history = before.activity!;
  const saved = undoByWriter?.[id];
  let after: EditorRevision = before;
  let entries: SharedActivity[] = [];
  let raw: string | undefined;
  switch (command[0]) {
    case 'applyEditor': {
      const [, base, edits] = command;
      if (
        base.id !== id ||
        edits.id !== id ||
        base.writerId !== id ||
        undoBaseline(base) !== undoBaseline(before)
      )
        throw new Error('Stale private edit.');
      after = edits;
      raw = edits.undoHistory;
      const prior = new Map(before.beats.map((b, i) => [b.id, i]));
      const known = new Set(history.map((e) => e.beatId));
      entries = editorActivity(
        before,
        after,
        unchangedOrder(prior, after.beats),
        new Set(history.map((e) => e.id)),
        (key) => known.has(key),
        before.title !== after.title,
      );
      break;
    }
    case 'saveHistory':
      if (command[1] !== id) throw new Error('Invalid private writer.');
      raw = command[2];
      break;
    case 'restoreBeat':
      if (command[4] && command[4].writerId !== id) throw new Error('Invalid private writer.');
      after = restore(before, command[1], command[2], command[3]);
      entries = [activityEntry('restore', command[1], command[4]?.receiptId)];
      raw = command[4]?.undoHistory;
      break;
    case 'renameProject':
      after = { ...before, title: command[1] };
      entries = [{ ...activityEntry('project'), title: command[1] }];
      break;
    default:
      throw new Error('This operation requires a shared Pulse.');
  }
  // Capture a reversible change once per editor transaction. This log survives
  // pruning the bounded Undo stack and clearing Redo after a new edit.
  if (after !== before) {
    const change = timelineChange(before, after);
    if (change) {
      if (!entries.length) entries.push({ ...activityEntry('project'), title: after.title });
      entries[0] = { ...entries[0], change };
    }
  }
  return writePersonal(
    after,
    history.concat(entries),
    priorHistory && portableStack(priorHistory),
    raw === undefined ? saved && portableStack(saved) : JSON.parse(raw),
    raw === undefined ? undoAt?.[id] : undoBaseline(after),
  );
}
