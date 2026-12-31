import * as Crypto from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { getInfoAsync } from 'expo-file-system/legacy';

import { claimPublishDestination, deleteDestination } from '@/db/destinations';
import {
  burnUploadPairing,
  getDraftName,
  publishedLinkCandidates,
  publishedLinkSlot,
  nextPublishedLinkSlot,
  getUploadingDraftIds,
  markUploaded,
  setUploadDestination,
} from '@/db/drafts';
import { deleteSavedLink, getSavedLink, setSavedLink } from '@/db/secure-token';
import { readTitleCard } from '@/db/title-card';
import { writePublishedMp4 } from '@/features/export/published-mp4';
import { renderTitleCard } from '@/features/export/title-card';
import { linesToVtt } from '@/features/transcription/vtt';
import { getDraftCaptions } from '@/features/transcription/draft-captions';
import { toFileUri } from '@/utils/file-store';
import { hostOf } from '@/utils/format';
import { userMessage } from '@/utils/user-message';

import { buildBeatManifest } from './beat-manifest';
import { isTokenExpired } from './capability-token';
import { acceptsSingleFileMp4, checkCapabilities } from './capabilities';
import { keepAlive } from './keep-alive';
import {
  cancelOrphanedUploadTasks,
  cleanupStaleUploadTempFiles,
  uploadChunkNative,
} from './native-chunk-upload';
import { readPublishedMetadata } from './published-metadata';
import { writeUploadThumbnail } from './upload-thumbnail';
import { uploadNotify } from './notify';
import {
  type ArtifactKind,
  cancelTusUpload,
  TusUploadError,
  type TusUploadOptions,
  uploadViaTus,
} from './tus-client';
import {
  describeError,
  formatBytes,
  formatRate,
  formatSeconds,
  shortId,
  uploadLog,
} from './upload-log';
import type {
  Destination,
  LiveUploadState,
  ReturnTo,
  UploadPhase,
  UploadProgress,
  UploadClaim,
  UploadSession,
} from './types';
import { artifactUrl, isPreviousArtifactLink, requestViewLink, urlForSharing } from './view-link';
import { checkPublishCancelled } from './publish-chunk';
import {
  burnPublish,
  discardPublish,
  forgetPublish,
  preparePublish,
  loadPublishToken,
  PublishFileError,
  recoverPublishes,
  transferPublish,
  type PublishTransfer,
} from './publish-transfer';
import {
  discoverPublishServer,
  inspectPublishServer,
  PUBLIC_VAULT_SERVER,
  PublishReservationError,
  type PublishServer,
} from './publish-reservation';
import { cacheDir } from '@/utils/storage-root';

/** Every failure spends the link, so the way to try again is a new one. */
const NEW_LINK = 'open a new link to try again.';

/** Failures that need more than a new link say so themselves, and are shown as-is. */
const STOPPED_MESSAGE = {
  expired: `Upload link expired — ${NEW_LINK}`,
  'version-too-old':
    'This server needs a newer version of Pulse — update the app, then open a new link.',
  'version-too-new':
    'This server hasn’t been updated for this version of Pulse yet — open a new link once it is.',
  'video-missing': 'The video is no longer available — reopen the draft, then open a new link.',
} as const;

/** Names the step a failure happened in, after the reason. */
const PHASE_NAME: Record<UploadPhase, string> = {
  preparing: 'Preparing',
  captions: 'Captions',
  manifest: 'Beat manifest',
  thumbnail: 'Thumbnail',
  video: 'Video',
};

/** How long to wait for a view link after an upload; the upload has already finished by then. */
const VIEW_LINK_TIMEOUT_MS = 15_000;

/** Where a run writes its captions, beat manifest and generated thumbnail before uploading them. */
const TEMP_DIR_NAME = 'uploads';

/** A failure whose message is the whole toast (see `STOPPED_MESSAGE`). */
class UploadStoppedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UploadStoppedError';
  }
}

/** Stable idle reference so `useSyncExternalStore`'s `getSnapshot` returns `===` for untouched drafts. */
const IDLE: LiveUploadState = { status: 'idle' };

/** Re-check ownership after preparing the link, immediately before writing the clipboard. */
export type CopyLink = (url: string, isCurrent: () => boolean) => Promise<boolean>;

/**
 * A finished upload's playback link. A shareable one is kept across restarts: a read-only view link
 * (protocol 2.2) until it expires, or the plain link from a server without tokens, which carries
 * no secret. A Vault with no public link can still complete a paired upload.
 */
export type PlaybackLink = {
  url: string;
  previewId?: string;
  /** When it stops working, in ms since the epoch; `null` if unknown (tokenless or opaque). */
  expiresAt: number | null;
  shareable: boolean;
};

/**
 * A finished upload, once the user has been told (see `announceFinish`): `seq` orders them, so a
 * screen can tell one that happened while it was open from one before; `copied` says whether its
 * link went to the clipboard. It also carries what the upload screen offers after it, however often
 * that screen was left and opened again meanwhile.
 */
export type UploadAnnouncement = {
  seq: number;
  copied: boolean;
  /** When it finished, in ms since the epoch. */
  at: number;
  /** The way back to the host the upload's link carried, if any (`UploadSession.returnTo`). */
  returnTo: ReturnTo | null;
};

type FinishedDelivery = Pick<UploadAnnouncement, 'at' | 'returnTo'>;

function saveDeliveryReceipt(
  slot: string,
  destination: Destination,
  { at, returnTo }: FinishedDelivery,
  link: Pick<PlaybackLink, 'url' | 'expiresAt' | 'previewId'> | null,
): Promise<void> {
  return setSavedLink(slot, {
    url: link?.url ?? null,
    ...(link?.previewId && { previewId: link.previewId }),
    expiresAt: link?.expiresAt ?? null,
    ...(returnTo && {
      hostReturn: {
        ...returnTo,
        at,
        server: destination.server,
        artifactId: destination.artifactId,
      },
    }),
  });
}

