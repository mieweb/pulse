import { eq, like, sql } from 'drizzle-orm';
import { File } from 'expo-file-system';
import { getInfoAsync } from 'expo-file-system/legacy';

import { db } from '@/db/client';
import { burnUploadPairing, getDraftName } from '@/db/drafts';
import { drafts, localSettings } from '@/db/schema';
import {
  deleteDestinationToken,
  getDestinationToken,
  setDestinationToken,
} from '@/db/secure-token';
import { parseParts, type UploadPart } from '@/db/upload-jobs';
import { absolutize } from '@/utils/file-store';

import { clientHeaders } from './client-identity';
import {
  checkPublishCancelled,
  PUBLISH_CHUNK_BYTES,
  publishFetch,
  uploadPublishChunk,
} from './publish-chunk';
import {
  PUBLIC_PULSE_MAX_BYTES,
  PUBLIC_VAULT_SERVER,
  requestPublishReservation,
  type PublishServer,
} from './publish-reservation';
import { packSendFile, writeSendFiles } from './send-files';
import { cancelTusUpload, TusUploadError, uploadViaTus } from './tus-client';
import type { Destination, MergedOutput, LiveUploadState, ReturnTo } from './types';
import { formatBytes } from './upload-log';
import { videoReplyTarget } from './video-replies';
import { requestViewLink, type ViewLink } from './view-link';

/** Only the owner credential goes into SecureStore. The reservation and its exact send files
 * are device-local, and stay locked to this cut until it finishes or the person cancels it. */
const PREFIX = 'anonymousPublish.';
const key = (draftId: string, artifactId: string) => PREFIX + draftId + '.' + artifactId;

export type PublishTransfer = {
  draftId: string;
  destination: Destination;
  parts: UploadPart[];
  returnTo?: ReturnTo | null;
  tokenless?: boolean;
  paired?: boolean;
};

type SavedTransfer = Pick<
  PublishTransfer,
  'draftId' | 'parts' | 'returnTo' | 'tokenless' | 'paired'
> & {
  server: string;
};

const files = {
  captions: { kind: 'captions', suffix: '.vtt' },
  manifest: { kind: 'project', suffix: '-beats.pulse' },
  thumbnail: { kind: 'thumbnail', suffix: '.jpg' },
  video: { kind: 'video', suffix: '.mp4' },
} as const;

function save(transfer: PublishTransfer, initial = false): void {
  const { draftId, destination, parts } = transfer;
  const value = JSON.stringify({
    draftId,
    server: destination.server,
    parts,
    returnTo: transfer.returnTo,
    tokenless: transfer.tokenless,
    paired: transfer.paired,
  } satisfies SavedTransfer);
  const insert = db
    .insert(localSettings)
    .values({ key: key(draftId, destination.artifactId), value });
  if (initial) {
    // A Vault may offer the same artifact again while its old DELETE or Keychain cleanup is
    // in flight. Keep that credential and its journal together until cleanup has finished.
    if (!insert.onConflictDoNothing().run().changes)
      throw new PublishFileError(
        'This upload is still being cleaned up. Reopen Pulse and retry, or open a fresh upload link.',
      );
  } else {
    insert.onConflictDoUpdate({ target: localSettings.key, set: { value } }).run();
  }
}

/** A negotiated single-file transfer uses the frozen packed MP4, including after a restart. */
function outgoingFile(part: UploadPart) {
  return part.publication?.mode === 'mp4-v1' ? part.publication : part;
}

/** With the draft locked, prepare everything before asking for the first reservation.
 * maxUploadSize applies to each artifact. Only the public Vault publishes a known aggregate cap. */
