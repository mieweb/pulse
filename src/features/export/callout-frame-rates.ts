import { useMemo } from 'react';
import type { Segment } from '@/db/schema';
import { loadFrameRate, useFrameRates } from '@/features/editor/use-frame-rates';
import { absolutize } from '@/utils/file-store';
import { calloutClockFiles } from './export-overlays';

/** Reuse each immutable source's frame rate in the headless Send and catalog paths. */
export async function loadCalloutFrameMs(segments: readonly Segment[]) {
  const result = new Map<string, number>();
  for (const file of calloutClockFiles(segments)) {
    result.set(file, 1000 / (await loadFrameRate(absolutize(file))));
  }
  return result;
}

export function useCalloutFrameMs(segments: readonly Segment[]) {
  const files = useMemo(() => calloutClockFiles(segments), [segments]);
  const fpsOf = useFrameRates(files.map(absolutize));
  return useMemo(() => {
    const result = new Map<string, number>();
    for (const file of files) {
      const fps = fpsOf(absolutize(file));
      if (fps) result.set(file, 1000 / fps);
    }
    return result;
  }, [fpsOf, files]);
}