/** Whether `link` still opens at `now` (ms since the epoch). */
export function isLinkLive(link: PlaybackLink | null, now: number): link is PlaybackLink {
  return link !== null && (link.expiresAt === null || link.expiresAt > now);
}

/**
 * Integrity digest of a finished file as `md5:<hex>`, computed natively and off
 * the JS thread by the legacy `getInfoAsync`. Two deliberate choices here:
 *
 * - MD5, not SHA-256: pulsevault's checksum hook is at-rest corruption/tampering
 *   detection on the finished artifact (see `createChecksumValidator` server-side),
 *   not a security boundary, and the server verifies `md5` alongside sha256/sha1.
 *   The old SHA-256 path had to copy the ENTIRE file into JS memory (`file.bytes()`)
 *   because expo-crypto has no streaming digest — seconds of dead time and a memory
 *   spike proportional to the export before an upload could even start.
 * - Legacy `getInfoAsync`, not the modern `File.md5` / `file.info({ md5 })`: the
 *   modern accessors are synchronous native calls that would block the JS thread
 *   for the whole hash of a large export. Revisit if the new API gains async md5.
 */
async function md5Checksum(file: File): Promise<string> {
  const info = await getInfoAsync(file.uri, { md5: true });
  if (!info.exists || !info.md5) {
    throw new Error(`Could not read ${file.name} to compute its checksum`);
  }
  return `md5:${info.md5}`;
}

function tempFile(name: string): File {
  const dir = new Directory(cacheDir(), TEMP_DIR_NAME);
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, name);
  if (file.exists) file.delete();
  return file;
}

/** Writes text to a fresh temp file under the cache dir so it can be uploaded like any other File. */
function writeTempTextFile(name: string, contents: string): File {
  const file = tempFile(name);
  file.write(contents);
  return file;
}

/** Best-effort bearer DELETE of uploads a run created; a missed one ages out via server retention. */
async function discard(urls: readonly string[], token: string | null): Promise<void> {
  await Promise.all(
    urls.map((url) =>
      cancelTusUpload(url, token).catch((err) => {
        uploadLog.warn(`couldn’t delete an upload: ${describeError(err)}`);
      }),
    ),
  );
}

/** `draft 1a2b3c4d` — how the log names a draft. */
const draftLabel = (draftId: string) => `draft ${shortId(draftId)}`;

/** The video or one of its related artifacts — the input to `uploadOne`. */
type ArtifactInput = Pick<
  TusUploadOptions,
  'artifactId' | 'filename' | 'kind' | 'relatedTo' | 'checksum' | 'pulseFormat' | 'name' | 'file'
>;

type Session =
  | (UploadSession & { publish?: never })
  | { draftId: string; destination: Destination; publish: PublishTransfer; returnTo?: never };

/** What one run owns while it's live: the handles its cancel and cleanup need. */
type Run = {
  session: UploadSession;
  signal: AbortSignal;
  /** Every upload URL this run created, so cancel and failure can DELETE them. */
  created: string[];
  /** Temp files this run wrote, deleted when it settles. */
  temps: File[];
};

/**
 * The app-wide, screen-independent upload engine. A module-scope singleton
 * (created once at import, exported as `uploads`) that owns a queue of upload
 * sessions and drives them to completion regardless of which screen is mounted
 * or whether the app is foregrounded.
 *
 * Anonymous reservations and paired Vaults with read-only view links use the durable
 * publish journal. It retains the exact files and TUS locations for retry or relaunch.
 * Older paired Vaults use the in-memory upload session. A failure or process stop spends
 * that link, and the draft is available for a new one.
 *
 * Races between a cancel and a finish are decided by the database: `markUploaded`
 * and `burnUploadPairing` only act on a draft that is still `uploading`, and
 * whichever lands first wins.
 */
class BackgroundUploadManager {
  private readonly listeners = new Set<() => void>();
  private readonly live = new Map<string, LiveUploadState>();
  private readonly sessions = new Map<string, Session>();
  private readonly paused = new Map<string, PublishTransfer>();
  private readonly controllers = new Map<string, AbortController>();
  private readonly created = new Map<string, string[]>();
  private readonly playbackLinks = new Map<string, PlaybackLink>();
  private readonly announcing = new Map<string, PlaybackLink | null>();
  private readonly announcements = new Map<string, UploadAnnouncement>();
  private announcementSeq = 0;
  /** Drafts with a claim in flight, so a double tap uploads once — and a cancel mid-claim sticks. */
  private readonly claiming = new Map<
    string,
    { cancelled: boolean; controller?: AbortController }
  >();
  private running = false;
  /** The launch check — nothing claims or uploads until it has settled. */
  private launch: Promise<void> | null = null;

  /**
   * Foreground failure surface, registered by the shell at startup (`startUploads`)
   * (inverted dependency — this module stays React-free). A failure is a toast
   * in the foreground and `uploadNotify.failed` in the background (which no-ops
   * in the foreground, so they never double up).
   */
  private showToast: ((message: string, kind?: 'success' | 'error') => void) | null = null;
  registerToast(showToast: (message: string, kind?: 'success' | 'error') => void): void {
    this.showToast = showToast;
  }

  /**
   * How a finished upload's link reaches the clipboard, set by the Pulse app's shell; resolves
   * whether it got there. The embed sets none (it has no clipboard), so nothing is copied there.
   * Injected, like the toast, so this module never imports the clipboard.
   */
  private copyLink: CopyLink | null = null;
  setCopyLink(copyLink: CopyLink | null): void {
    this.copyLink = copyLink;
  }

  // ---- subscription surface (useSyncExternalStore) ----

