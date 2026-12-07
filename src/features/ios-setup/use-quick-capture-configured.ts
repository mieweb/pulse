import { useEffect, useState } from 'react';
import { AppState } from 'react-native';

import { readQuickCaptureConfigured } from './capabilities';

/** Recheck when returning from Settings or the guide. Keep the last answer on a failed query. */
export function useQuickCaptureConfigured(focused: boolean) {
  const [configured, setConfigured] = useState<boolean | null>();
  useEffect(() => {
    if (!focused) return;
    let latest = 0;
    const refresh = async () => {
      const request = ++latest;
      const result = await readQuickCaptureConfigured();
      if (request === latest) setConfigured((previous) => result ?? previous ?? null);
    };
    void refresh();
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refresh();
    });
    return () => {
      latest++;
      subscription.remove();
    };
  }, [focused]);
  return configured;
}
