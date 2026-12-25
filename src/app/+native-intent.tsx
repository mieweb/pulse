import { requireOptionalNativeModule } from 'expo';

import { CAMERA_WIDGET_URL } from '@/constants/camera-widget';
import { isNearbyLink, receiveNearbyLink } from '@/features/collab/invitation-link';
import { isDesktopLink, receiveDesktopLink } from '@/features/desktop-remote/invitation';
import { pairingLinkParams } from '@/features/upload/pairing/deep-link';
import { LINK_HOST } from '@/features/upload/pairing/link-host';
import {
  isPlayerLink,
  parsePlayerLink,
  preparePlayback,
} from '@/features/upload/pairing/player-link';

/**
 * A pairing link, in either form (`pulsecam://?…` or the https link, #252), is data, not a
 * screen: `UploadDeepLinkProvider` reads it from Linking and opens the pairing sheet over
 * whatever screen is up, so the router stays where it is. At launch, it starts on home.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  try {
    if (isPlayerLink(path, LINK_HOST)) {
      const request = preparePlayback(parsePlayerLink(path, LINK_HOST));
      return `/player?request=${request}`;
    }
    if (isNearbyLink(path)) {
      receiveNearbyLink(path);
      return '/join-pulse';
    }
    if (isDesktopLink(path)) {
      receiveDesktopLink(path);
      return '/desktop-remote';
    }
    if (path === CAMERA_WIDGET_URL) {
      // Cold starts resolve the active project after the library has opened. While running, use the control intent's
      // listener so a tap over a recorder opened for a draft preserves its route and edits.
      if (!initial) {
        const camera = requireOptionalNativeModule<{ requestLaunch?(): Promise<void> }>(
          'PulseCameraLauncher',
        );
        if (camera?.requestLaunch)
          return camera.requestLaunch().then(
            () => null,
            () => '/capture-beat',
          );
      }
      return '/capture-beat';
    }
    // Development only: `pulsecam://bench?...` is a route (the git-excluded bench screen,
    // .devrun/), not a pairing link, so it goes to the router as is.
    if (__DEV__ && path.startsWith('pulsecam://bench')) return path;
    if (pairingLinkParams(path, LINK_HOST) !== null) return initial ? '/' : null;
  } catch {
    // Never throw here: Expo Router crashes the app on an error from this hook.
  }
  return path;
}