  readonly subscribe = (cb: () => void): (() => void) => {
    this.listeners.add(cb);
    return () => {
      this.listeners.delete(cb);
    };
  };

  readonly getDraftState = (draftId: string): LiveUploadState => this.live.get(draftId) ?? IDLE;

  /** The draft's last finished upload's link this session, whether or not it still works. */
  readonly getPlaybackLink = (draftId: string): PlaybackLink | null => {
    const link = this.playbackLinks.get(draftId);
    return link?.shareable ? link : null;
  };

  private setPlaybackLink(draftId: string, link: PlaybackLink | null): void {
    if (link) this.playbackLinks.set(draftId, link);
    else this.playbackLinks.delete(draftId);
  }

  /** The draft's last finished upload the user was told about this session, if any. */
  readonly getAnnouncement = (draftId: string): UploadAnnouncement | null =>
    this.announcements.get(draftId) ?? null;

  private emit(): void {
    for (const cb of this.listeners) cb();
  }

  private setLive(draftId: string, state: LiveUploadState): void {
    if (state.status === 'idle') this.live.delete(draftId);
    else this.live.set(draftId, state);
    this.emit();
  }

  /**
   * What to tell the user about a failure: the instruction first — the toast shows two lines —
   * then the reason and the step it happened in. Reads the live state for the step, so it must
   * run BEFORE the state resets.
   */
  private failureMessage(draftId: string, err: unknown): string {
    if (err instanceof UploadStoppedError) return err.message;
    // 426 Upgrade Required mid-upload: the server was upgraded past this app (PROTOCOL.md §7.2).
    if (err instanceof TusUploadError && err.statusCode === 426) {
      return STOPPED_MESSAGE['version-too-old'];
    }
    // Only a short, plain reason reaches the toast: a server's body or a native error (an NSURL
    // domain string, a Java stack) means nothing there, so it's dropped, and the toast keeps just
    // the instruction. `fail` logs the full error, with the step, for Debug logs.
    const reason = userMessage(err, '', 'upload');
    if (!reason) return `Upload failed — ${NEW_LINK}`;
    const live = this.live.get(draftId);
    const detail = live?.status === 'uploading' ? `${PHASE_NAME[live.phase]}: ${reason}` : reason;
    return `Upload failed — ${NEW_LINK} (${detail})`;
  }

  // ---- public API ----

  /**
   * Once per launch, before anything uploads: cancel transfers an earlier process
   * left in the iOS background session and clear upload temp files. Resume each anonymous
   * or paired publish with a matching journal. A preparation interrupted before it claimed
   * its target and an interrupted legacy upload are both released for another attempt.
   * A draft with an outbox job (`upload_jobs`, the embed's) is never failed here: that
   * job is its only upload state, and the outbox's launch rule resumes it (AD33;
   * `getUploadingDraftIds` leaves it out).
   * Idempotent: every call returns the same promise.
   */
  prepareLaunch(): Promise<void> {
    this.launch ??= this.settleLaunch();
    return this.launch;
  }

  private async settleLaunch(): Promise<void> {
    const orphaned = await cancelOrphanedUploadTasks();
    if (orphaned > 0) {
      uploadLog.info(`launch: cancelled ${orphaned} upload task(s) an earlier run left behind`);
    }
    cleanupStaleUploadTempFiles();
    try {
      const temps = new Directory(cacheDir(), TEMP_DIR_NAME);
      if (temps.exists) temps.delete();
    } catch {
      // Locked — the next launch tries again.
    }
    // Restore the last receipt before a recovered transfer can commit a newer one.
    await this.restoreLinks();
    try {
      // Claims wait for this check, so nothing in this process is running any of these.
      const publishes = await recoverPublishes();
      let interrupted = 0;
      for (const draftId of await getUploadingDraftIds()) {
        const publish = publishes.get(draftId);
        if (publish) {
          this.queuePublish(publish);
        } else if (await burnUploadPairing(draftId)) interrupted++;
      }
      if (interrupted > 0) {
        uploadLog.warn(`launch: ${interrupted} upload(s) stopped when the app did; unpaired`);
        const what = interrupted === 1 ? 'An upload' : `${interrupted} uploads`;
        this.showToast?.(`${what} didn’t finish — ${NEW_LINK}`, 'error');
        // The launch may be in the background (iOS relaunches the app for a finished transfer).
        void uploadNotify.failed();
      }
    } catch (err) {
      // Best-effort: a draft left `uploading` stays locked until the next launch settles it.
      uploadLog.warn(`launch check failed: ${describeError(err)}`);
    }
  }

  /** Bring back the saved links of uploaded drafts that still work, and forget expired ones. */
  private async restoreLinks(): Promise<void> {
    try {
      for (const {
        id: draftId,
        slot,
        status,
        server,
        artifactId,
      } of await publishedLinkCandidates()) {
        const link = await getSavedLink(slot ?? draftId);
        if (!link) continue;
        const superseded =
          status === 'uploaded' &&
          server &&
          artifactId &&
          link.url &&
          isPreviousArtifactLink(link.url, server, artifactId);
        if (superseded || (link.expiresAt !== null && link.expiresAt <= Date.now())) {
          await deleteSavedLink(slot ?? draftId);
          continue;
        }
        if (link.url) {
          this.playbackLinks.set(draftId, {
            url: link.url,
            ...(link.previewId && { previewId: link.previewId }),
            expiresAt: link.expiresAt,
            shareable: true,
          });
        }
        if (
          link.hostReturn &&
          status === 'uploaded' &&
          link.hostReturn.server === server &&
          link.hostReturn.artifactId === artifactId
        ) {
          const { at, url, app } = link.hostReturn;
          this.announcements.set(draftId, { seq: 0, copied: false, at, returnTo: { url, app } });
        }
      }
    } catch {
      // Best-effort: a link that can't be read just isn't offered.
    }
    this.emit();
  }

