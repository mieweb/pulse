import { router, useNavigation } from 'expo-router';
import { useEffect } from 'react';

import { isOnboardingComplete } from '@/db/settings';

/** Flip to `true` to force the onboarding flow on every launch while developing. */
const FORCE_ONBOARDING_IN_DEV = false;

/**
 * Runs once on home-screen mount: if the user hasn't completed onboarding, push
 * the flow on top of home (as a full-screen modal). Home stays mounted beneath,
 * so its live queries keep running while the tour is shown.
 *
 * Standalone only, like the welcome screen: it pushes a route, so only src/app (Home's route)
 * calls it, never a feature screen a host shell could mount.
 */
export function useOnboardingRedirect(enabled = true): void {
  const navigation = useNavigation();
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    (async () => {
      const complete = await isOnboardingComplete();
      // A camera control may have already opened the recorder on this first launch.
      if (cancelled || !navigation.isFocused()) return;
      if (!complete || (__DEV__ && FORCE_ONBOARDING_IN_DEV)) {
        router.push('/onboarding');
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [navigation, enabled]);
}
