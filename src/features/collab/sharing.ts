import { addDatabaseChangeListener } from 'expo-sqlite';
import { AppState } from 'react-native';

import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { db, library } from '@/db/client';
import { findLinkedProject, readEditorLink } from '@/db/editor-link';
import { collaboratorName, setCollaboratorName } from '@/db/local-settings';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import { displayName } from './access';
import { recoverPrivateDraft } from './draft-bridge';
import { editorPresence } from './editor-presence';
import { enableSharedHistory, syncEditor, type EditorSync } from './editor-sync';
import { localStore, ownerId } from './local-access';
import { nearby } from './nearby';
import { OversizedUpdateError } from './protocol';
import type { Room, SharingState as Rooms } from './room';
import { RoomFamily } from './room-family';
import { restoreSharedBeat, sharedHistoryRows } from './shared-history';
import { enrollDocument, startWorkingDocuments } from './working-documents';
import { sharingIssue } from './sharing-view';

type Project = Rooms['projects'][number] &
  Pick<
    NonNullable<Rooms['current']>,
    'role' | 'left' | 'status' | 'activity' | 'recovered' | 'download'
  > & {
    draftId?: string;
    waiting: boolean;
    conflicts: boolean;
    hasSharedHistory?: boolean;
    error?: string | null;
  };
export type SharingState = Omit<Rooms, 'projects'> & { projects: readonly Project[] };

const family = new RoomFamily(nearby, localStore);
const listeners = new Set<() => void>();
const projections = new Map<string, EditorSync & { error?: string }>();
const running = new Map<Room, Promise<void>>();
const dirty = new Set<Room>();
const creating = new Map<string, Promise<void>>();
let snapshot: SharingState = { projects: [], current: null, joining: false, error: null };
let listening = false;
let timer: ReturnType<typeof setTimeout> | undefined;

function publish() {
  const state = family.getSnapshot();
  const projects = state.projects.map((project) => {
    const { current, error } = family.get(project.id)!.getSnapshot();
    const { role, left, status, activity, recovered, revision, download } = current!;
    const projection = projections.get(project.id);
    return {
      ...project,
      role,
      left,
      status,
      activity,
      download,
      recovered,
      // A damaged archive from a former membership cannot lock a now-private draft.
      draftId: recovered && projection?.link?.left ? undefined : projection?.link?.draftId,
      waiting: !!projection?.waiting,
      hasSharedHistory: !left && revision.activity !== undefined,
      conflicts: revision.beats.some((beat) => beat.conflicts.length > 0),
      error: projection?.error ?? error,
    };
  });
  snapshot = { ...state, projects };
  listeners.forEach((listener) => listener());
}

// A projection can publish another room update or several SQLite notifications.
// Coalesce them, retaining a trailing pass for edits made during media I/O.
function synchronize(room: Room) {
  dirty.add(room);
  const pending = running.get(room);
  if (pending) return pending;
  const operation = Promise.resolve()
    .then(async () => {
      while (dirty.delete(room)) {
        const current = room.getSnapshot().current;
        if (!current) break;
        const { id } = current;
        const previous = projections.get(id);
        try {
          const result = await syncEditor(room);
          if (result.retry) {
            projections.set(id, { ...previous, retry: true });
            schedule();
            continue;
          }
          projections.set(id, result);
          if (
            previous?.error ||
            previous?.waiting !== result.waiting ||
            previous?.link?.stamp !== result.link?.stamp ||
            previous?.link?.draftId !== result.link?.draftId
          )
            publish();
        } catch (error) {
          projections.set(id, {
            ...previous,
            error:
              error instanceof OversizedUpdateError
                ? error.message
                : 'Couldn’t sync this timeline. Your local edits are saved. Check storage and try again.',
          });
          publish();
          dirty.delete(room);
        }
      }
    })
    .finally(() => {
      running.delete(room);
      if (dirty.has(room)) void synchronize(room);
    });
  running.set(room, operation);
  return operation;
}

function schedule() {
  if (timer || !family.rooms().length) return;
  timer = setTimeout(() => {
    timer = undefined;
    for (const room of family.rooms()) void synchronize(room);
  }, 120);
}
const watched = new Set([
  'drafts',
  'segments',
  'clip_transcripts',
  'draft_transcripts',
  'voiceover_takes',
]);
const observed = new WeakMap<Room, Rooms['current']>();
function changed() {
  for (const room of family.rooms()) {
    const { current } = room.getSnapshot();
    if (!current) continue;
    const previous = observed.get(room);
    observed.set(room, current);
    if (!projections.has(current.id)) {
      try {
        projections.set(current.id, { link: readEditorLink(current.id) });
      } catch {
        projections.set(current.id, { error: 'Couldn’t read this timeline’s saved link.' });
      }
    }
    if (current.revision !== previous?.revision || current.left !== previous.left)
      void synchronize(room);
  }
  publish();
}