  /**
   * Spend a pool destination on a draft and start uploading it. The draft is written
   * `uploading` FIRST, then the pool row is removed: a kill between the two leaves an
   * `uploading` draft the launch check fails cleanly. The pool delete is the arbiter
   * when two drafts claim one link — the loser unpairs itself. A double tap on the
   * same draft is ignored.
   */
  async claim(params: UploadClaim): Promise<void> {
    const { draftId, destinationId, destination } = params;
    if (params.postReply && (destinationId !== null || destination.server !== PUBLIC_VAULT_SERVER))
      throw new Error('Choose the public PulseVault to post a reply.');
    const previousClaim = this.claiming.get(draftId);
    if (previousClaim?.cancelled) {
      throw new Error('The previous upload is still cancelling. Try Publish again in a moment.');
    }
    if (previousClaim || this.getDraftState(draftId).status !== 'idle') return;
    const controller = new AbortController();
    const pending = { cancelled: false, controller };
    this.claiming.set(draftId, pending);
    try {
      await this.launch;
      if (this.getDraftState(draftId).status !== 'idle' || pending.cancelled) return;
      // The previous read-only URL remains usable until a new publish succeeds. A pending
      // announcement, including its host return and clipboard action, belongs to its own attempt.
      this.announcing.delete(draftId);
      const previous = this.announcements.get(draftId);
      if (previous?.returnTo) this.announcements.set(draftId, { ...previous, returnTo: null });
      const checked =
        destinationId === null
          ? await discoverPublishServer(destination.server, controller.signal)
          : await inspectPublishServer(destination.server, controller.signal);
      if (pending.cancelled) return;
      if (destinationId !== null && !checked.capabilities.viewLinks) {
        await this.claimLegacy(params, destinationId, pending);
      } else {
        await this.claimPublish(params, checked, controller);
      }
    } catch (error) {
      if (!pending.cancelled) throw error;
    } finally {
      this.claiming.delete(draftId);
    }
  }

  /** A Vault predating read-only links retains the original single-use upload transport. */
  private async claimLegacy(
    params: UploadClaim,
    destinationId: string,
    pending: { cancelled: boolean },
  ): Promise<void> {
    const { draftId, destination, segments, merged, returnTo = null } = params;
    const titleCard = await readTitleCard(draftId, segments, merged.durationMs);
    // The captions now, as the export screen shows them (see UploadSession.captions).
    const captions = await getDraftCaptions(draftId).catch((e: unknown) => {
      uploadLog.warn(`${draftLabel(draftId)}: couldn’t read the captions yet: ${describeError(e)}`);
      return null;
    });
    uploadLog.info(
      `${draftLabel(draftId)}: upload to ${hostOf(destination.server)} ` +
        `(video ${shortId(destination.artifactId)})`,
    );
    try {
      await this.launch;
      if (this.getDraftState(draftId).status !== 'idle') return;
      await setUploadDestination(draftId, destination);
      // Spent only while the row still holds the link this upload read: a newer link for the
      // place that replaced it meanwhile is left for the next upload.
      if (!(await deleteDestination(destinationId, destination))) {
        uploadLog.warn(
          `${draftLabel(draftId)}: another draft used that link first, or it was replaced`,
        );
        await burnUploadPairing(draftId, destination.artifactId);
        return;
      }
      // Cancelled (from Home's ⋯ menu) while this was starting: unpair it here too, since a cancel
      // that ran before the pairing landed found nothing to unpair.
      if (pending.cancelled) {
        await burnUploadPairing(draftId, destination.artifactId);
        return;
      }
      this.enqueue({ draftId, destination, segments, merged, captions, titleCard, returnTo });
    } catch (err) {
      // The pairing or the pool write failed: undo the pairing (if it landed) rather than leave
      // the draft locked with nothing uploading it.
      uploadLog.warn(`${draftLabel(draftId)}: couldn’t start: ${describeError(err)}`);
      await burnUploadPairing(draftId, destination.artifactId).catch(() => false);
      this.showToast?.('Couldn’t start the upload — try again.', 'error');
    }
  }

  private async claimPublish(
    params: UploadClaim,
    checked: PublishServer,
    controller: AbortController,
  ): Promise<void> {
    const { draftId, destinationId, destination, merged, returnTo } = params;
    const server = checked.server;
    const lockId = Crypto.randomUUID();
    let publish: PublishTransfer | undefined;
    try {
      await this.launch;
      if (this.getDraftState(draftId).status !== 'idle') return;
      checkPublishCancelled(controller.signal);
      // Lock the export before composing the sidecars. A kill before a reservation is saved
      // releases this temporary claim at launch without spending a publishing slot.
      await setUploadDestination(draftId, { server, artifactId: lockId });
      this.setLive(draftId, { status: 'uploading', phase: 'preparing', progress: 0 });
      publish = await preparePublish(
        draftId,
        checked,
        merged,
        controller.signal,
        destinationId === null ? undefined : { destination, returnTo },
        params.postReply,
      );
      checkPublishCancelled(controller.signal);
      if (isTokenExpired(publish.destination.token, Date.now())) {
        throw new PublishFileError(
          destinationId
            ? 'This upload link expired. Open a fresh link from this Vault.'
            : 'The reservation expired. Tap Publish for a new reservation.',
        );
      }
      if (destinationId === null) {
        await setUploadDestination(draftId, publish.destination);
      } else if (!(await claimPublishDestination(draftId, lockId, destinationId, destination))) {
        throw new PublishFileError(
          'This upload link changed or was already used. Open a fresh link from this Vault.',
        );
      }
      checkPublishCancelled(controller.signal);
      this.queuePublish(publish);
    } catch (error) {
      await burnUploadPairing(draftId, lockId);
      if (publish) {
        await burnUploadPairing(draftId, publish.destination.artifactId);
        // A locked Keychain leaves the journal for the next launch. Keep the claim error.
        await forgetPublish(publish).catch(() => {});
      }
      this.setLive(draftId, IDLE);
      if (!controller.signal.aborted) {
        if (error instanceof PublishReservationError || error instanceof PublishFileError)
          throw error;
        throw new Error(
          'Couldn’t prepare this Pulse for publishing. Check the selected Vault and retry.',
        );
      }
    }
  }

