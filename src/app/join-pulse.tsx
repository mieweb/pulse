import { router } from 'expo-router';
import { useEffect, useSyncExternalStore } from 'react';

import {
  clearNearbyLink,
  getNearbyLink,
  subscribeNearbyLink,
} from '@/features/collab/invitation-link';
import { sharing } from '@/features/collab/sharing';
import { SharingScreen } from '@/features/collab/sharing-screen';

export default function JoinPulseRoute() {
  const link = useSyncExternalStore(subscribeNearbyLink, getNearbyLink, getNearbyLink);
  useEffect(
    () => () => {
      if (sharing.getSnapshot().joining) sharing.cancelJoin();
      clearNearbyLink(link);
    },
    [link],
  );

  return (
    <SharingScreen
      key={link?.id}
      entry={{ kind: 'join', invitation: link?.code }}
      onClose={() => (router.canGoBack() ? router.back() : router.replace('/'))}
      onOpenDraft={(draftId) => router.replace({ pathname: '/editor', params: { draftId } })}
    />
  );
}
