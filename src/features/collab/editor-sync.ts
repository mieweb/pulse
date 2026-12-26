import { eq } from 'drizzle-orm';
import { File } from 'expo-file-system';
import { equalityDeep } from 'lib0/function';
import { uuidv4 } from 'lib0/random';

import { beatRestorations, deletedBeat } from '@/core/deleted-beat';
import { holdMediaPaths } from '@/core/media-holds';
import type { AddedStep } from '@/core/types/editor-history';
import { db, expoDb } from '@/db/client';
import {
  detachDocument,
  hasDocumentWriter,
  withDocumentProjection,
} from '@/db/document-transactions';
import { liveSegmentMediaPaths } from '@/db/media-refs';
import {
  assertHistoryOwnership,
  historyClipIds,
  parsePersistedHistory,
  serializePersistedHistory,
  trimPersistedHistory,
  type PersistedHistory,
} from '@/db/persisted-history';
import { checkpointForRows, historyOwners } from '@/db/undo-history';
import { queueMissingCovers } from '@/db/drafts';
import { readEditorLink, saveEditorLink, type EditorLink } from '@/db/editor-link';
import { assertEditable } from '@/db/host-context';
import { migrateIndividualMutes } from '@/db/individual-mutes';
import { drafts, draftTranscripts, segments, clipTranscripts, voiceoverTakes } from '@/db/schema';
import {
  canProjectEditor,
  checkpointEditorProjection,
  editorProjectionBaseline,
} from '@/features/editor/persistent-editor-history';
import { captureEditorPlayhead } from '@/features/editor/projection-playhead';
import { absolutize } from '@/utils/file-store';
import { renderKey } from '@/utils/segment-window';
import {
  draftMedia,
  forEditor,
  historyForSharing,
  type prepareSharedDraft,
  readEditorRows,
  sharedBeat,
  sharedRevision,
} from './draft-bridge';
import { includeBeatAssets, liveAssets, projectMetadata } from './editor-metadata';
import { encodePortableHistory, restorePortableHistory } from './portable-history';
import type { PulseDocument } from './document';
import {
  originals,
  originalUri,
  stageOriginal,
  stageOriginalSync,
  verifyOriginal,
} from './originals';
import { digest, undoBaseline, type EditorRevision, type Manifest } from './replica';
import type { Room } from './room';
import { deletionEntry, type SharedActivity } from './shared-activity';

type Rows = ReturnType<typeof readEditorRows>;
type LinkedIds = [string, string][];
export type EditorSync = { link?: EditorLink; waiting?: boolean; retry?: boolean };

const fingerprint = (value: unknown) => digest(JSON.stringify(value));
const sameRevision = (link: EditorLink, revision: Manifest) =>
  digest([...link.history].sort().join('')) === revision.revision;

type EditorBeat = EditorRevision['beats'][number];

// Check older checkpoints too. They could stamp an Undo that the merged
// timeline rejected. These fields survive a round trip through the editor.
function sameBeat(a: EditorBeat, b: EditorBeat) {
  return (
    a.id === b.id &&
    a.title === b.title &&
    a.assetId === b.assetId &&
    a.sourceDurationMs === b.sourceDurationMs &&
    a.startMs === b.startMs &&
    a.endMs === b.endMs
  );
}

function sameTimeline(local: EditorRevision, committed: Manifest) {
  return (
    local.title === committed.title &&
    local.beats.length === committed.beats.length &&
    local.beats.every((beat, i) => sameBeat(beat, committed.beats[i]))
  );
}

function sameMetadata(a?: string, b?: string) {
  return a === b || (!!a && !!b && equalityDeep(JSON.parse(a), JSON.parse(b)));
}

// Compare captions and settings at submission. Once projected, the local stamp
// accounts for normalized defaults, legacy mutes and words outside the trim.
function pendingProjection(local: EditorRevision, committed: Manifest) {
  const saved = new Map(committed.beats.map((beat) => [beat.id, beat]));
  const stale: string[] = [];
  for (const beat of local.beats) {
    const peer = saved.get(beat.id);
    if (
      !peer ||
      !sameBeat(beat, peer) ||
      beat.caption !== peer.caption ||
      !sameMetadata(beat.editor, peer.editor)
    )
      stale.push(fingerprint(beat));
  }
  if (
    stale.length ||
    !sameTimeline(local, committed) ||
    !sameMetadata(local.editor, committed.editor)
  )
    return stale;
}