  private queuePublish(publish: PublishTransfer): void {
    this.paused.delete(publish.draftId);
    this.enqueue({ draftId: publish.draftId, destination: publish.destination, publish });
  }

  /** Resume a paused publish with the same Vault, owner credential and artifact ids. */
  async retry(draftId: string): Promise<void> {
    const publish = this.paused.get(draftId);
    if (publish && !this.sessions.has(draftId)) this.queuePublish(publish);
  }

  private enqueue(session: Session): void {
    const { draftId, destination } = session;
    if (this.sessions.has(draftId)) return;
    // Dead on arrival — the link expired between picking it and tapping Upload.
    if (!session.publish && isTokenExpired(destination.token, Date.now())) {
      uploadLog.warn(`${draftLabel(draftId)}: the link expired before the upload started`);
      void this.fail(draftId, destination, new UploadStoppedError(STOPPED_MESSAGE.expired), []);
      return;
    }
    this.sessions.set(draftId, session);
    // Ask for notification permission now — a foreground moment (the user just tapped Upload) — so
    // the background completion/failure banner can fire later without prompting mid-upload.
    void uploadNotify.ensurePermission();
    this.setLive(draftId, { status: 'uploading', phase: 'preparing', progress: 0 });
    void this.ensureRunning();
  }

  /** Abort a draft's upload, unpair it, and DELETE what the run created. */
  async cancel(draftId: string): Promise<void> {
    // Home can see a persisted uploading draft before the launch sweep has queued its journal.
    if (!this.sessions.has(draftId) && !this.paused.has(draftId) && !this.claiming.has(draftId))
      await this.launch;
    const token = this.sessions.get(draftId)?.destination.token ?? null;
    const created = this.created.get(draftId) ?? [];
    uploadLog.info(`${draftLabel(draftId)}: cancelled; deleting ${created.length} upload(s)`);
    const publish = this.sessions.get(draftId)?.publish ?? this.paused.get(draftId);
    this.paused.delete(draftId);
    const pendingClaim = this.claiming.get(draftId);
    pendingClaim?.controller?.abort();
    if (pendingClaim) pendingClaim.cancelled = true;
    this.controllers.get(draftId)?.abort();
    this.sessions.delete(draftId);
    this.controllers.delete(draftId);
    this.created.delete(draftId);
    // The burn only clears a draft that is still `uploading` — a finish that landed first keeps
    // its `uploaded` row, and the upload stands.
    const burned = publish ? await burnPublish(publish) : await burnUploadPairing(draftId);
    if (this.getDraftState(draftId).status !== 'idle') this.setLive(draftId, IDLE);
    if (burned && publish) {
      await discardPublish(publish).catch(() => {});
    } else if (burned) void discard(created, token);
  }

  /**
   * Idempotent drain trigger — safe to call from every wake-up (AppState→active, a
   * new enqueue). If a drain is already running it returns immediately; otherwise
   * it drains the queue to empty, one session at a time.
   */
  async ensureRunning(): Promise<void> {
    if (this.running) return;
    this.running = true;
    // Whether the Android foreground service is up. Started once (lazily, only for real work) and
    // stopped once when the whole drain finishes — NOT per session, so back-to-back uploads don't
    // stop+restart the service (which Android 12+ can block when backgrounded, and which flashes
    // the notification off/on).
    let keepAliveStarted = false;
    try {
      await this.launch;
      for (;;) {
        if (!this.nextPending()) break;
        if (!keepAliveStarted) {
          // Hold the process alive while draining (Android foreground service; no-op elsewhere) so
          // a backgrounded run isn't frozen/killed.
          await keepAlive.begin();
          keepAliveStarted = true;
        }
        // Picked after the await: a cancel while the service was starting removed its session.
        const session = this.nextPending();
        if (!session) break;
        void keepAlive.note(this.notificationText());
        await this.runSession(session);
      }
    } finally {
      if (keepAliveStarted) await keepAlive.end();
      this.running = false;
    }
    // An upload enqueued while `keepAlive.end()` was in flight (a real native call on Android)
    // found `running` still set and returned — pick it up now, or it would sit at "Preparing…".
    if (this.nextPending()) void this.ensureRunning();
  }

  private notificationText(): string {
    const n = this.sessions.size;
    return n <= 1 ? 'Uploading your pulse…' : `Uploading ${n} pulses…`;
  }

  private nextPending(): Session | null {
    for (const [draftId, session] of this.sessions) {
      if (!this.controllers.has(draftId)) return session;
    }
    return null;
  }

  /**
   * The upload failed and can't continue: unpair the draft, tell the user why — a toast in the
   * foreground, a notification in the background — and DELETE what the run created. The unpairing
   * is scoped to this upload's link, so it never touches a newer claim; and a cancel that already
   * unpaired the draft owns the outcome, so this does nothing then. The DELETEs aren't awaited:
   * a slow server must not hold up the next upload.
   */
  private async fail(
    draftId: string,
    destination: Destination,
    err: unknown,
    created: readonly string[],
  ): Promise<void> {
    const message = this.failureMessage(draftId, err);
    const live = this.live.get(draftId);
    const step = live?.status === 'uploading' ? PHASE_NAME[live.phase] : 'Starting';
    uploadLog.warn(
      `${draftLabel(draftId)}: failed (${step}): ${describeError(err)}; ` +
        `deleting ${created.length} upload(s)`,
    );
    if (!(await burnUploadPairing(draftId, destination.artifactId))) return;
    this.setLive(draftId, IDLE);
    this.showToast?.(message, 'error');
    void uploadNotify.failed();
    void discard(created, destination.token);
  }