export async function preparePublish(
  draftId: string,
  checked: PublishServer,
  merged: MergedOutput,
  signal: AbortSignal,
  pairing?: { destination: Destination; returnTo?: ReturnTo | null },
  postReply?: true,
): Promise<PublishTransfer> {
  let { parts } = await writeSendFiles(draftId, merged.durationMs, merged.path);
  if (checked.singleFileMp4) {
    const video = parts.find((part) => part.role === 'video');
    if (!video)
      throw new PublishFileError('Couldn’t prepare the video. Reopen the draft and retry.');
    video.publication = await packSendFile(draftId, video.file, signal);
    parts = [video];
  } else if (!parts.some((part) => part.role === 'thumbnail')) {
    throw new PublishFileError('Couldn’t prepare the video thumbnail. Reopen the draft and retry.');
  }
  const total = parts.reduce((sum, part) => sum + outgoingFile(part).bytes, 0);
  if (checked.server === PUBLIC_VAULT_SERVER && total > PUBLIC_PULSE_MAX_BYTES) {
    throw new PublishFileError(
      `This Pulse and its related files are ${formatBytes(total)}. Trim it to 10 MiB or choose another Vault.`,
    );
  }
  const max = checked.capabilities.maxUploadSize;
  if (max && parts.some((part) => outgoingFile(part).bytes > max)) {
    throw new PublishFileError(
      `A file exceeds this Vault’s ${formatBytes(max)} limit. Trim the Pulse or choose another Vault.`,
    );
  }
  checkPublishCancelled(signal);
  // Resolve at reservation time so navigation or a lost source cannot silently change
  // who sees this video. Only the new upload's owner credential survives this step.
  const reply = postReply ? videoReplyTarget(draftId) : null;
  if (postReply && !reply)
    throw new PublishFileError('Reopen the original video to post a reply, or publish separately.');
  const destination =
    pairing?.destination ?? (await requestPublishReservation(checked, signal, reply ?? undefined));
  for (const p of parts) if (p.role === 'video') p.artifactId = destination.artifactId;
  const transfer = {
    draftId,
    destination,
    parts,
    returnTo: pairing?.returnTo,
    tokenless: destination.token === null,
    paired: !!pairing,
  };
  // Write the non-secret journal first so even a kill during a keychain write leaves an entry
  // the launch sweep can clean. No upload is created until the draft claims this artifact id.
  save(transfer, true);
  try {
    await setDestinationToken(key(draftId, destination.artifactId), destination.token);
  } catch (e) {
    await forgetPublish(transfer);
    throw e;
  }
  return transfer;
}

/** Sweep abandoned reservations and return only the journal matching the draft's current claim.
 * Cancel/delete/re-publish and restoring a library can never resume an older reservation. */
export async function recoverPublishes(): Promise<Map<string, PublishTransfer>> {
  const pending = new Map<string, PublishTransfer>();
  const rows = db
    .select({
      key: localSettings.key,
      value: localSettings.value,
      draftId: drafts.id,
      server: drafts.uploadServer,
      ref: drafts.uploadRef,
      status: drafts.uploadStatus,
    })
    .from(localSettings)
    .leftJoin(
      drafts,
      eq(localSettings.key, sql`${PREFIX} || ${drafts.id} || '.' || ${drafts.uploadArtifactId}`),
    )
    .where(like(localSettings.key, PREFIX + '%'))
    .all();
  for (const row of rows) {
    let saved: Partial<SavedTransfer & DiscardedPublish> | null = null;
    try {
      if (row.value) saved = JSON.parse(row.value);
    } catch {
      /* A damaged entry cannot identify a transfer. */
    }
    if (saved && typeof saved.server === 'string' && Array.isArray(saved.discardUrls)) {
      // This draft is already editable. A locked Keychain or offline Vault can wait until a
      // future launch; other transfers can start immediately.
      void finishDiscard(row.key, {
        server: saved.server,
        discardUrls: saved.discardUrls,
        tokenless: saved.tokenless === true,
      }).catch(() => {});
      continue;
    }
    if (row.draftId && row.server && row.status === 'uploading') {
      if (saved?.draftId === row.draftId && saved.server === row.server) {
        const parts = parseParts(JSON.stringify(saved.parts));
        const id = row.key.slice(key(row.draftId, '').length);
        if (parts.length && parts.some((p) => p.role === 'video' && p.artifactId === id)) {
          pending.set(row.draftId, {
            draftId: row.draftId,
            parts,
            returnTo: saved.returnTo,
            tokenless: saved.tokenless === true,
            paired: saved.paired === true,
            destination: { server: row.server, ref: row.ref, artifactId: id, token: null },
          });
          continue;
        }
      }
    }
    // Keychain may be locked on a background launch. One stale key must not block other jobs.
    await forgetKey(row.key).catch(() => {});
  }
  return pending;
}

export function forgetPublish(publish: PublishTransfer): Promise<void> {
  return forgetKey(key(publish.draftId, publish.destination.artifactId));
}

async function forgetKey(storageKey: string): Promise<void> {
  // If Keychain is unavailable, retain the entry for the next sweep.
  await deleteDestinationToken(storageKey);
  db.delete(localSettings).where(eq(localSettings.key, storageKey)).run();
}

type DiscardedPublish = { server: string; discardUrls: string[]; tokenless: boolean };

// A cancelled draft is editable immediately. Its journal still owns this key while a POST
// can return a Location or while its DELETE and credential removal are running.
const pendingCreates = new Map<string, { discardWhenSettled: boolean }>();
const runningDiscards = new Map<string, Promise<void>>();

function trackCreate(transfer: PublishTransfer): () => void {
  const storageKey = key(transfer.draftId, transfer.destination.artifactId);
  const create = { discardWhenSettled: false };
  pendingCreates.set(storageKey, create);
  return () => {
    if (pendingCreates.get(storageKey) !== create) return;
    pendingCreates.delete(storageKey);
    if (create.discardWhenSettled) void discardPublish(transfer).catch(() => {});
  };
}