async function start() {
  if (!family.available) return;
  if (!listening) {
    listening = true;
    family.subscribe(changed);
    addDatabaseChangeListener(({ tableName }) => {
      if (watched.has(tableName)) schedule();
    });
    AppState.addEventListener('change', (state) => {
      family.setActive(state === 'active');
      schedule();
    });
  }
  await family.start();
  await Promise.all(family.rooms().map(synchronize));
}

async function open(id: string) {
  await family.open(id);
  await synchronize(family.get(id)!);
}

/** The merge starts on mount. Wait for camera/editor writes and the trailing
 * projection, then return the project to review in Sharing if export is blocked. */
async function prepareExport(draftId: string): Promise<string | undefined> {
  await flushDraftWrites();
  await creating.get(draftId);
  const id = findLinkedProject(draftId);
  if (!id) return;
  if (!family.get(id)) await start(); // A restored export route can precede the library scan.
  const room = family.get(id);
  if (!room) return id;
  await synchronize(room);
  while (running.has(room)) await running.get(room);
  const project = snapshot.projects.find((entry) => entry.id === id);
  if (!project || project.draftId !== draftId || sharingIssue(project)) return id;
  // A deferred projection still describes the previous cut. Never treat it as ready.
  if (projections.get(id)?.retry) throw new Error('Wait for pending editor changes.');
}

function savedName() {
  try {
    const name = collaboratorName();
    if (name) return displayName(name);
  } catch {
    // An unavailable or invalid preference must not block joining.
  }
}

function rememberName(name: string) {
  try {
    setCollaboratorName(name);
  } catch {
    // Membership has already been saved. Do not ask for another invitation.
  }
}

async function create(draftId: string, ownerName: string) {
  const linked = findLinkedProject(draftId);
  if (linked) return open(linked);
  const owner = { id: ownerId(), name: displayName(ownerName) };
  await flushDraftWrites();
  await waitForUndoHistory();
  const id = db.transaction(() => {
    const doc = enrollDocument(draftId, owner);
    family.useNew(doc);
    return doc.revision.id;
  });
  rememberName(owner.name);
  await synchronize(family.get(id)!);
}

export const sharing = {
  startDocuments: () => startWorkingDocuments(family.get, library.restored),
  available: family.available,
  getSnapshot: () => snapshot,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
  start,
  open,
  savedName,
  membershipName: family.membershipName,
  prepareExport,
  create(draftId: string, ownerName: string) {
    const pending = creating.get(draftId);
    if (pending) return pending;
    const operation = create(draftId, ownerName).finally(() => creating.delete(draftId));
    creating.set(draftId, operation);
    return operation;
  },
  async join(code: string, display: string, expectedRole?: 'editor') {
    await family.join(code, display, expectedRole);
    rememberName(display.trim());
    const current = family.getSnapshot().current;
    if (current) await synchronize(family.get(current.id)!);
    return current?.id;
  },
  async enableHistory(id: string) {
    const room = family.get(id);
    if (!room) throw new Error('Open the shared Pulse first.');
    await waitForUndoHistory();
    await synchronize(room);
    await enableSharedHistory(room);
    await synchronize(room);
  },
  historyRows(id: string) {
    const room = family.get(id);
    return room ? sharedHistoryRows(room) : [];
  },
  async restoreBeat(id: string, key: string) {
    const room = family.get(id);
    if (!room) throw new Error('This Pulse is no longer shared.');
    await waitForUndoHistory();
    await synchronize(room);
    await restoreSharedBeat(room, key);
    await synchronize(room);
    const projection = projections.get(id);
    if (!projection?.link || projection.error || projection.link.restoring)
      throw new Error('The shared edit was saved. Waiting for this device to sync.');
  },
  localBeatId(id: string, beat: string) {
    const revision = family.get(id)?.getSnapshot().current?.revision;
    if (!revision?.beats.some((b) => b.id === beat)) return;
    return projections.get(id)?.link?.clips.find(([wire]) => wire === beat)?.[1];
  },
  editorPresence(id: string, draftId?: string) {
    const room = family.get(id);
    if (!room) return;
    return editorPresence(
      room.presence,
      () => {
        const current = room.getSnapshot().current;
        const link = projections.get(id)?.link;
        if (
          current &&
          !current.left &&
          !current.recovered &&
          link &&
          link.draftId === draftId &&
          !link.left
        )
          return link;
      },
      sharing.subscribe,
    );
  },
  async recover(id: string) {
    const session = family.get(id)?.getSnapshot().current;
    if (!session?.recovered) throw new Error('Open a verified recovery revision first.');
    await recoverPrivateDraft(session.revision);
  },
  invite: family.invite,
  cancelInvitation: (id: string, code: string) => family.get(id)?.cancelInvitation(code),
  cancelJoin: (channel?: string) => family.cancelJoin(undefined, channel),
  leave: family.leave,
  endSharing: family.endSharing,
  setHosting: family.setHosting,
  revoke: family.revoke,
  edit: family.edit,
};
