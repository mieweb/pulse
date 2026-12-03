import type { ReturnTo } from '@/features/upload/core/types';
import { hostOf, shortHost } from '@/utils/format';

import { cleanApp, readReturnUrl } from './deep-link';
import type { DestinationOption } from './destination-options';
import { openNewLink } from './link-messages';
import { readNativeReturnUrl } from './native-return';

/** What the export screen knows of the draft (`draftPlaceQuery`): its place, if it has one. */
export type DraftPlace = {
  server: string | null;
  ref: string | null;
  name: string | null;
  uploadStatus: 'uploading' | 'uploaded' | null;
};

export type UploadChoice = {
  /** The pool as the picker lists it: the draft's own destination first. */
  destinations: DestinationOption[];
  /** The destination for the place the draft was recorded for, while one is in the pool. */
  ownDestination: DestinationOption | null;
  /** The destination Upload uses: the person's pick, else the default. */
  selectedId: string | null;
  /**
   * What to say when the draft was recorded for a place and that place has no destination to
   * upload to (its link expired, was spent on an upload that failed or was cancelled, or was
   * removed); `null` otherwise.
   */
  reopen: string | null;
};

/**
 * Which destination a draft's Upload uses.
 *
 * A draft recorded for a place (a link that named one opened its recorder) uploads to that
 * place's destination, preselected. It never falls back to another one by itself: with its own
 * gone, nothing is selected and the screen says to open a new link for the place — named by the
 * draft's own name, else by the place's label while its expired row is still in the pool
 * (`placeLabel`), else by the server's host. The person can still pick another destination.
 *
 * Any other draft (a Blank project, a Duplicate, an imported `.pulse`) is never given a place:
 * a place's link is another ticket's single upload, so one tap must not spend it on this draft.
 * It defaults to the newest destination that isn't a place (a server paired without a `ref`),
 * else to nothing, and the person picks. Places stay in the list to pick.
 *
 * Nothing is decided before it is known: no default until the draft has loaded (`draft`
 * undefined), and no "open a new link" until the pool has (`poolReady`) — an empty pool that
 * is only still loading isn't a missing link.
 */
export function uploadChoice(args: {
  draft: DraftPlace | undefined;
  pool: readonly DestinationOption[];
  poolReady: boolean;
  placeLabel: string | null;
  pickedId: string | null;
}): UploadChoice {
  const { draft, pool, poolReady, placeLabel, pickedId } = args;
  const place = draft?.server && draft.ref ? { server: draft.server, ref: draft.ref } : null;
  const ownDestination = place
    ? (pool.find((d) => d.server === place.server && d.ref === place.ref) ?? null)
    : null;
  const destinations = ownDestination
    ? [ownDestination, ...pool.filter((d) => d !== ownDestination)]
    : [...pool];
  const defaultId = !draft
    ? null
    : place
      ? (ownDestination?.id ?? null)
      : (pool.find((d) => d.ref === null)?.id ?? null);
  const selectedId = pickedId && pool.some((d) => d.id === pickedId) ? pickedId : defaultId;
  // Only an unsent draft: uploading, its link was just claimed; uploaded, it needs none.
  const reopen =
    place && poolReady && !ownDestination && draft?.uploadStatus == null
      ? openNewLink({
          label: draft?.name || placeLabel,
          host: shortHost(hostOf(place.server)),
        })
      : null;
  return { destinations, ownDestination, selectedId, reopen };
}

/**
 * The way back to offer after uploading `draft` to `destination`: the destination's return URL,
 * and only when it is the draft's own place (the same server AND ref) — a host's return page is
 * for the place its link was opened from, not for whatever was uploaded to it. The URL and app
 * name are read as the pool reads them (`destinationOptions`), so a row as stored will do.
 */
export function returnToFor(
  draft: DraftPlace | undefined,
  destination: Pick<DestinationOption, 'server' | 'ref' | 'returnUrl' | 'app'>,
): ReturnTo | null {
  if (!draft?.server || !draft.ref) return null;
  if (destination.server !== draft.server || destination.ref !== draft.ref) return null;
  const url = readReturnUrl(destination.returnUrl)?.url;
  return url ? { url, app: cleanApp(destination.app) } : null;
}

type NativeReturnProject = Pick<DraftPlace, 'uploadStatus' | 'server'> & {
  nativeReturnUrl: string | null;
  uploadedToOwnPlace: boolean;
};

/** Only a delivery to this project's registered place unlocks the originating app. */
function deliveredCallback(draft: NativeReturnProject | undefined): string | null {
  return draft?.uploadStatus === 'uploaded' && draft.uploadedToOwnPlace && draft.server
    ? readNativeReturnUrl(draft.nativeReturnUrl, draft.server)
    : null;
}

export function nativeReturnFor(
  draft: NativeReturnProject | undefined,
  readProject: () => NativeReturnProject | undefined,
  openUrl: (url: string) => Promise<unknown>,
): { app: string; open(): Promise<void> } | null {
  const url = deliveredCallback(draft);
  if (!url) return null;
  return {
    app: 'TimeHuddle',
    async open() {
      // Recheck the project and its last delivery at the tap. A newer upload, deletion or
      // invalid stored route can invalidate the action between rendering and pressing it.
      if (deliveredCallback(readProject()) !== url) throw new Error('Return is unavailable.');
      await openUrl(url);
    },
  };
}