function discardRecord(transfer: PublishTransfer): DiscardedPublish {
  return {
    server: transfer.destination.server,
    discardUrls: transfer.parts.flatMap((part) => (part.tusUrl ? [part.tusUrl] : [])),
    tokenless: transfer.tokenless === true,
  };
}

function saveDiscard(transfer: PublishTransfer, conn: Pick<typeof db, 'update'>): void {
  conn
    .update(localSettings)
    .set({ value: JSON.stringify(discardRecord(transfer)) })
    .where(eq(localSettings.key, key(transfer.draftId, transfer.destination.artifactId)))
    .run();
}

/** Unlock the draft and replace its resumable journal with cleanup instructions in one commit.
 * A kill or a locked Keychain after this point can never resume the cancelled upload. */
export function burnPublish(transfer: PublishTransfer): Promise<boolean> {
  const { draftId, destination } = transfer;
  return burnUploadPairing(draftId, destination.artifactId, (tx) => saveDiscard(transfer, tx));
}

export function discardPublish(transfer: PublishTransfer): Promise<void> {
  const { draftId, destination } = transfer;
  return finishDiscard(
    key(draftId, destination.artifactId),
    discardRecord(transfer),
    destination.token,
  );
}

function finishDiscard(
  storageKey: string,
  record: DiscardedPublish,
  knownToken?: string | null,
): Promise<void> {
  const create = pendingCreates.get(storageKey);
  if (create) {
    create.discardWhenSettled = true;
    return Promise.resolve();
  }
  const running = runningDiscards.get(storageKey);
  if (running) return running;
  const cleanup = deleteDiscardedResources(storageKey, record, knownToken).finally(() =>
    runningDiscards.delete(storageKey),
  );
  runningDiscards.set(storageKey, cleanup);
  return cleanup;
}

async function deleteDiscardedResources(
  storageKey: string,
  record: DiscardedPublish,
  knownToken?: string | null,
): Promise<void> {
  const urls = record.discardUrls.filter(
    (url) => typeof url === 'string' && safeTusUrl(url, record.server),
  );
  if (urls.length) {
    // A recovered transfer has no token in memory. A Keychain read error leaves the journal
    // and credential untouched. A successful null read means no credential remains.
    const token = record.tokenless ? null : (knownToken ?? (await getDestinationToken(storageKey)));
    if (record.tokenless || token) {
      const signal = AbortSignal.timeout(8000);
      const sendDelete: typeof fetch = (url, init) => publishFetch(url, { ...init, signal });
      await Promise.all(
        urls.map((url) =>
          cancelTusUpload(url, token, sendDelete).catch((e) => {
            // Retrying an expired or revoked credential cannot reclaim a server resource.
            if (!(e instanceof TusUploadError) || e.retryable) throw e;
          }),
        ),
      );
    }
  }
  await forgetKey(storageKey);
}

/** A lost create response can be reconciled when the receiver has completed the artifact.
 * For a partial upload the protocol exposes an offset but no TUS Location. In that case keep
 * its id and retry the create after the receiver's idle reclaim interval. */
async function alreadyReceived(
  transfer: PublishTransfer,
  part: UploadPart,
  signal: AbortSignal,
): Promise<boolean> {
  const { destination } = transfer;
  const res = await publishFetch(
    `${destination.server}/artifacts/${encodeURIComponent(part.artifactId!)}/status`,
    {
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      headers: {
        ...clientHeaders(),
        ...(destination.token ? { Authorization: `Bearer ${destination.token}` } : {}),
      },
      redirect: 'error',
    },
  );
  if (!res.ok) return false;
  const status = await res.json();
  const finished =
    status.artifactId === part.artifactId &&
    status.kind === files[part.role].kind &&
    (part.role === 'video' || status.relatedTo === destination.artifactId) &&
    (status.state === 'ready' || status.state === 'processing');
  if (!finished) return false;
  // The same paired link can have been opened on a second phone. Unlike a freshly issued
  // anonymous reservation, a pre-existing video is only ours if we recorded its TUS Location.
  if (
    (transfer.paired && part.role === 'video' && !part.tusUrl) ||
    (typeof status.size === 'number' && status.size !== outgoingFile(part).bytes)
  ) {
    throw new PublishFileError(
      'This upload link already contains another file. Open a fresh link from this Vault.',
    );
  }
  return true;
}

