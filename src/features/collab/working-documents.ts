import { eq, inArray } from 'drizzle-orm';
import { Directory, File } from 'expo-file-system';
import { uuidv4 } from 'lib0/random';

import { holdMediaPaths } from '@/core/media-holds';
import { waitForUndoHistory } from '@/core/undo-write-barrier';
import { canProjectEditor } from '@/features/editor/persistent-editor-history';
import { flushDraftWrites } from '@/features/editor/draft-writes';
import { db, expoDb } from '@/db/client';
import { installDocumentWriter, type OnDocumentFinish } from '@/db/document-transactions';
import {
  findEditorProject,
  readEditorLink,
  saveEditorLink,
  type EditorLink,
} from '@/db/editor-link';
import { parsePersistedHistory, requiredHistoryMediaPaths } from '@/db/persisted-history';
import { assertSchemaCoverage } from '@/db/project';
import { drafts, EDITOR_LINK_PREFIX, localSettings } from '@/db/schema';
import { pendingDocumentRetirement } from '@/db/restore-staging';
import { ensureFreeSpace } from '@/utils/disk-space';
import { absolutize } from '@/utils/file-store';
import { documentDir } from '@/utils/storage-root';
import { PulseDocument } from './document';
import {
  draftMedia,
  forEditor,
  historyForSharing,
  readEditorRows,
  sharedRevision,
} from './draft-bridge';
import { projectMetadata, referencedAssets } from './editor-metadata';
import {
  commitEditor,
  editorMedia,
  initialLink,
  localId,
  projectRows,
  recoverUndo,
  restoreCheckpoint,
  toDocument,
} from './editor-sync';
import {
  originalUri,
  projectFolder,
  stageOriginal,
  stageOriginalSync,
  verifyOriginalSync,
} from './originals';
import { encodePortableHistory } from './portable-history';
import { digest, undoBaseline, type Owner } from './replica';
import type { Room } from './room';
import { planRestore } from './shared-activity';
import { documentPreview } from './shared-history';

type Rows = ReturnType<typeof readEditorRows>;
type OpenRoom = (id: string) => Room | undefined;

// Keep existing editor paths and foreign keys. The working folder uses the room-safe spelling
// of that same UUID. Older imports may have opaque IDs, so derive a repeatable name for them.
function documentId(draftId: string) {
  let id = /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(draftId)
    ? draftId.replaceAll('-', '').toLowerCase()
    : digest('pulse-project/' + draftId).slice(0, 32);
  // A former membership remains a read-only recovery input. Continuing after leaving
  // creates an independent private document and never resumes publishing to that room.
  while (
    readEditorLink(id)?.left ||
    (hasManifest(id) && !readEditorLink(id) && inspectDocument(id).revision.owner)
  )
    id = digest('private-copy/' + id).slice(0, 32);
  return id;
}

function hasManifest(id: string) {
  const folder = projectFolder(id);
  return new File(folder, 'pulse.yaml').exists || new File(folder, 'pulse.yaml.previous').exists;
}

function hasDraft(id: string) {
  return !!db.select({ id: drafts.id }).from(drafts).where(eq(drafts.id, id)).get();
}

// A verified previous revision can identify a room even though it cannot be
// edited. Keep its ID reserved and its local membership usable for recovery.
function inspectDocument(id: string, folder = projectFolder(id)) {
  const doc = PulseDocument.open(folder);
  if (doc.revision.id !== id)
    throw new Error('This Pulse needs recovery before it can be changed.');
  return doc;
}

function open(id: string, folder = projectFolder(id)) {
  const doc = inspectDocument(id, folder);
  if (doc.recovered) throw new Error('This Pulse needs recovery before it can be changed.');
  return doc;
}

