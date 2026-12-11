import {
  PUBLIC_VAULT_ALLOWANCE,
  PUBLIC_VAULT_SERVER,
  publishServerBase,
} from '@/features/upload/core/publish-reservation';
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

/** The picker's display state contains no credentials. */
export type PublishOption = {
  id: string;
  kind: 'link' | 'server' | 'missing';
  server: string;
  ref: string | null;
  name: string;
  detail: string;
};

export type SavedVault = { server: string; label: string | null };

/** Keep legacy addresses containing userinfo, search parameters or fragments out of the UI.
 * Keep their slot in the picker so their disappearance cannot make Publish send somewhere else. */
function checkedOption(option: PublishOption): PublishOption {
  if (publishServerBase(option.server)) return option;
  return {
    ...option,
    kind: 'missing',
    name: 'Unavailable Vault',
    detail: 'Reconnect this Vault with a valid server address, or choose another destination.',
  };
}

function serverOption(server: string, label: string | null): PublishOption {
  const isPublic = server === PUBLIC_VAULT_SERVER;
  return checkedOption({
    id: `server:${server}`,
    server,
    ref: null,
    kind: 'server',
    name: label ?? (isPublic ? 'Public PulseVault' : hostOf(server)),
    detail: isPublic ? PUBLIC_VAULT_ALLOWANCE : 'This Vault sets its own publishing allowance.',
  });
}

/** A Huddle link belongs to its particular place. A missing link never selects another server. */
export function uploadChoice(args: {
  draft: DraftPlace | undefined;
  pool: readonly DestinationOption[];
  saved: readonly SavedVault[];
  poolReady: boolean;
  placeLabel: string | null;
  picked: PublishOption | null;
}): { options: PublishOption[]; selected: PublishOption | null } {
  const { draft, pool, poolReady, saved, picked } = args;
  if (!draft || !poolReady) return { options: [], selected: null };
  const options: PublishOption[] = pool.map((link) =>
    checkedOption({
      id: link.id,
      kind: 'link',
      server: link.server,
      ref: link.ref,
      name: link.label ?? hostOf(link.server),
      detail: link.expiryLabel,
    }),
  );
  let own: PublishOption | undefined;
  if (draft.server && draft.ref) {
    const index = options.findIndex(
      (option) => option.server === draft.server && option.ref === draft.ref,
    );
    if (index >= 0) [own] = options.splice(index, 1);
    if (!own) {
      const name = draft.name || args.placeLabel;
      own = checkedOption({
        id: `place:${draft.server}:${draft.ref}`,
        kind: 'missing',
        server: draft.server,
        ref: draft.ref,
        name: name ?? hostOf(draft.server),
        detail: openNewLink({ label: name, host: shortHost(hostOf(draft.server)) }),
      });
    }
    options.unshift(own);
  }

  // A registration and an active ticket for that server have different scopes. Prefer a live
  // ticket for the same server in the defaults, while preserving an explicit server choice.
  const servers = new Map(
    saved.map((vault) => [vault.server, serverOption(vault.server, vault.label)]),
  );
  if (!servers.has(PUBLIC_VAULT_SERVER))
    servers.set(PUBLIC_VAULT_SERVER, serverOption(PUBLIC_VAULT_SERVER, null));
  options.push(...servers.values());
  if (picked) {
    // A renewed ticket for the exact same place can replace the spent one. A plain single-use
    // link, or a removed registration, needs a decision before a different target can be used.
    const live = options.find(
      (o) =>
        (o.id === picked.id && o.server === picked.server) ||
        (picked.ref !== null && o.ref === picked.ref && o.server === picked.server),
    );
    if (live) return { options, selected: live };
    const missing: PublishOption = {
      ...picked,
      kind: 'missing',
      detail: 'This destination is unavailable. Reconnect it or choose another destination.',
    };
    return { options: [missing, ...options], selected: missing };
  }
  const plainLink = pool.find((link) => link.ref === null);
  const selected =
    own ??
    options.find((o) => o.id === plainLink?.id) ??
    (saved.length
      ? servers.get(saved[0].server)
      : pool.length
        ? null
        : servers.get(PUBLIC_VAULT_SERVER));
  return { options, selected: selected ?? null };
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
