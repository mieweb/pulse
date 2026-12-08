import * as Linking from 'expo-linking';
import { useLiveQuery } from 'drizzle-orm/expo-sqlite';
import { type ReactNode, useEffect, useState } from 'react';
import { Alert, AppState } from 'react-native';

import { getDestination } from '@/db/destinations';
import { draftPlaceQuery } from '@/db/drafts';
import { listPublishVaults } from '@/db/publish-vaults';
import { listVaultPairings, removeVaultPairing, subscribeVaultPairings } from '@/db/vault-pairings';
import { PUBLIC_VAULT_SERVER } from '@/features/upload/core/publish-reservation';
import { type UploadTargets, UploadTargetsContext } from '@/features/upload/core/target-provider';

import { isSpentLink } from './destination-options';
import { DestinationSelector } from './destination-selector';
import { shareUploadLink, watchUpload } from './link-actions';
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
  const [pairings, setPairings] = useState(listVaultPairings);
  useEffect(() => {
    const refresh = () => setPairings(listVaultPairings());
    const unsubscribe = subscribeVaultPairings(refresh);
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    refresh();
    return () => {
      unsubscribe();
      foreground.remove();
    };
  }, []);
  useEffect(() => {
    if (!pairings.length) return;
    const expiresAt = Math.min(...pairings.map((p) => p.expiresAt)) * 1000;
    // JS timers use signed 32-bit delays. Long-lived grants can span several timer periods.
    const delay = Math.min(2_147_483_647, Math.max(0, expiresAt - Date.now()));
    const timer = setTimeout(() => setPairings(listVaultPairings()), delay);
    return () => clearTimeout(timer);
  }, [pairings]);
  const [picked, setPicked] = useState<PublishOption | null>(null);
  const choice = {
    draft,
    pool,
    poolReady,
    pairings,
    placeLabel: draft ? placeLabels(draft.server, draft.ref) : null,
    picked,
  };
  const { options, selected } = uploadChoice({ ...choice, saved });

  return {
    available: poolReady && !!draft,
    beginPicking() {
      const latest = listPublishVaults();
      setSaved(latest);
      const active = listVaultPairings();
      setPairings(active);
      // Freeze even a default at the moment the picker opens. If its private link expires while
      // the person reads the sheet, they must explicitly choose a different destination.
      setPicked(uploadChoice({ ...choice, saved: latest, pairings: active }).selected);
    },
    picker: (busy, error) => (
      <DestinationSelector
        options={options}
        selected={selected}
        onSelect={setPicked}
        disabled={busy}
        error={error}
        onDisconnect={() => {
          if (selected?.kind !== 'pairing') return;
          Alert.alert(
            'Disconnect this Vault?',
            `You’ll need a new pairing link to post to ${selected.server} with this account again.`,
            [
              { text: 'Cancel', style: 'cancel' },
              {
                text: 'Disconnect',
                style: 'destructive',
                onPress: () => {
                  void removeVaultPairing(selected.id).catch(() => {
                    Alert.alert(
                      'Couldn’t finish disconnecting',
                      'Unlock your device and try again.',
                    );
                  });
                },
              },
            ],
          );
        }}
      />
    ),
    picked:
      selected && selected.kind !== 'missing'
        ? { name: selected.name, spokenName: `${selected.name}, ${selected.server}` }
        : null,
    async resolvePicked() {
      if (!selected || selected.kind === 'missing') return null;
      if (selected.kind === 'pairing') {
        const active = listVaultPairings();
        if (!active.some((p) => p.id === selected.id && p.server === selected.server)) {
          setPairings(active);
          return null;
        }
        return {
          destinationId: null,
          destination: {
            server: selected.server,
            pairingId: selected.id,
            token: null,
            artifactId: '',
            ref: null,
          },
        };
      }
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
    watch: watchUpload,
    share: shareUploadLink,
  };
}
