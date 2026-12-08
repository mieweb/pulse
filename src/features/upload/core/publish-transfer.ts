import { eq, like, sql } from 'drizzle-orm';
import * as Crypto from 'expo-crypto';
import { File } from 'expo-file-system';
import { getInfoAsync } from 'expo-file-system/legacy';

import { db } from '@/db/client';
import { getDraftName } from '@/db/drafts';
import { drafts, localSettings } from '@/db/schema';
import {
  deleteDestinationToken,
  getDestinationToken,
  setDestinationToken,
} from '@/db/secure-token';
import { parseParts, type UploadPart } from '@/db/upload-jobs';
import { getVaultPairing, removeVaultPairing } from '@/db/vault-pairings';
import { absolutize } from '@/utils/file-store';

import { clientHeaders } from './client-identity';
import { PUBLISH_CHUNK_BYTES, publishFetch, uploadPublishChunk } from './publish-chunk';
import {
  PUBLIC_PULSE_MAX_BYTES,
  PUBLIC_VAULT_SERVER,
  requestPublishReservation,
  isPairingRefused,
  PublishReservationError,
  RECONNECT_VAULT,
  type PublishServer,
} from './publish-reservation';
import { packSendFile, writeSendFiles } from './send-files';
import { cancelTusUpload, TusUploadError, uploadViaTus } from './tus-client';
import type { Destination, LiveUploadState, ReturnTo, UploadClaim } from './types';
import { formatBytes } from './upload-log';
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
  /** Excludes an echoed grant from playback even after reconnection or process restart. */
  grantDigest?: string;
};

type SavedTransfer = Pick<
  PublishTransfer,
  'draftId' | 'parts' | 'returnTo' | 'tokenless' | 'paired' | 'grantDigest'
> & {
  server: string;
};

const files = {
  captions: { kind: 'captions', suffix: '.vtt' },
  manifest: { kind: 'project', suffix: '-beats.pulse' },
  thumbnail: { kind: 'thumbnail', suffix: '.jpg' },
  video: { kind: 'video', suffix: '.mp4' },
} as const;

function save(transfer: PublishTransfer): void {
  const { draftId, destination, parts } = transfer;
  const value = JSON.stringify({
    draftId,
    server: destination.server,
    parts,
    returnTo: transfer.returnTo,
    tokenless: transfer.tokenless,
    paired: transfer.paired,
    grantDigest: transfer.grantDigest,
  } satisfies SavedTransfer);
  db.insert(localSettings)
    .values({ key: key(draftId, destination.artifactId), value })
    .onConflictDoUpdate({ target: localSettings.key, set: { value } })
    .run();
}

/** A negotiated single-file transfer uses the frozen packed MP4, including after a restart. */
function outgoingFile(part: UploadPart) {
  return part.publication?.mode === 'mp4-v1' ? part.publication : part;
}

/** With the draft locked, prepare everything before asking for the first reservation.
 * maxUploadSize applies to each artifact. Only the public Vault publishes a known aggregate cap. */