// An unrelated local edit can arrive while projection is blocked. Keep its
// changes without republishing untouched rows that still show the pre-merge cut.
function submissionRows(
  after: EditorRevision,
  before: Manifest,
  pending?: string[],
): EditorRevision {
  if (!pending?.length) return after;
  const stale = new Set(pending);
  const saved = new Map(before.beats.map((beat) => [beat.id, beat]));
  return {
    ...after,
    beats: after.beats.flatMap((beat) => {
      if (!stale.has(fingerprint(beat))) return [beat];
      const prior = saved.get(beat.id);
      return prior ? [prior] : [];
    }),
  };
}

function priorDeletions(history?: PersistedHistory | null) {
  if (!history) return [];
  return [...history.past, ...history.future].flatMap((step) => {
    const receipt = deletedBeat(step);
    return receipt ? [receipt.rightId] : [];
  });
}

// An older guest can have recordings the owner never saw. Import the newest
// still-applied deletion for each such beat. The owner's recovered deletions
// may use different receipt IDs, so compare the shared beat IDs too.
function legacyDeletions(link: EditorLink, history: PersistedHistory, revision: Manifest) {
  const prior = revision.priorHistory;
  const covered = new Set(beatRestorations(prior?.past ?? []).deleted.keys());
  for (const entry of prior?.earlier ?? []) if (entry.deleted) covered.add(entry.deleted.id);
  for (const entry of revision.activity ?? [])
    if (entry.beatId && (entry.kind === 'delete' || entry.kind === 'restore'))
      covered.add(entry.beatId);
  const applied = beatRestorations(history.past).deleted;
  const ids = wireIds(
    link.clips,
    [...applied.keys()].map((id) => ({ id })),
  );
  const include = new Set<string>();
  for (const [id, receipt] of applied) if (!covered.has(ids.get(id)!)) include.add(receipt.rightId);
  return priorDeletions(history).filter((id) => !include.has(id));
}

export function initialLink({
  doc,
  source,
  assets,
  initial,
  prior,
}: Awaited<ReturnType<typeof prepareSharedDraft>>): EditorLink {
  const ids = new Set(source.clips.map((c) => c.id));
  if (prior) for (const id of historyClipIds(prior)) ids.add(id);
  return {
    draftId: source.draft.id,
    writerId: doc.revision.id,
    history: doc.revision.history,
    files: [...assets],
    clips: [...ids].map((id) => [id, id]),
    archivedDeletions: priorDeletions(prior),
    takes: source.takes.map((t) => [t.id, t.id]),
    stamp: fingerprint(initial),
    undoStamp: fingerprint(source.draft.undoHistory),
  };
}

// Never use another installation's row ID as a local primary key. Retain the pair
// across moves, removals and Undo so a beat keeps its identity on the timeline.
export function localId(pairs: LinkedIds) {
  const ids = new Map(pairs);
  return (wire: string) => {
    const saved = ids.get(wire);
    if (saved) return saved;
    const next = uuidv4();
    ids.set(wire, next);
    pairs.push([wire, next]);
    return next;
  };
}
function wireIds(pairs: LinkedIds, rows: { id: string }[]) {
  const ids = new Map(pairs.map(([wire, local]) => [local, wire]));
  const reserved = new Set(ids.values());
  for (const { id } of rows) {
    if (ids.has(id)) continue;
    const wire = reserved.has(id) ? uuidv4() : id;
    reserved.add(wire);
    pairs.push([wire, id]);
    ids.set(id, wire);
  }
  return ids;
}
export function toDocument(id: string, link: EditorLink, rows: Rows) {
  return sharedRevision(rows, id, new Map(link.files), {
    clips: wireIds(link.clips, rows.clips),
    takes: wireIds(link.takes, rows.takes),
  });
}