function safeTusUrl(raw: string, server: string, token?: string | null): boolean {
  try {
    const url = new URL(raw);
    const vault = new URL(server);
    if (url.origin !== vault.origin || url.username || url.password) return false;
    if (!token) return true;

    // An opaque token can itself be "upload" or part of the configured Vault address.
    // Check what the server added, excluding the fixed /upload/ before the resource id.
    const prefix = vault.pathname.replace(/\/$/, '') + '/';
    const path = url.pathname.startsWith(prefix) ? url.pathname.slice(prefix.length) : url.pathname;
    const resource = path.replace(/(^|\/)upload\/(?=[^/]+$)/, '$1');
    return [resource, url.search.slice(1), url.hash.slice(1)].every(
      (field) => !field.includes(token) && !decodeURIComponent(field).includes(token),
    );
  } catch {
    return false;
  }
}

export async function loadPublishToken(transfer: PublishTransfer): Promise<string | null> {
  if (transfer.tokenless) return null;
  const { draftId, destination } = transfer;
  const token =
    destination.token ?? (await getDestinationToken(key(draftId, destination.artifactId)));
  if (!token)
    throw new PublishFileError(
      transfer.paired
        ? 'This upload link is unavailable. Open a fresh link from this Vault.'
        : 'The upload reservation is unavailable. Tap Publish to request a new upload.',
    );
  return token;
}

export class PublishFileError extends Error {}

/** Reuse every saved Location. A callback saves a newly created URL before the first PATCH;
 * finished parts are recorded before starting the next part. The last step is itself retryable. */
export async function transferPublish(
  transfer: PublishTransfer,
  signal: AbortSignal,
  show: (state: Extract<LiveUploadState, { status: 'uploading' }>) => void,
): Promise<ViewLink | null> {
  const { draftId, destination } = transfer;
  for (const part of transfer.parts) {
    checkPublishCancelled(signal);
    if (part.done) continue;
    const outgoing = outgoingFile(part);
    const file = new File(absolutize(outgoing.file));
    if (!file.exists || file.size !== outgoing.bytes) {
      throw new PublishFileError(
        'The prepared files changed. Reopen the draft to prepare a new upload.',
      );
    }
    show({ status: 'uploading', phase: part.role, progress: 0 });
    const video = part.role === 'video';
    const info = video && !part.tusUrl ? await getInfoAsync(file.uri, { md5: true }) : null;
    const name = video ? await getDraftName(draftId) : undefined;
    checkPublishCancelled(signal);
    const settleCreate =
      !part.tusUrl || !safeTusUrl(part.tusUrl, destination.server) ? trackCreate(transfer) : null;
    const meta = files[part.role];
    try {
      await uploadViaTus({
        server: destination.server,
        token: destination.token,
        artifactId: part.artifactId!,
        file,
        kind: meta.kind,
        pulseFormat: part.publication?.mode === 'mp4-v1' ? 'mp4-v1' : undefined,
        filename: draftId + meta.suffix,
        relatedTo: video ? undefined : destination.artifactId,
        name,
        checksum: info && info.exists && info.md5 ? 'md5:' + info.md5 : undefined,
        resumeUrl: part.tusUrl ?? undefined,
        signal,
        fetchImpl: publishFetch,
        createCancelGraceMs: 15000,
        uploadChunk: uploadPublishChunk,
        chunkSizeBytes: PUBLISH_CHUNK_BYTES,
        onResourceCreated(url) {
          if (!safeTusUrl(url, destination.server, destination.token)) {
            throw new PublishFileError(
              'The Vault returned an unsafe upload address. Choose another Vault.',
            );
          }
          part.tusUrl = url;
          if (signal.aborted) saveDiscard(transfer, db);
          else save(transfer);
          settleCreate?.();
          checkPublishCancelled(signal);
        },
        onProgress: video
          ? ({ bytesSent, totalBytes }) =>
              show({
                status: 'uploading',
                phase: 'video',
                progress: totalBytes ? bytesSent / totalBytes : 0,
              })
          : undefined,
      });
    } catch (error) {
      checkPublishCancelled(signal);
      if (!(error instanceof TusUploadError)) throw error;
      const gone = error.statusCode === 404 || error.statusCode === 410;
      if (!gone && error.statusCode !== 409) throw error;
      if (!(await alreadyReceived(transfer, part, signal))) {
        if (gone && part.tusUrl && !signal.aborted) {
          // Recreate the same artifact on the same reservation when retention removed it.
          part.tusUrl = null;
          save(transfer);
        }
        throw error;
      }
    } finally {
      // A failed POST can settle without returning any Location.
      settleCreate?.();
    }
    checkPublishCancelled(signal);
    part.done = true;
    save(transfer);
  }
  const link = await requestViewLink({
    ...destination,
    fetchImpl: publishFetch,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (link === 'forbidden') {
    if (transfer.paired) return null;
    throw new PublishFileError(
      'This Vault won’t share a playback link for this Pulse. Choose another Vault.',
    );
  }
  if (!link || !Number.isSafeInteger(link.expiresAt) || link.expiresAt <= Date.now())
    throw new Error('Couldn’t get the playback link. Retry to get the link for this upload.');
  return link;
}
