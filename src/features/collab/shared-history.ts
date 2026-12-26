import { File } from 'expo-file-system';

import { HISTORY_MAX_JSON_BYTES } from '@/db/persisted-history';
import type { HistoryPreviewRow } from '@/features/editor/history-preview';
import { beatDisplayName } from '@/utils/beat-name';
import { forEditor, sharedBeat } from './draft-bridge';
import { beatMetadata } from './editor-metadata';
import { commitSharedRestore } from './editor-sync';
import { verifyOriginal } from './originals';
import {
  decodePortableHistory,
  portableDeletion,
  portableHistoryEntries,
  type PortableHistory,
} from './portable-history';
import { digest, type Manifest } from './replica';
import type { Room } from './room';
import { archivedBeat, type SharedActivity, type SharedArchive } from './shared-activity';

const labels = {
  add: 'Add beat',
  delete: 'Delete beat',
  restore: 'Restore beat',
  move: 'Move beat',
  rename: 'Rename beat',
  trim: 'Trim beat',
  caption: 'Edit captions',
  edit: 'Edit beat',
  project: 'Edit project',
  undo: 'Undo',
  redo: 'Redo',
} satisfies Record<SharedActivity['kind'], string>;

type Removal = {
  beat: NonNullable<SharedActivity['deleted']>;
  previous?: string;
  next?: string;
};

const cache = new WeakMap<Room, { document: string; history: PortableHistory }>();
function readArchive(room: Room, archive: SharedArchive, verify: boolean) {
  const { document, assets } = archive;
  const uri = room.mediaUri(document);
  if (!uri) return;
  const cached = cache.get(room);
  let history = !verify && cached?.document === document ? cached.history : undefined;
  if (!history) {
    const file = new File(uri);
    if (file.size > 5 * HISTORY_MAX_JSON_BYTES) throw new Error('History file is too large.');
    const raw = file.textSync();
    if (digest(raw) !== document.slice(0, 64)) throw new Error('Damaged history file.');
    history = decodePortableHistory(raw);
  }
  const listed = new Set(assets);
  if (listed.size !== history.assets.length || history.assets.some((asset) => !listed.has(asset)))
    throw new Error('Invalid history recordings.');
  cache.set(room, { document, history });
  return history;
}

export function documentPreview(room: Room | undefined, revision: Manifest, requested?: string) {
  const rows: HistoryPreviewRow[] = [];
  const names = new Map(
    revision.beats.map((beat, i) => [
      beat.id,
      beatDisplayName(beatMetadata(beat.editor)?.label || String(i + 1), beat.title),
    ]),
  );
  const seen = new Set(names.keys());
  const recentNames = new Map(names);
  let removal: Removal | undefined;
  // Only the newest deletion of an absent beat can be acted on. An old button
  // must never undo a subsequent deletion of a different version of that beat.
  function addActivity(entry: SharedActivity, recovered = false) {
    const { beatId, deleted } = entry;
    const key = (recovered ? 'recovered:' : 'shared:') + entry.id;
    const label = deleted && beatMetadata(deleted.editor)?.label;
    const name =
      entry.title?.trim() ||
      (label && beatDisplayName(label)) ||
      (beatId && recentNames.get(beatId));
    if (beatId && name && !recentNames.has(beatId)) recentNames.set(beatId, name);
    const row: HistoryPreviewRow = {
      key,
      title: labels[entry.kind],
      location: recovered
        ? name
          ? name + ' · Earlier deletion'
          : 'Earlier deletion'
        : name || (room ? 'Shared edit' : 'Timeline edit'),
      atMs: null,
    };
    if (deleted && !seen.has(deleted.id)) {
      seen.add(deleted.id);
      row.restore = { receiptId: key, name: name || 'beat' };
      if (requested === key)
        removal = { beat: deleted, previous: entry.previous, next: entry.next };
    }
    rows.push(row);
  }
  for (const entry of [...(revision.activity ?? [])].reverse()) addActivity(entry);
  if (revision.privateHistoryPending) {
    // The missing journal may supersede an imported deletion. Keep newer room
    // edits available, but don't offer or resolve older receipts until it arrives.
    rows.push({
      key: 'waiting-private',
      title: 'Waiting for earlier history',
      location: 'Reconnect to a host to finish downloading.',
      atMs: null,
    });
    return { rows, removal };
  }
  if (revision.priorHistory || revision.priorHistoryPending || revision.archive) {
    try {
      const prior =
        revision.priorHistory ??
        (room && revision.archive && readArchive(room, revision.archive, !!requested));
      if (!prior) {
        rows.push({
          key: 'waiting',
          title: 'Waiting for earlier history',
          location: 'Reconnect to a host to finish downloading.',
          atMs: null,
        });
      } else {
        for (const entry of prior.earlier ?? []) addActivity(entry, true);
        for (const entry of portableHistoryEntries(prior, names)) {
          const key = 'prior:' + entry.id;
          const row: HistoryPreviewRow = {
            key,
            title: entry.title,
            atMs: null,
            location: [entry.detail, room ? 'Before sharing' : 'Earlier edit']
              .filter(Boolean)
              .join(' · '),
          };
          if (entry.receiptId && entry.beatId && !seen.has(entry.beatId)) {
            seen.add(entry.beatId);
            row.restore = { receiptId: key, name: entry.detail || 'beat' };
            if (requested === key) {
              const { before } = portableDeletion(prior, entry.receiptId)!;
              const [clip] = before.rows;
              const at = before.order.indexOf(clip.id);
              removal = {
                beat: archivedBeat(sharedBeat(clip, before.transcripts, (asset) => asset)),
                previous: before.order
                  .slice(0, at)
                  .reverse()
                  .find((id) => names.has(id)),
                next: before.order.slice(at + 1).find((id) => names.has(id)),
              };
            }
          }
          rows.push(row);
        }
      }
    } catch {
      rows.push({
        key: 'damaged',
        title: 'Earlier history unavailable',
        location: 'Pulse couldn’t verify the saved history.',
        atMs: null,
      });
    }
  }
  return { rows, removal };
}

export function sharedHistoryRows(room: Room): HistoryPreviewRow[] {
  const current = room.getSnapshot().current;
  if (!current || current.left || current.recovered || !current.revision.activity) return [];
  return documentPreview(room, current.revision).rows;
}

/** Resolve against the current, authenticated room again on tap. The UI supplies
 * only a row key. Never let an old preview supply beat metadata or a file path. */
export async function restoreSharedBeat(room: Room, key: string) {
  const current = room.getSnapshot().current;
  if (!current || current.left || current.recovered || !current.revision.activity)
    throw new Error('This Pulse is no longer shared.');
  const { revision } = current;
  const { removal } = documentPreview(room, revision, key);
  if (!removal) throw new Error('This deletion is no longer available.');
  // A peer may have edited the hidden beat since the original deletion.
  const plan = room.planRestore(removal.beat, removal.previous, removal.next);
  const { beat } = plan;
  const { sources } = forEditor({ id: revision.id, title: '', beats: [beat] });
  for (const asset of new Set(sources.values())) {
    const uri = room.mediaUri(asset);
    if (!uri) throw new Error('Reconnect to a host to download this recording.');
    await verifyOriginal(revision.id, asset, uri);
  }
  commitSharedRestore(room, revision, { ...removal, ...plan });
}