// The editor can save a recording, delete it and even restore it within one sync interval.
// Collect every new receipt, including beats that never appeared on the shared timeline.
function newDeletions(link: EditorLink, rows: Rows, revision: Manifest) {
  if (!revision.activity || !rows.draft.undoHistory) return [];
  // Inspect this draft first. A library-wide ownership check is needed only
  // when a previously unseen removal would publish a dormant recording.
  let history;
  try {
    history = parsePersistedHistory(rows.draft.undoHistory, link.draftId);
  } catch {
    return [];
  }
  if (!history || history.checkpoint !== checkpointForRows(rows.draft.captionY, rows.clips))
    return [];
  if (!link.archivedDeletions) {
    if (revision.priorHistoryPending || revision.privateHistoryPending) return [];
    link.archivedDeletions = legacyDeletions(link, history, revision);
  }
  const known = new Set(link.archivedDeletions);
  for (const entry of revision.activity) if (entry.deleted) known.add(entry.id);
  const receipts = [...history.past, ...history.future.slice().reverse()].flatMap((step) => {
    const receipt = deletedBeat(step);
    return receipt && !known.has(receipt.rightId) ? [receipt] : [];
  });
  if (receipts.length) assertHistoryOwnership(history, link.draftId, historyOwners(expoDb));
  return receipts;
}

function sharedRemovals(link: EditorLink, receipts: ReturnType<typeof newDeletions>) {
  if (!receipts.length) return [];
  const assets = new Map(link.files);
  const ids = wireIds(
    link.clips,
    receipts.map((r) => r.before.rows[0]),
  );
  return receipts.map(({ rightId, before }) => {
    const [row] = before.rows;
    const index = before.order.indexOf(row.id);
    return {
      receiptId: rightId,
      deleted: sharedBeat(row, before.transcripts, (path) => assets.get(path)!, ids.get(row.id)),
      previous: ids.get(before.order[index - 1]),
      next: ids.get(before.order[index + 1]),
    };
  });
}

async function stageEdits(
  id: string,
  link: EditorLink,
  rows: Rows,
  receipts: ReturnType<typeof newDeletions>,
) {
  const files = new Map(link.files);
  const paths = draftMedia(rows);
  for (const path of paths) if (files.has(path)) paths.delete(path);
  // A legacy mapping can survive eviction of the original from the room.
  // Ensure the guest actually has a copy to send with each imported deletion.
  const removed = draftMedia({ clips: receipts.map((r) => r.before.rows[0]), takes: [] });
  for (const path of removed) {
    const known = files.get(path);
    if (!known || !originals.has(id, known)) paths.add(path);
  }
  const release = holdMediaPaths(paths);
  try {
    const staged = new Set<string>();
    for (const path of paths) {
      const asset = await stageOriginal(id, absolutize(path));
      const known = files.get(path);
      if (known && known !== asset) throw new Error('The original recording has changed.');
      if (!known) link.files.push([path, asset]);
      staged.add('media/' + asset);
    }
    return [...staged];
  } finally {
    release();
  }
}

export function editorMedia(link: EditorLink) {
  const files = new Map<string, string>();
  for (const [path, asset] of link.files) {
    const dir = path.split('/')[2];
    files.set(dir + '/' + asset, path);
  }
  return (asset: string, dir: string) => {
    const key = dir + '/' + asset;
    const saved = files.get(key);
    if (saved) return saved;
    const path = 'drafts/' + link.draftId + '/' + key;
    files.set(key, path);
    link.files.push([path, asset]);
    return path;
  };
}

// Publish only complete, verified originals. A crash after copying but before
// the SQLite commit can safely reuse a completed staging file on the next pass.
async function stagePlayback(id: string, sources: Map<string, string>, known: Map<string, string>) {
  for (const [path, asset] of sources) {
    const file = new File(absolutize(path));
    if (file.exists) {
      if (known.get(path) !== asset) await verifyOriginal(id, asset, file.uri);
      continue;
    }
    file.parentDirectory.create({ intermediates: true, idempotent: true });
    const part = new File(file.parentDirectory, uuidv4() + '.part');
    const temporary = part.uri;
    try {
      await new File(originalUri(id, asset)).copy(part);
      await verifyOriginal(id, asset, part.uri);
      part.moveSync(file);
    } finally {
      if (part.uri === temporary && part.exists) part.delete();
    }
  }
}

// Local IDs, paths and the live cut can increase a portable stack's encoded size.
// Enforce the step and JSON limits before parsing. Playback copies may not exist
// yet, so leave on-disk media accounting to the editor after staging.
const fitReplay = (history: PersistedHistory) => trimPersistedHistory(history, () => 0);

/** Restore only this installation's checkpoint, and only on the same cut. The activity
 * log remains available even when a received edit superseded the local replay baseline. */
