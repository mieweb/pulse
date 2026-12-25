import { requireOptionalNativeModule } from 'expo';
import { File } from 'expo-file-system';

/** One transparent Skia raster over a half-open range of the finished timeline. Rectangle
 * coordinates are integer pixels measured from the upright canvas's top-left corner. */
export type OverlayInterval = {
  startMs: number;
  endMs: number;
  uri: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

export type StabilizationFrame = { ms: number; x: number; y: number; w: number; angle?: number };

type Encoder = {
  createJob(): string;
  encode(
    id: string,
    input: string,
    width: number,
    height: number,
    overlays: readonly OverlayInterval[],
  ): Promise<string>;
  stabilize(
    id: string,
    input: string,
    width: number,
    height: number,
    frames: readonly StabilizationFrame[],
  ): Promise<string>;
  cancel(id: string): void;
  progress(id: string): number;
};

const encoder = requireOptionalNativeModule<Encoder>('PulseOverlayExport');

function aborted(): Error {
  const e = new Error('Video export was cancelled.');
  e.name = 'AbortError';
  return e;
}

/** Writes a new cache MP4, leaving the merged input and the PNG files owned by the caller. */
export async function encodeOverlays(
  inputUri: string,
  width: number,
  height: number,
  intervals: readonly OverlayInterval[],
  signal: AbortSignal,
  onProgress?: (fraction: number) => void,
): Promise<string> {
  if (signal.aborted) throw aborted();
  if (!encoder) throw new Error('This build does not include the video overlay encoder.');
  let previousEnd = 0;
  for (const i of intervals) {
    if (
      !Number.isFinite(i.startMs) ||
      !Number.isFinite(i.endMs) ||
      i.startMs < previousEnd ||
      i.endMs <= i.startMs ||
      ![i.x, i.y, i.width, i.height, width, height].every(Number.isSafeInteger) ||
      i.width < 1 ||
      i.height < 1 ||
      i.x < 0 ||
      i.y < 0 ||
      i.x + i.width > width ||
      i.y + i.height > height
    )
      throw new Error('Invalid video overlay interval.');
    previousEnd = i.endMs;
  }
  if (!intervals.length) throw new Error('There are no video overlays to encode.');
  return runJob(signal, (id) => encoder.encode(id, inputUri, width, height, intervals), onProgress);
}

export function encodeStabilization(
  input: string,
  width: number,
  height: number,
  frames: readonly StabilizationFrame[],
  signal: AbortSignal,
) {
  if (!encoder?.stabilize) throw new Error('Rebuild Pulse to enable stabilization.');
  return runJob(signal, (id) => encoder.stabilize(id, input, width, height, frames));
}

async function runJob(
  signal: AbortSignal,
  encode: (id: string) => Promise<string>,
  onProgress?: (fraction: number) => void,
) {
  if (signal.aborted) throw aborted();
  if (!encoder) throw new Error('The video encoder is unavailable.');
  const job = encoder.createJob();
  const cancel = () => encoder.cancel(job);
  signal.addEventListener('abort', cancel);
  const timer = onProgress ? setInterval(() => onProgress(encoder.progress(job)), 200) : null;
  try {
    const uri = await encode(job);
    if (signal.aborted) {
      const file = new File(uri);
      if (file.exists) file.delete();
      throw aborted();
    }
    onProgress?.(1);
    return uri;
  } catch (error) {
    if (signal.aborted) throw aborted();
    throw error;
  } finally {
    if (timer) clearInterval(timer);
    signal.removeEventListener('abort', cancel);
  }
}