  // ---- per-session orchestration ----

  private async runSession(session: Session): Promise<void> {
    if (session.publish) {
      await this.runPublish(session.publish);
      return;
    }
    const { draftId, destination } = session;
    const controller = new AbortController();
    const run: Run = { session, signal: controller.signal, created: [], temps: [] };
    this.controllers.set(draftId, controller);
    this.created.set(draftId, run.created);
    const started = Date.now();
    try {
      // The server may have been upgraded since this destination was paired (PROTOCOL.md §7.2):
      // check again before sending anything, and stop with the pairing message if the two no
      // longer speak a common protocol. An unreachable server is left to the upload's retries.
      const compat = await checkCapabilities(destination.server, controller.signal);
      uploadLog.info(
        `${draftLabel(draftId)}: server check: ` +
          (compat.ok
            ? `protocol ${compat.capabilities.protocolRevision ?? compat.protocol}, ` +
              `view links ${compat.capabilities.viewLinks ? 'yes' : 'no'}`
            : compat.reason),
      );
      if (!compat.ok && compat.reason !== 'unreachable') {
        throw new UploadStoppedError(STOPPED_MESSAGE[compat.reason]);
      }
      await this.uploadPulse(
        run,
        acceptsSingleFileMp4(compat),
        compat.ok ? compat.capabilities.maxUploadSize : undefined,
      );
      const direct: PlaybackLink = {
        url: artifactUrl(destination.server, destination.artifactId),
        expiresAt: null,
        shareable: destination.token === null,
      };
      const finished = { at: Date.now(), returnTo: session.returnTo ?? null };
      const link = direct.shareable ? direct : null;
      const viewLinks = compat.ok && compat.capabilities.viewLinks === true;
      let slot: string | null = null;
      if (!controller.signal.aborted && (link || finished.returnTo || viewLinks)) {
        slot = nextPublishedLinkSlot(draftId);
        try {
          await saveDeliveryReceipt(slot, destination, finished, link);
        } catch {
          // Legacy Vaults have no resumable journal. Keep the delivered video and commit
          // an empty receipt if secure storage is unavailable.
          slot = null;
        }
      }
      if (
        controller.signal.aborted ||
        !(await markUploaded(draftId, destination.artifactId, slot))
      ) {
        // A cancel unpaired the draft while the last bytes or receipt landed.
        uploadLog.info(`${draftLabel(draftId)}: finished after a cancel; discarding it`);
        if (!controller.signal.aborted) this.setLive(draftId, IDLE);
        void discard(run.created, destination.token);
        return;
      }
      this.setPlaybackLink(draftId, link);
      this.setLive(draftId, IDLE);
      uploadLog.info(`${draftLabel(draftId)}: uploaded in ${formatSeconds(Date.now() - started)}`);
      // Off the drain, so a slow server holds up nothing.
      void this.announceFinish(draftId, destination, direct, viewLinks, finished);
    } catch (err) {
      // A cancel aborted this run and owns its cleanup.
      if (controller.signal.aborted) return;
      await this.fail(draftId, destination, err, run.created);
    } finally {
      for (const file of run.temps) {
        try {
          if (file.exists) file.delete();
        } catch {
          // The launch sweep clears the folder anyway.
        }
      }
      // Identity-guarded: a cancel may have cleared these, and a new claim for the same draft
      // may already have its own entries.
      if (this.controllers.get(draftId) === controller) this.controllers.delete(draftId);
      if (this.sessions.get(draftId) === session) this.sessions.delete(draftId);
      if (this.created.get(draftId) === run.created) this.created.delete(draftId);
    }
  }

  private async runPublish(publish: PublishTransfer): Promise<void> {
    const { draftId, destination } = publish;
    const controller = new AbortController();
    const { signal } = controller;
    this.controllers.set(draftId, controller);
    // Idle and paused both offer another action. Free this run's queue slot before
    // notifying listeners, even when its remaining Keychain cleanup takes longer.
    const retire = () => {
      if (this.controllers.get(draftId) !== controller) return;
      this.controllers.delete(draftId);
      if (this.sessions.get(draftId)?.publish === publish) this.sessions.delete(draftId);
    };
    try {
      destination.token = await loadPublishToken(publish);
      checkPublishCancelled(signal);
      if (isTokenExpired(destination.token, Date.now())) {
        throw new PublishFileError(
          publish.paired
            ? 'This upload link expired. Open a fresh link from this Vault.'
            : 'The upload reservation expired. Tap Publish to start a new upload.',
        );
      }
      const view = await transferPublish(publish, signal, (state) => {
        if (!signal.aborted) this.setLive(draftId, state);
      });
      checkPublishCancelled(signal);
      // Commit the receipt, including the host return for private deliveries, before marking
      // completion. A kill during this window retries only the view-link request.
      const finished = { at: Date.now(), returnTo: publish.returnTo ?? null };
      const slot = nextPublishedLinkSlot(draftId);
      await saveDeliveryReceipt(slot, destination, finished, view);
      checkPublishCancelled(signal);
      if (!(await markUploaded(draftId, destination.artifactId, slot))) return;
      const link = view ? { ...view, shareable: true } : null;
      this.setPlaybackLink(draftId, link);
      retire();
      this.setLive(draftId, IDLE);
      void this.announceFinish(draftId, destination, link, false, finished);
      await forgetPublish(publish).catch(() => {});
    } catch (e) {
      if (signal.aborted) return;
      const status = e instanceof TusUploadError ? e.statusCode : undefined;
      const refused = publish.paired
        ? 'The Vault refused this upload link. Open a fresh link from this Vault or choose another Vault.'
        : 'The Vault refused this reservation. Tap Publish for a new reservation or choose another Vault.';
      const terminal: Record<number, string> = {
        401: refused,
        403: refused,
        413: 'This Pulse exceeds the Vault’s limit. Trim it or choose another Vault.',
        415: 'This Vault doesn’t support this publication format. Choose another Vault to publish this Pulse.',
        422: 'The Vault refused a file. Reopen the draft to prepare a new upload.',
        426: 'This Vault needs a newer version of Pulse. Update Pulse or choose another Vault.',
      };
      const message = e instanceof PublishFileError ? e.message : status && terminal[status];
      if (message) {
        if (!(await burnPublish(publish))) return;
        retire();
        this.setLive(draftId, IDLE);
        this.showToast?.(message, 'error');
        void uploadNotify.failed(message);
        await discardPublish(publish).catch(() => {});
      } else {
        this.paused.set(draftId, publish);
        let message =
          'Publishing paused. Retry on this Vault, or cancel to edit or choose another Vault.';
        if (status === 429) {
          const retryAfter = e instanceof TusUploadError ? e.retryAfterMs : undefined;
          const when = retryAfter
            ? ' after ' + new Date(Date.now() + retryAfter).toLocaleString()
            : ' later';
          message = `The Vault’s allowance has been reached. Retry${when}, or cancel to choose another Vault.`;
        } else if (publish.parts.every((part) => part.done)) {
          message = 'The video arrived. Retry to get its playback link.';
        }
        retire();
        this.setLive(draftId, { status: 'paused', server: destination.server, message });
        this.showToast?.(message, 'error');
        void uploadNotify.paused();
      }
    } finally {
      retire();
    }
  }

