import * as Linking from 'expo-linking';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { type ReactNode, useState } from 'react';

import { getDestination } from '@/db/destinations';
import { draftPlaceQuery } from '@/db/drafts';
import { listPublishVaults } from '@/db/publish-vaults';
import { PUBLIC_VAULT_SERVER } from '@/features/upload/core/publish-reservation';
import { type UploadTargets, UploadTargetsContext } from '@/features/upload/core/target-provider';
import { videoReplyTarget } from '@/features/upload/core/video-replies';

import { isSpentLink } from './destination-options';
import { DestinationSelector } from './destination-selector';
import { shareUploadLink, playUpload } from './link-actions';
import { webReturn } from './link-messages';
import {
  nativeReturnFor,
  type PublishOption,
  returnToFor,
  type SavedVault,
  uploadChoice,
} from './upload-choice';
import { useDestinations, usePlaceLabels } from './use-destinations';

export function PoolTargets({ draftId, children }: { draftId: string; children: ReactNode }) {
  const targets = usePoolTargets(draftId);
  return <UploadTargetsContext.Provider value={targets}>{children}</UploadTargetsContext.Provider>;
}

export function usePoolTargets(draftId: string): UploadTargets {
  const { destinations: pool, ready: poolReady } = useDestinations();
  const placeLabels = usePlaceLabels();
  const { data: draftRows } = useLiveQuery(draftPlaceQuery(draftId), [draftId]);
  const draft = draftRows[0];
  const [saved, setSaved] = useState<SavedVault[]>([]);
  const [picked, setPicked] = useState<PublishOption | null>(null);
  const [replyAvailable, setReplyAvailable] = useState(false);
  const choice = {
    draft,
    pool,
    poolReady,
    placeLabel: draft ? placeLabels(draft.server, draft.ref) : null,
    picked,
  };
  const { options, selected } = uploadChoice({ ...choice, saved });
  const canPostReply =
    replyAvailable && selected?.kind === 'server' && selected.server === PUBLIC_VAULT_SERVER;

  return {
    available: poolReady && !!draft,
    beginPicking() {
      const latest = listPublishVaults();
      setSaved(latest);
      setReplyAvailable(!!videoReplyTarget(draftId));
      // Freeze even a default at the moment the picker opens. If its private link expires while
      // the person reads the sheet, they must explicitly choose a different destination.
      setPicked(uploadChoice({ ...choice, saved: latest }).selected);
    },
    picker: (busy, error) => (
      <DestinationSelector
        options={options}
        selected={selected}
        canPostReply={canPostReply}
        onSelect={setPicked}
        disabled={busy}
        error={error}
      />
    ),
    picked:
      selected && selected.kind !== 'missing'
        ? { name: selected.name, spokenName: `${selected.name}, ${selected.server}`, canPostReply }
        : null,
    async resolvePicked() {
      if (!selected || selected.kind === 'missing') return null;
      if (selected.kind === 'server') {
        if (selected.server !== PUBLIC_VAULT_SERVER) {
          const latest = listPublishVaults();
          if (!latest.some((vault) => vault.server === selected.server)) {
            setSaved(latest);
            return null;
          }
        }
        return {
          destinationId: null,
          destination: { server: selected.server, token: null, artifactId: '', ref: null },
        };
      }
      const stored = await getDestination(selected.id).catch(() => {
        throw new Error('Couldn’t read the selected upload link. Retry or reconnect this Vault.');
      });
      if (
        !stored ||
        stored.server !== selected.server ||
        stored.ref !== selected.ref ||
        isSpentLink(stored.ref, stored.token, Date.now())
      )
        return null;
      const { server, token, artifactId, ref } = stored;
      return {
        destinationId: selected.id,
        destination: { server, token, artifactId, ref },
        returnTo: returnToFor(draft, stored),
      };
    },
    nativeReturn: nativeReturnFor(draft, () => draftPlaceQuery(draftId).get(), Linking.openURL),
    webReturn,
    openPlayer: playUpload,
    share: shareUploadLink,
  };
}