// The original rows and files are recovery inputs. Publication does not move, delete or
// rename any of them. A failed first publication can leave reusable immutable staging.
function createDocument(
  source: Rows,
  assets = new Map<string, string>(),
  onFinish?: OnDocumentFinish,
) {
  const draftId = source.draft.id;
  const id = documentId(draftId);
  if (hasManifest(id) || hasDraft(id)) throw new Error('This Pulse already exists.');
  const prior = historyForSharing(source.draft);
  const paths = draftMedia(source);
  for (const path of prior?.paths ?? []) paths.add(path);
  for (const path of paths) {
    if (!assets.has(path)) assets.set(path, stageOriginalSync(id, absolutize(path)));
  }
  const initial = sharedRevision(source, id, assets);
  const projected = forEditor(initial);
  if (
    projected.tables.clip_transcripts.length !== source.transcripts.length ||
    (source.merged && !projected.tables.draft_transcripts.length)
  )
    throw new Error('This draft has a transcript for a different cut.');
  const priorHistory = prior && encodePortableHistory(prior.history, assets);
  const doc = PulseDocument.createPersonal(
    projectFolder(id),
    initial,
    priorHistory,
    [...new Set(assets.values())].map((asset) => 'media/' + asset),
    (yaml) => {
      // Even a failed native call may have published the file. Register before
      // the rename and move aside only this insertion's unchanged publication.
      onFinish?.((committed) => {
        if (committed) return;
        const file = new File(projectFolder(id), 'pulse.yaml');
        if (file.exists && file.textSync() === yaml) moveAside(id);
      });
    },
  );
  const link = initialLink({ doc, source, initial, assets, prior: prior?.history });
  link.personal = true;
  // Reopen from actual disk before switching a legacy draft to document ownership.
  const verified = open(id).revision;
  if (
    verified.revision !== doc.revision.revision ||
    (prior && !verified.undoByWriter?.[id]) ||
    referencedAssets(verified).some((asset) => !new File(originalUri(id, asset)).exists)
  )
    throw new Error('Could not verify the new Pulse.');
  saveEditorLink(id, link);
  return { doc, link };
}

function playbackAvailable(rows: Rows) {
  const paths = draftMedia(rows);
  const history = parsePersistedHistory(rows.draft.undoHistory, rows.draft.id);
  if (history) for (const path of requiredHistoryMediaPaths(history)) paths.add(path);
  return [...paths].every((path) => new File(absolutize(path)).exists);
}

function privateProjection(id: string, draftId: string, doc: PulseDocument, saved?: EditorLink) {
  const revision = doc.revision;
  if (revision.owner || !revision.activity || !revision.editor)
    throw new Error('This is not a personal Pulse.');
  const existing = hasDraft(draftId) ? readEditorRows(draftId) : undefined;
  const link =
    saved ??
    ({
      draftId,
      writerId: id,
      personal: true,
      files: [],
      clips: [],
      takes: [],
      history: [],
      stamp: '',
    } satisfies EditorLink);
  if (
    existing &&
    saved &&
    digest([...link.history].sort().join('')) === revision.revision &&
    digest(JSON.stringify(toDocument(id, link, existing))) === link.stamp &&
    digest(JSON.stringify(existing.draft.undoHistory)) === link.undoStamp &&
    playbackAvailable(existing)
  )
    return;

  // If publication succeeded immediately before a crash, the SQL link may not exist yet.
  // Adopt only the exact verified cut. An unrelated backup with the same ID stays intact.
  if (existing && !saved) {
    const prior = historyForSharing(existing.draft);
    const paths = draftMedia(existing);
    for (const path of prior?.paths ?? []) paths.add(path);
    const assets = new Map<string, string>();
    for (const path of paths) assets.set(path, stageOriginalSync(id, absolutize(path)));
    const initial = sharedRevision(existing, id, assets);
    const expected = revision.undoByWriter?.[id];
    const sameHistory = prior
      ? expected &&
        digest(encodePortableHistory(prior.history, assets)) ===
          digest(
            JSON.stringify({
              version: 1,
              past: expected.past,
              future: expected.future,
              current: expected.current,
            }),
          )
      : !expected?.past.length && !expected?.future.length;
    if (undoBaseline(initial) !== undoBaseline(revision) || !sameHistory)
      throw new Error('The recovered document and the existing draft disagree.');
    const restored = initialLink({ doc, initial, assets, source: existing, prior: prior?.history });
    saveEditorLink(id, { ...restored, personal: true });
    return;
  }

  // Preserve beat IDs when rebuilding a lost catalog. Legacy projections may have their
  // own stable ID pairs. A conflicting primary key aborts the transaction, never replacing it.
  if (!saved) {
    link.clips = revision.beats.map((b) => [b.id, b.id]);
    link.takes = projectMetadata(revision.editor)!.voiceovers.map(({ id }) => [id, id]);
  }
  const projected = forEditor(revision, {
    draftId,
    clip: localId(link.clips),
    take: localId(link.takes),
    path: editorMedia(link),
  });
  const undo = link.restoring ? undefined : recoverUndo(revision, link, projected);
  for (const [path, asset] of projected.sources) {
    const dest = new File(absolutize(path));
    if (dest.exists) {
      verifyOriginalSync(id, asset, dest.uri);
      continue;
    }
    dest.parentDirectory.create({ intermediates: true, idempotent: true });
    const part = new File(dest.parentDirectory, uuidv4() + '.part');
    const temporary = part.uri;
    try {
      new File(originalUri(id, asset)).copySync(part);
      verifyOriginalSync(id, asset, part.uri);
      part.moveSync(dest);
    } finally {
      if (part.uri === temporary && part.exists) part.delete();
    }
  }
  projectRows(revision, link, existing, projected.tables, undo, doc);
}

