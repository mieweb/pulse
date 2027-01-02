import { useCallback, useEffect, useState } from 'react';

import { frameRateSnapshot, hasFrameRate, loadFrameRate } from '@/utils/video-frame-rates';

export {
  hasSourceAudio,
  loadFrameRate,
  loadPictureFrameMs,
  loadVideoFormat,
  videoFormatFor,
} from '@/utils/video-frame-rates';

export function useFrameRates(uris: readonly string[]) {
  // The rates known to this editor, a new map as each probe answers.
  const [rates, setRates] = useState(() => frameRateSnapshot());
  const key = [...new Set(uris)].join('\n');
  useEffect(() => {
    let live = true;
    void (async () => {
      for (const uri of key.split('\n')) {
        if (!uri || hasFrameRate(uri)) continue;
        await loadFrameRate(uri);
        if (live) setRates(frameRateSnapshot());
      }
      // Rates another editor probed meanwhile.
      if (live) setRates(frameRateSnapshot);
    })();
    return () => {
      live = false;
    };
  }, [key]);
  // Unknown until the probe answers (no trim before then: it would snap to a guessed rate).
  return useCallback((uri: string) => rates.get(uri) ?? null, [rates]);
}