export function recoverUndo(
  revision: Manifest,
  link: EditorLink,
  { tables, sources }: ReturnType<typeof forEditor>,
): string | null {
  const saved = revision.undoByWriter?.[link.writerId];
  if (!saved || revision.undoAt?.[link.writerId] !== undoBaseline(revision)) return null;
  if (!saved.past.length && !saved.future.length) return null;
  const path = editorMedia(link);
  const audio = new Set(tables.voiceover_takes.map((t) => t.filename));
  // The link retains IDs across deletions. Only live takes have audio for caption replay.
  const liveTakes = new Set(tables.voiceover_takes.map((t) => t.id));
  const takes = new Map(link.takes.filter(([, id]) => liveTakes.has(id)));
  const restored = restorePortableHistory(saved, {
    draftId: link.draftId,
    checkpoint: checkpointForRows(tables.drafts[0].captionY, tables.segments),
    mapId: localId(link.clips),
    mapTakeId: (id) => takes.get(id),
    mapPath(asset) {
      const source = [...sources].find(([name, id]) => asset === id && audio.has(name));
      if (source) return source[0];
      const name = path(asset, 'segments');
      sources.set(name, asset);
      return name;
    },
  });
  const retained = fitReplay(restored);
  if (!retained.past.length && !retained.future.length) return null;
  const raw = serializePersistedHistory(retained);
  const checked = parsePersistedHistory(raw, link.draftId);
  if (!checked) throw new Error('Could not restore the saved history.');
  assertHistoryOwnership(checked, link.draftId, historyOwners(expoDb));
  link.archivedDeletions = priorDeletions(checked);
  return raw;
}

// Like an editor submission, a Restore has a receipt tied to the initiating
// writer and the revision they saw. An interrupted projection still has that
// exact link, even if a different edit has since arrived in the room.
function restoreReceiptId(link: EditorLink, beatId: string) {
  return fingerprint(['restore', link.writerId, link.history, beatId]);
}

function projectedRestore(revision: Manifest, link: EditorLink) {
  if (link.restoring) return link.restoring;
  const step = revision.undoByWriter?.[link.writerId]?.past.at(-1);
  if (step?.kind !== 'added' || step.taken || step.splits || step.ids.length !== 1) return;
  const [id] = step.ids;
  const receipt = restoreReceiptId(link, id);
  if (revision.activity?.some((e) => e.id === receipt && e.kind === 'restore' && e.beatId === id))
    return id;
}

export function projectRows(
  revision: Manifest,
  link: EditorLink,
  existing: Rows | undefined,
  tables: ReturnType<typeof forEditor>['tables'],
  recoveredUndo?: string | null,
  room?: Room | PulseDocument,
) {
  const { draftId } = link;
  const prior = new Map(existing?.clips.map((c) => [c.id, c]));
  const restorePlayhead = existing && captureEditorPlayhead(draftId, tables.segments);
  const notify = withDocumentProjection(expoDb, () =>
    db.transaction((tx) => {
      const before =
        existing && recoveredUndo === undefined ? editorProjectionBaseline(draftId) : undefined;
      const draft = {
        ...tables.drafts[0],
        // A private rebuild restores the original cutoff. Each collaborator keeps their own.
        summaryCutoffAt: link.personal
          ? (projectMetadata(revision.editor)?.summaryCutoffAt ?? null)
          : (existing?.draft.summaryCutoffAt ?? null),
      };
      if (existing) {
        tx.update(drafts).set(draft).where(eq(drafts.id, draftId)).run();
        tx.delete(segments).where(eq(segments.draftId, draftId)).run();
        tx.delete(voiceoverTakes).where(eq(voiceoverTakes.draftId, draftId)).run();
        tx.delete(draftTranscripts).where(eq(draftTranscripts.draftId, draftId)).run();
      } else tx.insert(drafts).values(draft).run();
      for (const row of tables.segments) {
        const old = prior.get(row.id);
        if (old && renderKey(old) === renderKey(row)) row.thumbnail = old.thumbnail;
        tx.insert(segments).values(row).run();
      }
      for (const row of tables.voiceover_takes) tx.insert(voiceoverTakes).values(row).run();
      for (const row of tables.clip_transcripts) tx.insert(clipTranscripts).values(row).run();
      for (const row of tables.draft_transcripts) tx.insert(draftTranscripts).values(row).run();
      migrateIndividualMutes(tx, new Set([draftId]));
      if (recoveredUndo !== undefined) {
        tx.update(drafts).set({ undoHistory: recoveredUndo }).where(eq(drafts.id, draftId)).run();
        link.undoStamp = fingerprint(recoveredUndo);
      }
      const target = before && projectedRestore(revision, link);
      const restored = target && new Map(link.clips).get(target);
      const added =
        restored && !prior.has(restored) && tables.segments.some((s) => s.id === restored);
      const afterCommit =
        before && checkpointEditorProjection(tx, draftId, before, added ? restored : undefined);
      delete link.restoring;
      const projected = readEditorRows(draftId);
      link.stamp = fingerprint(toDocument(revision.id, link, projected));
      link.history = revision.history;
      delete link.pendingProjection;
      // A peer edit can rebase Undo, and a selective restoration adds an Undo step
      // on its initiating device. Persist that cursor with the projection, even
      // if the editor is closed before the next local edit.
      if (before && room && revision.activity && hasDocumentWriter(expoDb))
        commitEditor(room, link, projected);
      saveEditorLink(revision.id, link);
      return afterCommit;
    }),
  );
  restorePlayhead?.();
  notify?.();
  queueMissingCovers(
    tables.segments.filter((row) => !row.thumbnail).map((row) => row.id),
    'projection',
  );
}

