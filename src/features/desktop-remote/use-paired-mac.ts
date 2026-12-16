import { useEffect, useSyncExternalStore } from 'react';

import { remote, supportsDesktop } from './session';

function hasPairing() {
  const { phase, session } = remote.snapshot();
  return supportsDesktop && !!session && phase !== 'revoked' && phase !== 'disconnecting';
}

/** Read local trust for the + menu. Only opening the remote contacts the Mac. */
export function usePairedMac() {
  useEffect(() => {
    if (supportsDesktop) void remote.load();
  }, []);
  return useSyncExternalStore(remote.subscribe, hasPairing);
}
