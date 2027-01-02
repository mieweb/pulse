import type { ResolvedTitleCard } from '@/core/title-card';
import type { PairedDestination } from '@/db/destinations';
import type { Segment } from '@/db/schema';
import type { CaptionLine } from '@/features/transcription/compose';

/**
 * The selected Vault and its single-artifact credential (pairing or publish reservation). The bearer
 * `token` lives in expo-secure-store (not the drizzle row); it's carried on the
 * session so the manager can upload without a re-fetch.
 */
export type Destination = PairedDestination;

/** The rendered video, usually the persisted export in the draft folder. */
export type MergedOutput = { path: string; durationMs: number };

/**
 * One paired upload run for a draft. Captured at claim time — while the export screen is
 * foreground and the merge is done — and held in memory only: the upload lives as
 * long as the app does. After a kill there is nothing to resume from; the next
 * launch fails the draft instead.
 */
export type UploadSession = {
  draftId: string;
  destination: Destination;
  segments: Segment[];
  merged: MergedOutput;
  /** Approved image or final presentation time frozen when the destination was claimed. */
  titleCard: ResolvedTitleCard | null;
  /** The captions as composed when Upload was tapped (what the export screen showed), so a model
   * switch while the upload waits can't drop them; null if they couldn't be read then. */
  captions: { lines: CaptionLine[]; y: number | null } | null;
  /**
   * The host page to offer as the way back once this upload is in ("Back to …"), when the draft
   * was uploaded to its own place and that place's link carried one. Carried here because the
   * destination row is gone from the moment it is claimed, and the person may leave the upload
   * screen and come back while it runs.
   */
  returnTo?: ReturnTo | null;
};

/**
 * What spending a target on a draft takes (`uploads.claim`): the target (`destinationId` names the
 * row it is spent from), the draft's clips and its merged video, and the way back to the host.
 */
export type UploadClaim = {
  draftId: string;
  /** Null for an anonymous reservation requested from the selected server at Publish. */
  destinationId: string | null;
  destination: Destination;
  segments: UploadSession['segments'];
  merged: UploadSession['merged'];
  returnTo?: UploadSession['returnTo'];
  /** Only the explicit Post reply action opts into the current video's thread. */
  postReply?: true;
};

/** A place link's way back: its `return` URL (as `readReturnUrl` accepts it) and `app` name. */
export type ReturnTo = { url: string; app: string | null };

export type UploadProgress = { bytesSent: number; totalBytes: number };

/**
 * What an in-flight upload is actually doing. A run spends real time before (and
 * between) byte transfers — preparing the export and building/uploading the small
 * related artifacts — and each of those used to render as an indistinguishable
 * `Uploading… 0%`. Only `video` carries meaningful byte progress; the rest are
 * label-only.
 */
export type UploadPhase = 'preparing' | 'captions' | 'manifest' | 'thumbnail' | 'video';

/**
 * Live, per-draft upload state the UI subscribes to via `useSyncExternalStore`.
 * Progress ticks live in memory. A recoverable publish pauses on its selected Vault.
 * A finished upload or a failed paired upload returns to idle.
 */
export type LiveUploadState =
  | { status: 'idle' }
  | { status: 'uploading'; phase: UploadPhase; progress: number }
  | { status: 'paused'; server: string; message: string };
