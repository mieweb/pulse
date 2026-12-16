import { useCallback, useState } from 'react';

import { normalizePlaybackRate } from '@/core/media/playback-rate';
import { useScreenFocusEffect } from '@/core/navigation/focus';
import { getPlaybackRate, setPlaybackRate } from '@/db/settings';
import { useToast } from '@/features/toast/toast-provider';

/** The editor can stay mounted while a different speed is selected on the export preview. */
export function usePlaybackRate() {
  const [rate, setRate] = useState(getPlaybackRate);
  const { showToast } = useToast();
  useScreenFocusEffect(
    useCallback(() => {
      setRate(getPlaybackRate());
    }, []),
  );
  const chooseRate = useCallback(
    (value: number) => {
      const next = normalizePlaybackRate(value);
      if (next == null) return;
      setRate(next);
      void setPlaybackRate(next).catch(() => {
        showToast({
          kind: 'error',
          title: 'Couldn’t save playback speed',
          message: 'Your choice still applies on this screen.',
        });
      });
    },
    [showToast],
  );
  return { rate, chooseRate };
}
