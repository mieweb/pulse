import { useCallback, useSyncExternalStore } from 'react';

import { useNow } from '@/hooks/use-now';

import { EXPIRY_CHECK_INTERVAL_MS } from './capability-token';
import { isLinkLive, type UploadAnnouncement, type PlaybackLink, uploads } from './upload-manager';
import type { LiveUploadState } from './types';

/**
 * Subscribes a component to the background upload manager's live, per-draft
 * state (progress ticks and the transient uploading/done/error status). Uses
 * React's `useSyncExternalStore` — the correct primitive for an external mutable
 * store: it's tearing-safe and the manager returns a stable `===` reference for
 * an untouched draft, so idle drafts never cause spurious re-renders.
 *
 * This is the LIVE channel only (never persisted). Durable per-draft status
 * (uploading/uploaded) is read separately from SQLite via drizzle's `useLiveQuery`.
 */
export function useDraftUploadState(draftId: string): LiveUploadState {
  const getSnapshot = useCallback(() => uploads.getDraftState(draftId), [draftId]);
  return useSyncExternalStore(uploads.subscribe, getSnapshot);
}

/**
 * The draft's playback link while it still opens (see `PlaybackLink`), re-checked on a timer so an
 * expiring link drops out on its own. `null` otherwise.
 */
export function usePlaybackLink(draftId: string | null): PlaybackLink | null {
  const now = useNow(EXPIRY_CHECK_INTERVAL_MS);
  return usePlaybackLinkAt(draftId, now);
}

/** Draft rows share the library's clock instead of starting one timer per card. */
export function usePlaybackLinkAt(draftId: string | null, now: number): PlaybackLink | null {
  const getSnapshot = useCallback(
    () => (draftId ? uploads.getPlaybackLink(draftId) : null),
    [draftId],
  );
  const link = useSyncExternalStore(uploads.subscribe, getSnapshot);
  return isLinkLive(link, now) ? link : null;
}

/** The draft's last finished upload the user was told about this session (see `UploadAnnouncement`). */
export function useUploadAnnouncement(draftId: string | null): UploadAnnouncement | null {
  const getSnapshot = useCallback(
    () => (draftId ? uploads.getAnnouncement(draftId) : null),
    [draftId],
  );
  return useSyncExternalStore(uploads.subscribe, getSnapshot);
}