type Target = Pick<Room, 'edit' | 'atHistory'> & { revision: () => Manifest };
function targetFor(source: Room | PulseDocument): Target {
  if ('edit' in source)
    return {
      edit: source.edit,
      atHistory: (keys) => source.atHistory(keys),
      revision: () => source.getSnapshot().current!.revision,
    };
  return {
    edit: (command, media) => source.commit(command, media),
    atHistory: (keys) => source.atHistory(keys),
    revision: () => source.revision,
  };
}

/** A recording or editor transaction stages immutable media and publishes the document
 * while the SQL projection is still provisional. Incoming projection writes are excluded. */
export function commitEditor(source: Room | PulseDocument, link: EditorLink, rows: Rows) {
  const target = targetFor(source);
  const revision = target.revision();
  if (revision.activity && 'edit' in source) source.rememberWriter(link.writerId);
  if (link.personal && !sameRevision(link, revision))
    throw new Error('Reopen the Pulse to load the saved timeline before editing.');
  const receipts = newDeletions(link, rows, revision);
  const paths = draftMedia({
    ...rows,
    clips: [...rows.clips, ...receipts.map((r) => r.before.rows[0])],
  });
  let checkpoint: ReturnType<typeof historyForSharing>;
  const changed =
    revision.activity &&
    (link.undoStamp !== fingerprint(rows.draft.undoHistory) ||
      (rows.draft.undoHistory &&
        (revision.undoAt?.[link.writerId] !== undoBaseline(revision) ||
          fingerprint(toDocument(revision.id, link, rows)) !== link.stamp)));
  if (changed && rows.draft.undoHistory) {
    const parsed = parsePersistedHistory(rows.draft.undoHistory, rows.draft.id);
    // An optimistic edit can land before the matching undo checkpoint. Its timeline
    // change is already a durable activity record. Never reattach the preceding stack.
    if (parsed?.checkpoint === checkpointForRows(rows.draft.captionY, rows.clips))
      checkpoint = historyForSharing(rows.draft);
  }
  for (const path of checkpoint?.paths ?? []) paths.add(path);
  const files = new Map(link.files);
  const staged = new Set<string>();
  for (const path of paths) {
    const known = files.get(path);
    if (known && originals.has(revision.id, known)) continue;
    const asset = stageOriginalSync(revision.id, absolutize(path));
    if (known && known !== asset) throw new Error('The original recording has changed.');
    files.set(path, asset);
    staged.add('media/' + asset);
  }
  link.files = [...files];
  let undoHistory: string | undefined;
  // A provisional edit and its completed Undo stack may arrive in two transactions.
  // Keep the old cursor bound to its old cut until the matching stack arrives.
  // Only a deliberate clear should publish an empty checkpoint.
  if (changed && (checkpoint || rows.draft.undoHistory === null)) {
    const clips = wireIds(
      link.clips,
      checkpoint ? [...historyClipIds(checkpoint.history)].map((id) => ({ id })) : [],
    );
    const takes = wireIds(link.takes, rows.takes);
    undoHistory = encodePortableHistory(
      checkpoint?.history ?? { version: 1, past: [], future: [], checkpoint: '' },
      files,
      { clip: (id) => clips.get(id) ?? id, take: (id) => takes.get(id) ?? id },
    );
    link.undoStamp = fingerprint(rows.draft.undoHistory);
  }
  submitEditor(source, revision, link, rows, [...staged], receipts, undoHistory);
}

