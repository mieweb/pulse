import { ImageFormat, Skia } from '@shopify/react-native-skia';
import { randomUUID } from 'expo-crypto';
import { Directory, File } from 'expo-file-system';
import { Platform } from 'react-native';

import { REELS_TARGET } from '@/core/media/merge-signature';

import type { TranscriptLine } from '@/core/types/transcription';
import { cacheDir } from '@/utils/storage-root';
import { loadCaptionFont } from './caption-font';
import type { CaptionStyle } from './caption-style';
import { captionFontSize, drawOverlay, OVERLAY_HEIGHT, prepareOverlay } from './overlay-compositor';
import { containsOutputFrame, overlayBoundaries, type OverlayCallout } from './overlay-timing';

type Options = {
  lines: readonly TranscriptLine[];
  callouts: readonly OverlayCallout[];
  style: CaptionStyle;
  /** Upright dimensions of the final movie, in pixels. */
  width: number;
  height: number;
  durationMs: number;
  signal: AbortSignal;
  onProgress?: (progress: number) => void;
};

function checkAbort(signal: AbortSignal) {
  if (signal.aborted)
    throw Object.assign(new Error('Overlay export cancelled.'), { name: 'AbortError' });
}

type Frame = {
  startMs: number;
  endMs: number;
  uri: string;
  x: number;
  y: number;
  width: number;
  height: number;
};

/** Rasterize the compositor only when a callout, cue, or highlighted word changes. Each interval
 * is [startMs, endMs); gaps are transparent. PNGs carry the exact top-left display-pixel origin.
 * The caller owns the returned files through encoding and calls cleanup on every exit path. */
export async function rasterizeOverlays({
  lines,
  callouts,
  style,
  width,
  height,
  durationMs,
  signal,
  onProgress,
}: Options) {
  checkAbort(signal);
  const frames: Frame[] = [];
  if ((!lines.length && !callouts.length) || durationMs <= 0) return { frames, cleanup() {} };

  const font = await loadCaptionFont(style.font, captionFontSize(style));
  checkAbort(signal);
  const scale = height / OVERLAY_HEIGHT;
  const model = prepareOverlay(width / scale, font, lines, callouts, style);
  const times = overlayBoundaries(callouts, lines).filter((t) => t < durationMs);
  times.push(durationMs);
  // Reuse a CPU surface, on the RN thread. Only cropped RGBA pixels ever reach the encoder.
  const surface = Skia.Surface.Make(width, height);
  if (!surface) throw new Error('Could not allocate the movie overlay surface.');
  const directory = new Directory(cacheDir(), 'overlay-exports', randomUUID());
  const cleanup = () => {
    if (directory.exists) directory.delete();
  };
  try {
    directory.create({ intermediates: true });
    const canvas = surface.getCanvas();
    canvas.scale(scale, scale);
    const clear = Skia.Color('transparent');
    let yieldedAt = Date.now();
    for (let i = 0; i + 1 < times.length; i++) {
      // Run the completion screen's progress, cancel, and navigation handlers on long projects.
      if (Date.now() - yieldedAt > 16) {
        onProgress?.(i / (times.length - 1));
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
        yieldedAt = Date.now();
      }
      checkAbort(signal);
      const startMs = times[i];
      const endMs = times[i + 1];
      // Android can also draw at irregular source PTS between grid points. Only the Apple
      // compositor guarantees constant-frame-rate requests (OverlayMovie.frameDuration).
      if (Platform.OS === 'ios' && !containsOutputFrame(startMs, endMs, REELS_TARGET.targetFps))
        continue;
      canvas.clear(clear);
      const bounds = drawOverlay(canvas, model, startMs, style.y);
      if (!bounds) continue;
      // One pixel beyond each edge for Skia's antialiasing coverage.
      const x = Math.max(0, Math.floor(bounds.x * scale) - 1);
      const y = Math.max(0, Math.floor(bounds.y * scale) - 1);
      const right = Math.min(width, Math.ceil((bounds.x + bounds.width) * scale) + 1);
      const bottom = Math.min(height, Math.ceil((bounds.y + bounds.height) * scale) + 1);
      if (right <= x || bottom <= y) continue;
      const rect = { x, y, width: right - x, height: bottom - y };
      const image = surface.makeImageSnapshot(Skia.XYWHRect(x, y, rect.width, rect.height));
      try {
        const bytes = image.encodeToBytes(ImageFormat.PNG);
        if (!bytes?.length) throw new Error('Could not encode the movie overlay.');
        const file = new File(directory, `${i}.png`);
        file.create();
        file.write(bytes);
        frames.push({ startMs, endMs, uri: file.uri, ...rect });
      } finally {
        image.dispose();
      }
    }
    onProgress?.(1);
    return { frames, cleanup };
  } catch (error) {
    cleanup();
    throw error;
  } finally {
    surface.dispose();
  }
}