function moveAside(id: string, source = projectFolder(id)) {
  const retired = new Directory(documentDir(), 'retired');
  retired.create({ intermediates: true, idempotent: true });
  source.moveSync(new Directory(retired, id + '-' + uuidv4()));
}

const pendingRetirements = () => new Directory(documentDir(), 'pending-retirements');

function retire(id: string, link: EditorLink, onFinish: OnDocumentFinish) {
  if (!link.personal) throw new Error('Leave this shared Pulse before deleting it.');
  const { owner, revision } = open(id).revision;
  if (owner || digest([...link.history].sort().join('')) !== revision)
    throw new Error('The Pulse changed. Reopen it before deleting.');
  // The rename itself journals this document and revision outside discovery. A
  // killed process cannot run the rollback callback, but startup can retry it.
  const pending = pendingRetirements();
  pending.create({ intermediates: true, idempotent: true });
  const retired = new Directory(pending, id + '-' + revision);
  if (retired.exists) throw new Error('Reopen the Pulse before deleting it.');
  projectFolder(id).moveSync(retired);
  onFinish((committed) => {
    if (!committed) retired.moveSync(projectFolder(id));
    else retired.delete();
  });
  db.delete(localSettings)
    .where(
      inArray(localSettings.key, [EDITOR_LINK_PREFIX + id, EDITOR_LINK_PREFIX + 'active:' + id]),
    )
    .run();
}

function recoverRetirements(failures: Set<string>) {
  const pending = pendingRetirements();
  if (!pending.exists) return;
  for (const entry of pending.list()) {
    const match = /^([a-f\d]{32})-([a-f\d]{64})$/.exec(entry.name);
    if (!(entry instanceof Directory) || !match) continue;
    const [, id, revision] = match;
    try {
      const link = readEditorLink(id);
      if (!link) {
        // Committed deletion or a replaced database. A missing row alone cannot
        // authorize permanent removal. Keep this copy separate from discovery.
        moveAside(id, entry);
        continue;
      }
      const target = projectFolder(id);
      const saved = open(id, entry).revision;
      if (
        target.exists ||
        !link.personal ||
        link.left ||
        !hasDraft(link.draftId) ||
        digest([...link.history].sort().join('')) !== revision ||
        saved.owner ||
        saved.revision !== revision
      )
        throw new Error('The pending deletion and saved Pulse disagree.');
      entry.moveSync(target);
    } catch (error) {
      failures.add(id);
      console.warn('[documents] retained pending deletion for recovery', id, error);
    }
  }
}

/** A deliberate whole-library restore replaces the set of personal drafts. Preserve the
 * previous working documents separately so discovery cannot resurrect the old library or
 * let an earlier cut with the same draft ID overwrite the restored snapshot. */
function preservePreviousLibrary(root: Directory) {
  if (!root.exists) return;
  const previous = new Directory(documentDir(), 'previous-libraries', uuidv4());
  for (const folder of root.list()) {
    if (
      !(folder instanceof Directory) ||
      !/^[a-f\d]{32}$/.test(folder.name) ||
      !hasManifest(folder.name)
    )
      continue;
    try {
      const doc = inspectDocument(folder.name, folder);
      const { owner, activity, editor } = doc.revision;
      if (owner || (!doc.recovered && (!activity || !editor))) continue;
    } catch {
      // Neither manifest identifies a usable room. Preserve the entire folder
      // outside discovery, including any media and immutable room updates.
    }
    // A move failure must propagate so the retirement marker survives.
    previous.create({ intermediates: true, idempotent: true });
    folder.moveSync(new Directory(previous, folder.name));
  }
}

/** Migrate each legacy draft independently. Missing media or an unreadable checkpoint
 * must never make the whole library unavailable or silently discard the old checkpoint. */