function submitEditor(
  source: Room | PulseDocument,
  latest: Manifest,
  link: EditorLink,
  rows: Rows,
  staged: string[],
  receipts: ReturnType<typeof newDeletions>,
  undoHistory?: string,
): { done: boolean; baseline?: string } {
  const target = targetFor(source);
  const { id } = latest;
  const after = toDocument(id, link, rows);
  const stamp = fingerprint(after);
  const currentHistory = sameRevision(link, latest);
  const timelineChanged = link.stamp !== stamp || receipts.length > 0;
  if (!timelineChanged && undoHistory === undefined)
    return { done: currentHistory && !link.pendingProjection && sameTimeline(after, latest) };
  const { history, writerId } = link;
  if (timelineChanged) {
    const before = currentHistory ? latest : target.atHistory(history);
    const removals = sharedRemovals(link, receipts);
    const submission = fingerprint([writerId, history, stamp, ...removals.map((r) => r.receiptId)]);
    const edits = submissionRows(after, before, link.pendingProjection);
    if (removals.length) edits.removals = removals;
    if (undoHistory !== undefined) edits.undoHistory = undoHistory;
    target.edit(['applyEditor', { ...before, history, writerId, submission }, edits], staged);
  } else if (undoHistory !== undefined) {
    target.edit(['saveHistory', writerId, undoHistory], staged);
  }
  const committed = target.revision();
  // Preserve the viewed baseline if another editor's work is awaiting projection.
  if (currentHistory) link.history = committed.history;
  else {
    const unapplied = new Set(latest.history);
    link.history = history.concat(committed.history.filter((key) => !unapplied.has(key)));
  }
  link.stamp = stamp;
  const pending = pendingProjection(after, committed);
  if (pending) link.pendingProjection = pending;
  else delete link.pendingProjection;
  return { done: currentHistory && !pending, baseline: saveEditorLink(id, link) };
}

function stillCurrent(room: Room, id: string, baseline: string | undefined) {
  const current = room.getSnapshot().current;
  return (
    current?.id === id &&
    !current.left &&
    !current.recovered &&
    JSON.stringify(readEditorLink(id)) === baseline
  );
}

/** Reconcile one ordinary editor with its durable Pulse. A local write arriving
 * during a media copy is never overwritten. It runs against its observed cut
 * on the next pass, even if more updates have already reached the document. */
export async function syncEditor(room: Room): Promise<EditorSync> {
  const current = room.getSnapshot().current;
  if (!current) return {};
  const { id } = current;
  const saved = readEditorLink(id);
  if (current.recovered) return { link: saved };
  assertEditable();
  if (current.left || saved?.left) {
    if (saved && !saved.left) {
      saved.left = true;
      saveEditorLink(id, saved);
      // Capture the unmodified cut before the next private edit and its Undo
      // checkpoint can arrive in separate transactions. Leave stays committed
      // even when the local copy needs a later migration retry.
      await detachDocument(expoDb, saved.draftId);
    }
    return { link: saved };
  }
  const link: EditorLink = saved ?? {
    draftId: uuidv4(),
    writerId: room.localWriterId,
    files: [],
    clips: [],
    takes: [],
    history: [],
    stamp: '',
  };
  const { draftId } = link;
  if (current.revision.activity && saved) room.rememberWriter(link.writerId);
  if (!canProjectEditor(draftId)) return { link: saved, retry: true };
  let baseline = JSON.stringify(saved);
  const rows = saved && readEditorRows(draftId);
  if (link.personal && current.role === 'owner') {
    // The Keychain grant was committed before the local enrollment transaction finished.
    delete link.personal;
    baseline = saveEditorLink(id, link);
  }
  const upgrading = current.revision.activity && !link.archivedDeletions;
  if (upgrading && !rows?.draft.undoHistory) link.archivedDeletions = [];
  if (
    upgrading &&
    rows?.draft.undoHistory &&
    (current.revision.priorHistoryPending || current.revision.privateHistoryPending)
  )
    return { link: saved, waiting: true };
  if (rows) {
    const receipts = newDeletions(link, rows, current.revision);
    const staged = await stageEdits(id, link, rows, receipts);
    if (!stillCurrent(room, id, baseline) || !canProjectEditor(draftId)) return { retry: true };
    const latest = room.getSnapshot().current!.revision;
    if (
      !!latest.activity !== !!current.revision.activity ||
      (upgrading && latest.revision !== current.revision.revision)
    )
      return { retry: true };
    const result = submitEditor(room, latest, link, rows, staged, receipts);
    if (result.done) return { link };
    if (result.baseline !== undefined) baseline = result.baseline;
  }
  const revision = room.getSnapshot().current!.revision;
  if (rows?.draft.uploadStatus === 'uploading') return { link: saved, retry: true };
  if (liveAssets(revision).some((asset) => !room.mediaUri(asset)))
    return { link: saved, waiting: true };
  const known = new Map(link.files);
  const projected = forEditor(revision, {
    draftId,
    clip: localId(link.clips),
    take: localId(link.takes),
    path: editorMedia(link),
  });
  const { tables, sources } = projected;
  const recoveredUndo = !rows ? recoverUndo(revision, link, projected) : undefined;
  if ([...sources.values()].some((asset) => !room.mediaUri(asset)))
    return { link: saved, waiting: true };
  const release = holdMediaPaths(sources.keys());
  try {
    await stagePlayback(id, sources, known);
    if (
      !stillCurrent(room, id, baseline) ||
      room.getSnapshot().current?.revision.revision !== revision.revision ||
      !canProjectEditor(draftId) ||
      (rows && fingerprint(readEditorRows(draftId)) !== fingerprint(rows))
    )
      return { retry: true };
    projectRows(revision, link, rows, tables, recoveredUndo, room);
    return { link };
  } finally {
    release();
  }
}

