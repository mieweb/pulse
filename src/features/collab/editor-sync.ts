import { eq } from 'drizzle-orm';
import { File } from 'expo-file-system';
import { equalityDeep } from 'lib0/function';
import { uuidv4 } from 'lib0/random';

import { holdMediaPaths } from '@/core/media-holds';
import { db } from '@/db/client';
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
import { randomId } from './access';
import {
  draftMedia,
  forEditor,
  type prepareSharedDraft,
  readEditorRows,
  sharedRevision,
} from './draft-bridge';
import { referencedAssets } from './editor-metadata';
import { originalUri, stageOriginal, verifyOriginal } from './originals';
import { digest, type EditorRevision, type Manifest } from './replica';
import type { Room } from './room';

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

export function initialLink({
  doc,
  source,
  assets,
  initial,
}: Awaited<ReturnType<typeof prepareSharedDraft>>): EditorLink {
  return {
    draftId: source.draft.id,
    writerId: randomId(),
    history: doc.revision.history,
    files: [...assets],
    clips: source.clips.map((c) => [c.id, c.id]),
    takes: source.takes.map((t) => [t.id, t.id]),
    stamp: fingerprint(initial),
  };
}

// Never use another installation's row ID as a local primary key. Retain the pair
// across moves, removals and Undo so a beat keeps its identity on the timeline.
function localId(pairs: LinkedIds) {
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
function toDocument(id: string, link: EditorLink, rows: Rows) {
  return sharedRevision(rows, id, new Map(link.files), {
    clips: wireIds(link.clips, rows.clips),
    takes: wireIds(link.takes, rows.takes),
  });
}

async function stageEdits(id: string, link: EditorLink, rows: Rows) {
  const files = new Map(link.files);
  const paths = [...draftMedia(rows)].filter((path) => !files.has(path));
  const release = holdMediaPaths(paths);
  try {
    const staged = new Set<string>();
    for (const path of paths) {
      const asset = await stageOriginal(id, absolutize(path));
      link.files.push([path, asset]);
      staged.add('media/' + asset);
    }
    return [...staged];
  } finally {
    release();
  }
}

function editorMedia(link: EditorLink) {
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

function projectRows(
  revision: Manifest,
  link: EditorLink,
  existing: Rows | undefined,
  tables: ReturnType<typeof forEditor>['tables'],
) {
  const { draftId } = link;
  const prior = new Map(existing?.clips.map((c) => [c.id, c]));
  const restorePlayhead = existing && captureEditorPlayhead(draftId, tables.segments);
  const notify = db.transaction((tx) => {
    const before = existing ? editorProjectionBaseline(draftId) : undefined;
    const [draft] = tables.drafts;
    if (existing) {
      // Update only editor settings. Upload credentials, host callbacks, export
      // cache, summary collection and local Undo never travel with a revision.
      tx.update(drafts)
        .set({ ...draft, summaryCutoffAt: existing.draft.summaryCutoffAt })
        .where(eq(drafts.id, draftId))
        .run();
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
    const afterCommit = before && checkpointEditorProjection(tx, draftId, before);
    link.stamp = fingerprint(toDocument(revision.id, link, readEditorRows(draftId)));
    link.history = revision.history;
    delete link.pendingProjection;
    saveEditorLink(revision.id, link);
    return afterCommit;
  });
  restorePlayhead?.();
  notify?.();
  queueMissingCovers(
    tables.segments.filter((row) => !row.thumbnail).map((row) => row.id),
    'projection',
  );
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
    }
    return { link: saved };
  }
  const link: EditorLink = saved ?? {
    draftId: uuidv4(),
    writerId: randomId(),
    files: [],
    clips: [],
    takes: [],
    history: [],
    stamp: '',
  };
  const { draftId } = link;
  if (!canProjectEditor(draftId)) return { link: saved, retry: true };
  let baseline = JSON.stringify(saved);
  const rows = saved && readEditorRows(draftId);
  if (rows) {
    const staged = await stageEdits(id, link, rows);
    if (!stillCurrent(room, id, baseline) || !canProjectEditor(draftId)) return { retry: true };
    const after = toDocument(id, link, rows);
    const stamp = fingerprint(after);
    const latest = room.getSnapshot().current!.revision;
    const currentHistory = sameRevision(link, latest);
    if (link.stamp === stamp) {
      if (currentHistory && !link.pendingProjection && sameTimeline(after, latest)) return { link };
    } else {
      const before = currentHistory ? latest : room.atHistory(link.history);
      const { history, writerId } = link;
      const submission = fingerprint([writerId, history, stamp]);
      const edits = submissionRows(after, before, link.pendingProjection);
      room.edit(['applyEditor', { ...before, history, writerId, submission }, edits], staged);
      const committed = room.getSnapshot().current!.revision;
      // Redo must see our Undo even if a peer's deletion or hidden edits
      // require a correction that has to wait for media or an upload lock.
      if (currentHistory) link.history = committed.history;
      else {
        // A concurrent peer change hasn't been seen by this editor yet.
        const unapplied = new Set(latest.history);
        link.history = history.concat(committed.history.filter((key) => !unapplied.has(key)));
      }
      link.stamp = stamp;
      const pending = pendingProjection(after, committed);
      if (pending) link.pendingProjection = pending;
      else delete link.pendingProjection;
      baseline = saveEditorLink(id, link);
      if (currentHistory && !pending) return { link };
    }
  }
  const revision = room.getSnapshot().current!.revision;
  if (rows?.draft.uploadStatus === 'uploading') return { link: saved, retry: true };
  if (referencedAssets(revision).some((asset) => !room.mediaUri(asset)))
    return { link: saved, waiting: true };
  const known = new Map(link.files);
  const { tables, sources } = forEditor(revision, {
    draftId,
    clip: localId(link.clips),
    take: localId(link.takes),
    path: editorMedia(link),
  });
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
    projectRows(revision, link, rows, tables);
    return { link };
  } finally {
    release();
  }
}