  /**
   * Tell the user a finished upload landed, Loom-style: its shareable link goes straight to the
   * clipboard, and one toast (a notification in the background) says so. On a server with view
   * links that first waits for one (at most `VIEW_LINK_TIMEOUT_MS`), so the link copied is the
   * one to share. A link carrying the pairing token is never copied.
   */
  private async announceFinish(
    draftId: string,
    destination: Destination,
    direct: PlaybackLink | null,
    viewLinks: boolean,
    finished: FinishedDelivery,
  ): Promise<void> {
    this.announcing.set(draftId, direct);
    const link =
      (viewLinks && direct && (await this.shareableLink(draftId, destination, direct, finished))) ||
      direct;
    // A newer upload of the draft took over meanwhile: still say this one landed, but copy
    // nothing, and leave what the upload screen offers (its way back) to the newer one.
    const current = () => this.announcing.get(draftId) === direct;
    const copy = this.copyLink;
    const copied =
      current() &&
      link?.shareable === true &&
      copy !== null &&
      (await copy(urlForSharing(link), current).catch(() => false));
    uploadLog.info(`${draftLabel(draftId)}: link ${copied ? 'copied' : 'not copied'}`);
    this.showToast?.(copied ? 'Share link copied to clipboard' : 'Uploaded');
    void uploadNotify.complete(copied);
    if (!current()) return;
    this.announcing.delete(draftId);
    this.announcements.set(draftId, { seq: ++this.announcementSeq, copied, ...finished });
    this.emit();
  }

  /**
   * Swap a finished upload's direct link for a read-only view link, and keep that across
   * restarts. Resolves the view link, or `null` — keeping the direct link — when the server
   * doesn't answer in time, or a newer upload of the draft has replaced it meanwhile.
   */
  private async shareableLink(
    draftId: string,
    destination: Destination,
    direct: PlaybackLink,
    finished: FinishedDelivery,
  ): Promise<PlaybackLink | null> {
    const viewLink = await requestViewLink({
      server: destination.server,
      artifactId: destination.artifactId,
      token: destination.token,
      signal: AbortSignal.timeout(VIEW_LINK_TIMEOUT_MS),
    });
    if (!viewLink || viewLink === 'forbidden' || this.announcing.get(draftId) !== direct)
      return null;
    const link: PlaybackLink = { ...viewLink, shareable: true };
    this.playbackLinks.set(draftId, link);
    this.emit();
    const slot = publishedLinkSlot(draftId);
    if (slot) await saveDeliveryReceipt(slot, destination, finished, viewLink).catch(() => {});
    return link;
  }

  /** Set a run's live state — unless it was cancelled, whose reset stands. */
  private setRunLive(run: Run, state: LiveUploadState): void {
    if (!run.signal.aborted) this.setLive(run.session.draftId, state);
  }

  private async uploadOne(
    run: Run,
    artifact: ArtifactInput,
    onProgress?: (progress: UploadProgress) => void,
  ): Promise<void> {
    const { destination } = run.session;
    if (run.signal.aborted) throw Object.assign(new Error('Aborted'), { name: 'AbortError' });
    // Re-checked before every artifact (not just at the start of a run) — a token fine at the
    // start can go stale partway through a session.
    if (isTokenExpired(destination.token, Date.now())) {
      throw new UploadStoppedError(STOPPED_MESSAGE.expired);
    }
    await uploadViaTus({
      server: destination.server,
      token: destination.token,
      ...artifact,
      signal: run.signal,
      uploadChunk: uploadChunkNative,
      log: uploadLog,
      onProgress,
      onResourceCreated: (url) => {
        // Created after a cancel already DELETEd this run's uploads — DELETE this one too.
        if (run.signal.aborted) void discard([url], destination.token);
        else run.created.push(url);
      },
    });
  }