export async function startWorkingDocuments(room: OpenRoom) {
  assertSchemaCoverage(expoDb, 'selection');
  const root = new Directory(documentDir(), 'drafts');
  const retirement = pendingDocumentRetirement();
  if (retirement.exists) {
    preservePreviousLibrary(root);
    // A failed move or interrupted launch must resume before discovery. Once this
    // marker is gone a retry must leave newly converted backup drafts in place.
    retirement.delete();
  }
  const legacy = new Set<string>();
  const failures = new Set<string>();
  recoverRetirements(failures);
  const created = new Set<string>();
  const rows = db.select({ id: drafts.id }).from(drafts).all();
  const personal = new Map<string, string>();
  async function migrate(id: string, key: string) {
    // Keep the original rows editable if staging fails or the editor changes
    // them while a newly detached draft is copying its recordings.
    legacy.add(id);
    const snapshot = readEditorRows(id);
    const paths = draftMedia(snapshot);
    for (const path of historyForSharing(snapshot.draft)?.paths ?? []) paths.add(path);
    ensureFreeSpace([...paths].reduce((n, path) => n + new File(absolutize(path)).size, 0));
    const assets = new Map<string, string>();
    const release = holdMediaPaths(paths);
    try {
      for (const path of paths) assets.set(path, await stageOriginal(key, absolutize(path)));
    } finally {
      release();
    }
    try {
      db.transaction(() => {
        const live = readEditorRows(id);
        if (findEditorProject(id) || JSON.stringify(live) !== JSON.stringify(snapshot))
          throw new Error('Draft changed during migration.');
        createDocument(live, assets);
      });
    } catch (error) {
      // A native failure can follow the rename. Adopt only a verified match
      // for the existing cut and checkpoint, even when leaving a room mid-session.
      if (!hasManifest(key) || readEditorLink(key) || findEditorProject(id) || !hasDraft(id))
        throw error;
      privateProjection(key, id, open(key).asPersonal());
    }
    legacy.delete(id);
  }
  for (const { id } of rows) {
    try {
      const project = findEditorProject(id);
      if (project && !readEditorLink(project)?.personal) continue;
      const key = project ?? documentId(id);
      // The native rename can succeed even if publication reports an error.
      // Remember the original ID for discovery, including opaque legacy IDs
      // that cannot be reconstructed from a hashed folder name.
      personal.set(key, id);
      if (!project && !hasManifest(key)) {
        await migrate(id, key);
        personal.delete(key);
        created.add(key);
      }
    } catch (error) {
      failures.add(id);
      console.warn('[documents] retained original draft', id, error);
    }
  }
  if (root.exists) {
    for (const folder of root.list()) {
      if (
        !(folder instanceof Directory) ||
        !/^[a-f\d]{32}$/.test(folder.name) ||
        !hasManifest(folder.name)
      )
        continue;
      const id = folder.name;
      if (created.has(id) || failures.has(id)) continue;
      try {
        const saved = readEditorLink(id);
        if (saved && !saved.personal) continue;
        if (saved && !personal.has(id) && hasDraft(saved.draftId)) continue;
        const doc = inspectDocument(id);
        if (doc.revision.owner && !saved) continue;
        if (doc.recovered) throw new Error('This Pulse needs recovery before it can be changed.');
        if (doc.revision.owner) {
          // A crash may have committed enrollment before its SQL checkpoint or Keychain
          // grant. Keep this device's existing private link usable for an explicit retry.
          if (saved?.personal && canResumeEnrollment(doc, saved)) {
            saveEditorLink(id, { ...saved, history: doc.revision.history });
            personal.delete(id);
          }
          continue;
        }
        const draftId =
          saved?.draftId ??
          personal.get(id) ??
          id.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
        privateProjection(id, draftId, doc.asPersonal(), saved);
        personal.delete(id);
        legacy.delete(draftId);
      } catch (error) {
        failures.add(id);
        console.warn('[documents] retained recovery inputs', id, error);
      }
    }
  }
  for (const id of personal.values()) failures.add(id);
  // Keep only the most recently edited document in memory. Typing and scrubbing must
  // not reconstruct the entire Yjs history on each transaction.
  let active: PulseDocument | undefined;
  function privateDocument(id: string) {
    if (!active?.isCurrent(projectFolder(id))) active = open(id);
    return active;
  }
  function write(draftId: string, onFinish: OnDocumentFinish) {
    const id = findEditorProject(draftId);
    if (!hasDraft(draftId)) {
      if (id) retire(id, readEditorLink(id)!, onFinish);
      return;
    }
    const source = readEditorRows(draftId);
    if (!id) {
      // Retry a failed legacy conversion next launch. Never synchronously recopy
      // a large library on each edit while storage is low.
      if (legacy.has(draftId) && !hasManifest(documentId(draftId))) return;
      createDocument(source, undefined, onFinish);
      return;
    }
    const link = readEditorLink(id);
    if (!link || link.draftId !== draftId || link.left) throw new Error('Invalid editor link.');
    const sourceDoc = link.personal ? privateDocument(id) : room(id);
    if (!sourceDoc) throw new Error('Reopen this shared Pulse before editing.');
    commitEditor(sourceDoc, link, source);
  }
  const stop = installDocumentWriter(expoDb, write, async (draftId) => {
    if (!hasDraft(draftId) || findEditorProject(draftId)) return;
    await migrate(draftId, documentId(draftId));
  });
  return { stop, failures };
}

