import { useEffect, useSyncExternalStore } from 'react';

import { linkedCapture } from '@/features/collab/linked-capture';
import { remote, supportsDesktop } from './session';

function hasPairing() {
  const { phase, session } = remote.snapshot();
  return (
    supportsDesktop &&
    (session?.take != null ||
      (remote.hasPairing && phase !== 'revoked' && phase !== 'disconnecting'))
  );
}

/** Read local trust for the + menu. Only opening the remote contacts the Mac. */
export function usePairedMac() {
  useEffect(() => {
    if (supportsDesktop) void remote.load();
  }, []);
  const paired = useSyncExternalStore(remote.subscribe, hasPairing);
  const linked = useSyncExternalStore(linkedCapture.subscribe, linkedCapture.getSnapshot);
  return paired || (supportsDesktop && linked.length > 0);
}