function currentEditor(room: Room, revision: Manifest) {
  const current = room.getSnapshot().current;
  const link = readEditorLink(revision.id);
  if (
    !link ||
    link.left ||
    link.restoring ||
    link.pendingProjection ||
    !current ||
    current.left ||
    current.recovered ||
    current.revision.revision !== revision.revision ||
    !sameRevision(link, revision) ||
    !canProjectEditor(link.draftId)
  )
    throw new Error('The timeline changed. Reopen history and try again.');
  assertEditable();
  const rows = readEditorRows(link.draftId);
  if (
    rows.draft.uploadStatus === 'uploading' ||
    fingerprint(toDocument(revision.id, link, rows)) !== link.stamp
  )
    throw new Error('Wait for pending editor changes.');
  return { link, rows };
}

/** The first durable publication must already be undoable, even if the editor
 * never gets to copy the playback files or write its projection. A Restore adds
 * one beat to the verified cut and starts a new branch, discarding only Redo. */
export function restoreCheckpoint(
  link: EditorLink,
  rows: Rows,
  after: EditorRevision,
  beatId: string,
) {
  const saved = historyForSharing(rows.draft)?.history;
  const { draftId } = link;
  const id = localId(link.clips)(beatId);
  // Use the same local IDs, playback paths and captions as projection. Previewing
  // a path must not mark a playback file as already verified on this device.
  const { tables, sources } = forEditor(after, {
    draftId,
    clip: localId(link.clips),
    take: localId(link.takes),
    path: editorMedia({ ...link, files: [...link.files] }),
  });
  const { segments, clip_transcripts: transcripts } = tables;
  const { captionY } = tables.drafts[0];
  const restored = segments.find((row) => row.id === id);
  if (!restored) throw new Error('This deletion is no longer available.');
  const addition: AddedStep = { kind: 'added', ids: [id], taken: null };
  const history = fitReplay({
    version: 1,
    checkpoint: checkpointForRows(captionY, segments),
    past: [...(saved?.past ?? []), addition],
    future: [],
  });
  const tooLarge = 'This beat is too large to keep Undo and Redo. The timeline is unchanged.';
  if (!history.past.includes(addition)) throw new Error(tooLarge);

  // Undo removes this row without renumbering its neighbors. Redo must fit the
  // entire removed beat, including transcripts absent from the live checkpoint.
  // Older Undo steps may be evicted before this sole Redo step.
  const remaining = segments.filter((row) => row.id !== id);
  const redo: AddedStep = {
    ...addition,
    taken: {
      draftId,
      order: segments.map((row) => row.id),
      rows: [restored],
      transcripts: transcripts.filter((t) => t.segmentId === id),
    },
  };
  const undone = trimPersistedHistory(
    { version: 1, checkpoint: checkpointForRows(captionY, remaining), past: [], future: [redo] },
    (path) => {
      const asset = sources.get(path);
      const file = new File(asset ? originalUri(after.id, asset) : absolutize(path));
      return file.exists ? file.size : null;
    },
    liveSegmentMediaPaths(
      remaining,
      transcripts.filter((t) => t.segmentId !== id).map((t) => t.file),
    ),
  );
  if (!undone.future.includes(redo)) throw new Error(tooLarge);
  const clips = wireIds(
    link.clips,
    [...historyClipIds(history)].map((id) => ({ id })),
  );
  const takes = wireIds(link.takes, rows.takes);
  const undoHistory = encodePortableHistory(history, new Map(link.files), {
    clip: (id) => clips.get(id) ?? id,
    take: (id) => takes.get(id) ?? id,
  });
  return { writerId: link.writerId, undoHistory, receiptId: restoreReceiptId(link, beatId) };
}