function canResumeEnrollment(doc: PulseDocument, link: EditorLink) {
  const { history, revision } = doc.revision;
  if (doc.personalOrigin) {
    const observed = digest([...link.history].sort().join(''));
    return link.personal && (observed === doc.personalOrigin || observed === revision);
  }
  return (
    link.personal &&
    /^[a-f0-9]{64}$/.test(link.history[0]) &&
    history.length === link.history.length &&
    history.slice(1).every((key, i) => key === link.history[i + 1]) &&
    new File(projectFolder(doc.revision.id), 'history', link.history[0]).exists
  );
}

/** Grant access to the same document. Never infer a grant from a copied folder. */
export function enrollDocument(draftId: string, owner: Owner) {
  const id = findEditorProject(draftId);
  const source = readEditorRows(draftId);
  if (!id && !source.clips.length && !source.draft.undoHistory)
    throw new Error('Add a beat before sharing this draft.');
  const { doc, link } = id ? { doc: open(id), link: readEditorLink(id)! } : createDocument(source);
  if (!link.personal || link.draftId !== draftId)
    throw new Error('This Pulse already belongs to a room.');
  const revision = doc.revision;
  if (
    !source.clips.length &&
    !source.draft.undoHistory &&
    !revision.activity?.some((entry) => entry.deleted) &&
    !revision.priorHistory
  )
    throw new Error('Add a beat before sharing this draft.');
  if (
    digest(JSON.stringify(toDocument(revision.id, link, source))) !== link.stamp ||
    (digest([...link.history].sort().join('')) !== revision.revision &&
      !canResumeEnrollment(doc, link))
  )
    throw new Error('Reopen the saved Pulse before sharing.');
  for (const asset of referencedAssets(revision)) verifyOriginalSync(revision.id, asset);
  if (revision.owner) {
    if (revision.owner.id !== owner.id || !canResumeEnrollment(doc, link))
      throw new Error('This Pulse belongs to a different owner.');
  }
  const shared = revision.owner ? doc : doc.asPersonal().collaborate(owner);
  delete link.personal;
  link.history = shared.revision.history;
  saveEditorLink(revision.id, link);
  return shared;
}

/** The same append-only activity is available offline before the first invitation.
 * Resolve both the current revision and deletion again when the person taps Restore. */
export function personalHistory(draftId: string) {
  // The editor can stay mounted while leaving a room creates an independent
  // private document. Resolve its current link when opening the sheet.
  return {
    personal: true,
    rows() {
      try {
        const id = findEditorProject(draftId);
        if (!id || !readEditorLink(id)?.personal) return [];
        return documentPreview(undefined, open(id).revision).rows;
      } catch {
        return [
          {
            key: 'unavailable',
            title: 'History unavailable',
            location: 'Reopen this Pulse to check its saved edits.',
            atMs: null,
          },
        ];
      }
    },
    async restore(key: string) {
      await flushDraftWrites();
      await waitForUndoHistory();
      const id = findEditorProject(draftId);
      if (!id) throw new Error('The timeline changed. Reopen history and try again.');
      const link = readEditorLink(id);
      const source = readEditorRows(draftId);
      const doc = open(id);
      const revision = doc.revision;
      if (
        !link?.personal ||
        link.draftId !== draftId ||
        link.left ||
        revision.owner ||
        !canProjectEditor(draftId) ||
        source.draft.uploadStatus === 'uploading' ||
        digest([...link.history].sort().join('')) !== revision.revision ||
        digest(JSON.stringify(toDocument(id, link, source))) !== link.stamp
      )
        throw new Error('The timeline changed. Reopen history and try again.');
      const { removal } = documentPreview(undefined, revision, key);
      if (!removal) throw new Error('This deletion is no longer available.');
      const { beat, previous, next } = removal;
      const { sources } = forEditor({ id, title: '', beats: [beat] });
      for (const asset of sources.values()) verifyOriginalSync(id, asset);
      const { beats } = planRestore(revision.beats, beat, previous, next);
      const replay = restoreCheckpoint(link, source, { ...revision, beats }, beat.id);
      doc.commit(['restoreBeat', beat, previous, next, replay]);
      link.restoring = beat.id;
      privateProjection(id, draftId, doc, link);
    },
  };
}