export async function preparePublish(
  claim: UploadClaim,
  checked: PublishServer,
  signal: AbortSignal,
): Promise<PublishTransfer> {
  const { draftId, merged } = claim;
  const ticket = claim.destinationId === null ? null : claim.destination;
  const pairingId = ticket ? undefined : claim.destination.pairingId;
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
  if (
    pairingId === undefined &&
    checked.server === PUBLIC_VAULT_SERVER &&
    total > PUBLIC_PULSE_MAX_BYTES
  ) {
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
  // Read the generation after file preparation, so removal or rotation while composing cannot
  // turn the request into an anonymous send or silently switch to a replacement device grant.
  const grant = pairingId !== undefined ? await getVaultPairing(pairingId) : null;
  if (pairingId !== undefined && (!grant || grant.server !== checked.server))
    throw new PublishReservationError(RECONNECT_VAULT);
  const grantDigest = grant
    ? await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, grant.token)
    : undefined;
  let destination: Destination;
  try {
    destination = ticket ?? (await requestPublishReservation(checked, signal, grant ?? undefined));
  } catch (error) {
    if (grant && error instanceof PublishReservationError && isPairingRefused(error.statusCode)) {
      // Removal tombstones this generation before cleaning Keychain. A locked Keychain must
      // not replace the server's reconnect instruction with a generic preparation error.
      await removeVaultPairing(grant.id).catch(() => {});
    }
    throw error;
  }
  for (const p of parts) if (p.role === 'video') p.artifactId = destination.artifactId;
  const transfer = {
    draftId,
    destination,
    parts,
    returnTo: ticket ? claim.returnTo : undefined,
    grantDigest,
    tokenless: destination.token === null,
    paired: !!ticket,
  };
  // Write the non-secret journal first so even a kill during a keychain write leaves an entry
  // the launch sweep can clean. No upload is created until the draft claims this artifact id.
  save(transfer);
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
    if (row.draftId && row.server && row.status === 'uploading' && row.value) {
      let saved: Partial<SavedTransfer> | null = null;
      try {
        saved = JSON.parse(row.value);
      } catch {
        /* A damaged entry cannot identify a transfer. */
      }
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
            grantDigest: saved.grantDigest,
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

export async function discardPublish(transfer: PublishTransfer): Promise<void> {
  const { destination, parts } = transfer;
  if (!destination.token && !transfer.tokenless) return;
  await Promise.all(
    parts
      .filter((p) => p.tusUrl && sameVault(p.tusUrl, destination.server))
      .map((p) => cancelTusUpload(p.tusUrl!, destination.token, publishFetch).catch(() => {})),
  );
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

function sameVault(url: string, server: string): boolean {
  try {
    return new URL(url).origin === new URL(server).origin;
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

/** React Native's AbortSignal polyfill exposes aborted but lacks throwIfAborted. */
export function checkPublishCancelled(signal: AbortSignal): void {
  if (signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
}

/** Reuse every saved Location. A callback saves a newly created URL before the first PATCH;
 * finished parts are recorded before starting the next part. The last step is itself retryable. */
export async function transferPublish(
  transfer: PublishTransfer,
  signal: AbortSignal,
  show: (state: Extract<LiveUploadState, { status: 'uploading' }>) => void,
): Promise<ViewLink> {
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
        name: video ? await getDraftName(draftId) : undefined,
        checksum: info && info.exists && info.md5 ? 'md5:' + info.md5 : undefined,
        resumeUrl: part.tusUrl ?? undefined,
        signal,
        fetchImpl: publishFetch,
        uploadChunk: uploadPublishChunk,
        chunkSizeBytes: PUBLISH_CHUNK_BYTES,
        onResourceCreated(url) {
          if (signal.aborted) {
            void cancelTusUpload(url, destination.token, publishFetch).catch(() => {});
            return;
          }
          if (
            destination.token &&
            (url.includes(destination.token) || url.includes(encodeURIComponent(destination.token)))
          ) {
            throw new PublishFileError(
              'The Vault returned an unsafe upload address. Choose another Vault.',
            );
          }
          part.tusUrl = url;
          save(transfer);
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
      if (!(
        error instanceof TusUploadError &&
        (error.statusCode === 409 || error.statusCode === 404)
      ))
        throw error;
      if (!(await alreadyReceived(transfer, part, signal))) {
        if (error.statusCode === 404 && part.tusUrl && !signal.aborted) {
          // Recreate the same artifact on the same reservation when retention removed it.
          part.tusUrl = null;
          save(transfer);
        }
        throw error;
      }
    }
    checkPublishCancelled(signal);
    part.done = true;
    save(transfer);
  }
  const link = await requestViewLink({
    ...destination,
    fetchImpl: publishFetch,
    acceptToken: transfer.grantDigest
      ? async (token) =>
          (await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, token)) !==
          transfer.grantDigest
      : undefined,
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (!link || !Number.isSafeInteger(link.expiresAt) || link.expiresAt <= Date.now())
    throw new Error('Couldn’t get the playback link. Retry to get the link for this upload.');
  return link;
}