/** Only commit against the editor cut that was current when verification began. */
export function commitSharedRestore(
  room: Room,
  revision: Manifest,
  {
    beat,
    beats,
    previous,
    next,
  }: { beat: EditorBeat; beats: EditorBeat[]; previous?: string; next?: string },
) {
  const { link, rows } = currentEditor(room, revision);
  const replay = restoreCheckpoint(link, rows, { ...revision, beats }, beat.id);
  room.rememberWriter(link.writerId);
  room.edit(['restoreBeat', beat, previous, next, replay]);
  saveEditorLink(revision.id, { ...link, restoring: beat.id });
}

/** Upgrade an existing Pulse only after the owner reviews the expanded sharing scope. */
export async function enableSharedHistory(room: Room) {
  const session = room.getSnapshot().current;
  if (!session || session.role !== 'owner' || session.revision.activity)
    throw new Error('Only the owner can start sharing history.');
  const { revision, id } = session;
  const { link, rows } = currentEditor(room, revision);
  const baseline = JSON.stringify(link);
  const prior = historyForSharing(rows.draft);
  const assets = new Map(link.files);
  const clips = wireIds(
    link.clips,
    prior ? [...historyClipIds(prior.history)].map((id) => ({ id })) : [],
  );
  const takes = wireIds(link.takes, rows.takes);
  // The old bridge could discard a local Delete during projection. A hidden
  // Yjs beat may still have its original even after that checkpoint is gone.
  const retained = new Set(
    [...beatRestorations(prior?.history.past ?? []).deleted.keys()].map((key) => clips.get(key)),
  );
  const earlier: SharedActivity[] = [];
  for (const removal of room.earlierDeletions()) {
    if (retained.has(removal.deleted.id)) continue;
    const entry = deletionEntry(removal);
    const inventory = new Set<string>();
    includeBeatAssets(inventory, entry.deleted!);
    if ([...inventory].some((asset) => !originals.has(id, asset))) continue;
    for (const asset of inventory) await verifyOriginal(id, asset);
    earlier.push(entry);
  }
  const release = holdMediaPaths(prior?.paths ?? []);
  const staged: string[] = [];
  try {
    for (const path of prior?.paths ?? []) {
      const existing = assets.get(path);
      if (existing && originals.has(id, existing)) continue;
      const asset = await stageOriginal(id, absolutize(path));
      assets.set(path, asset);
      staged.push('media/' + asset);
    }
  } finally {
    release();
  }
  const priorHistory =
    prior || earlier.length
      ? encodePortableHistory(
          prior?.history ?? { version: 1, checkpoint: '', past: [], future: [] },
          assets,
          {
            clip: (id) => clips.get(id) ?? id,
            take: (id) => takes.get(id) ?? id,
          },
          earlier.length ? earlier : undefined,
        )
      : undefined;
  const latest = currentEditor(room, revision);
  if (
    JSON.stringify(latest.link) !== baseline ||
    latest.rows.draft.undoHistory !== rows.draft.undoHistory
  )
    throw new Error('The timeline changed. Review sharing and try again.');
  room.rememberWriter(link.writerId);
  room.edit(['enableHistory', priorHistory, link.writerId], staged);
  link.files = [...assets];
  link.archivedDeletions = priorDeletions(prior?.history);
  link.history = room.getSnapshot().current!.revision.history;
  saveEditorLink(id, link);
}