  /** Legacy servers receive the related artifacts before the video anchor. */
  private async uploadRelatedFiles(
    run: Run,
    captions: NonNullable<UploadSession['captions']>,
    titleCard?: Uint8Array,
  ): Promise<void> {
    const { draftId, destination, segments, merged } = run.session;
    // The small related artifacts go FIRST. The big video PATCH is the only network step that
    // survives iOS backgrounding (native background URLSession) — JS-driven fetches freeze the
    // moment the app leaves the foreground. With the video last, a backgrounded upload has only
    // the verification HEAD + status write left when the OS wakes the app for the completed
    // background transfer, instead of stalling at "100%" with captions/manifest/thumbnail
    // (all a few KB each) still queued behind a suspended JS thread.
    const related = (filename: string, kind: ArtifactKind, relatedFile: File) =>
      this.uploadOne(run, {
        artifactId: Crypto.randomUUID(),
        filename,
        kind,
        relatedTo: destination.artifactId,
        file: relatedFile,
      });

    if (captions.lines.length > 0) {
      this.setRunLive(run, { status: 'uploading', phase: 'captions', progress: 0 });
      const vttFile = writeTempTextFile(`${draftId}.vtt`, linesToVtt(captions.lines, captions.y));
      run.temps.push(vttFile);
      await related(`${draftId}.vtt`, 'captions', vttFile);
    }

    // Beat manifest: each recorded clip's start/end on the video's timeline (groundwork for HLS).
    this.setRunLive(run, { status: 'uploading', phase: 'manifest', progress: 0 });
    const manifestFile = writeTempTextFile(
      `${draftId}-beats.pulse`,
      JSON.stringify(buildBeatManifest(segments, merged.durationMs)),
    );
    run.temps.push(manifestFile);
    await related(`${draftId}-beats.pulse`, 'project', manifestFile);

    // Thumbnail (poster frame).
    this.setRunLive(run, { status: 'uploading', phase: 'thumbnail', progress: 0 });
    const thumbFile = tempFile(`${draftId}.jpg`);
    run.temps.push(thumbFile);
    if (await writeUploadThumbnail(thumbFile, merged.path, titleCard))
      await related(`${draftId}.jpg`, 'thumbnail', thumbFile);
  }

  private async uploadPulse(run: Run, singleFile: boolean, maxUploadSize?: number): Promise<void> {
    const { draftId, destination, segments, merged } = run.session;
    const source = new File(toFileUri(merged.path));
    if (!source.exists) throw new UploadStoppedError(STOPPED_MESSAGE['video-missing']);
    const captions = run.session.captions ?? (await getDraftCaptions(draftId));
    const titleCard = await renderTitleCard(run.session.titleCard, source.uri);
    let file = source;
    let draftName: string | undefined;
    if (singleFile) {
      const publicationId = Crypto.randomUUID();
      const metadata = await readPublishedMetadata(
        draftId,
        publicationId,
        merged.durationMs,
        segments,
      );
      draftName = metadata.title ?? undefined;
      file = tempFile(`published-${publicationId}.mp4`);
      run.temps.push(file);
      await writePublishedMp4({
        source,
        destination: file,
        ...metadata,
        captions,
        titleCard,
        signal: run.signal,
      });
    } else {
      draftName = await getDraftName(draftId);
      if (titleCard) {
        file = tempFile(`cover-${Crypto.randomUUID()}.mp4`);
        run.temps.push(file);
        await writePublishedMp4({ source, destination: file, titleCard, signal: run.signal });
      }
    }
    if (maxUploadSize && file.size > maxUploadSize)
      throw new UploadStoppedError(
        `The video exceeds this Vault’s ${formatBytes(maxUploadSize)} limit.`,
      );
    const hashStarted = Date.now();
    const checksum = await md5Checksum(file);
    const videoBytes = file.size ?? 0;
    uploadLog.info(
      `video: ${formatBytes(videoBytes)}, checksum took ${formatSeconds(Date.now() - hashStarted)}`,
    );

    if (!singleFile) await this.uploadRelatedFiles(run, captions, titleCard);

    // The video itself — LAST, so it's the only thing still moving when backgrounded.
    // Throttle progress to at most one store update / 200ms — the native task ticks fast; the
    // final (EOF) tick always goes through so the bar still reaches 100%.
    this.setRunLive(run, { status: 'uploading', phase: 'video', progress: 0 });
    let lastTick = 0;
    // A line at each quarter, so a stall shows as a long gap between two of them.
    let nextQuarter = 0.25;
    const videoStarted = Date.now();
    await this.uploadOne(
      run,
      {
        artifactId: destination.artifactId,
        filename: `${draftId}.mp4`,
        kind: 'video',
        pulseFormat: singleFile ? 'mp4-v1' : undefined,
        checksum,
        name: draftName,
        file,
      },
      ({ bytesSent, totalBytes }) => {
        const done = totalBytes > 0 && bytesSent >= totalBytes;
        const now = Date.now();
        if (totalBytes > 0 && nextQuarter < 1 && bytesSent / totalBytes >= nextQuarter) {
          uploadLog.info(
            `video: ${Math.round(nextQuarter * 100)}% (${formatBytes(bytesSent)}) after ` +
              formatSeconds(now - videoStarted),
          );
          while (nextQuarter < 1 && bytesSent / totalBytes >= nextQuarter) nextQuarter += 0.25;
        }
        if (!done && now - lastTick < 200) return;
        lastTick = now;
        this.setRunLive(run, {
          status: 'uploading',
          phase: 'video',
          progress: totalBytes ? bytesSent / totalBytes : 0,
        });
      },
    );
    const videoMs = Date.now() - videoStarted;
    uploadLog.info(
      `video: done, ${formatBytes(videoBytes)} in ${formatSeconds(videoMs)} ` +
        `(${formatRate(videoBytes, videoMs)} overall)`,
    );
  }
}

/** The app-wide singleton. The shell starts it for the app's lifetime (`start-uploads.ts`). */
export const uploads = new BackgroundUploadManager();
