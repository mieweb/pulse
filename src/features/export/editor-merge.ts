import { merge, type MergeClip, type MergeOptions } from '@mieweb/pulse-editor';

import { REELS_TARGET, type ExportAudio } from '@/core/media/merge-signature';
import { EMPTY_VOICEOVER, toVoiceoverMix, type VoiceoverMix } from '@/core/media/voiceover';
import type { Segment } from '@/db/schema';
import type { MergedOutput } from '@/features/upload/core/types';
import { absolutize, deleteQuietly, toFileUri } from '@/utils/file-store';
import type { RecorderFormat } from '@/utils/import-normalization';
import { clipRender } from '@/utils/segment-window';

import type { ExportOverlays } from './export-overlays';

/** Export video bitrate: the target the recorder is set to. Recordings land a little above it
 * (#241), within the merge's allowance, so a recorded draft joins without re-encoding. */
export const EXPORT_BITRATE = 5_000_000;

/**
 * A clip as pulse-editor's merge takes it: its media file and its saved edit as typed fields.
 * The editor stores rotation as counter-clockwise quarter turns; pulse-editor takes clockwise
 * degrees.
 */
export function toMergeClip(s: Segment): MergeClip {
  const r = clipRender(s);
  return {
    uri: absolutize(r.file),
    startMs: r.inMs,
    endMs: r.outMs,
    ...(s.holdEndMs && { holdEndMs: s.holdEndMs }),
    speed: r.speed,
    muted: r.muted,
    rotation: ((4 - r.rotation) % 4) * 90,
    flipped: r.flipped,
    crop: r.crop ?? undefined,
  };
}

/**
 * The export's merge settings: the reels canvas, in the recorder's audio layout. A preview of the
 * draft takes the same object, since it decides which clips the merge copies and which it renders.
 */
export function mergeOptions(recorder: RecorderFormat): MergeOptions {
  return {
    width: REELS_TARGET.targetWidth,
    height: REELS_TARGET.targetHeight,
    fps: REELS_TARGET.targetFps,
    bitrate: EXPORT_BITRATE,
    audio: exportAudio(recorder),
  };
}

/** The export's audio layout: the recorder's. */
export const exportAudio = (recorder: RecorderFormat): ExportAudio => ({
  sampleRate: recorder.audioSampleRate,
  channels: recorder.audioChannels,
});

/** Merge a draft's clips with pulse-editor onto the reels canvas, in the recorder's audio layout. */
export async function mergeWithEditor(
  segments: Segment[],
  recorder: RecorderFormat,
  signal: AbortSignal,
  onProgress: (progress: number) => void,
  voiceover: VoiceoverMix = EMPTY_VOICEOVER,
  overlays?: ExportOverlays,
): Promise<MergedOutput> {
  const options = { ...mergeOptions(recorder), ...toVoiceoverMix(voiceover) };
  const started = Date.now();
  const result = await merge(segments.map(toMergeClip), options, {
    onProgress: overlays?.key ? (progress) => onProgress(progress * 0.45) : onProgress,
    signal,
  });
  console.info(
    `[export] merged ${segments.length} clips with pulse-editor in ${Date.now() - started} ms ` +
      `(${result.encoded ? 'encoded' : 'joined without re-encoding'}, ` +
      `${(result.durationMs / 1000).toFixed(1)}s)`,
  );
  if (!overlays?.key) return { path: result.uri, durationMs: result.durationMs };
  let keepInput = false;
  try {
    const { rasterizeOverlays } = await import('@/features/transcription/rasterize-overlays');
    const { captionStyleFor } = await import('@/features/transcription/caption-style');
    const { encodeOverlays } = await import('../../../modules/pulse-overlay-export');
    const { width, height } = options;
    const raster = await rasterizeOverlays({
      width,
      height,
      durationMs: result.durationMs,
      callouts: overlays.callouts,
      lines: overlays.lines,
      style: captionStyleFor(overlays.captionY),
      signal,
      onProgress: (p) => onProgress(0.45 + p * 0.25),
    });
    try {
      if (!raster.frames.length) {
        keepInput = true;
        return { path: result.uri, durationMs: result.durationMs };
      }
      const path = await encodeOverlays(
        toFileUri(result.uri),
        width,
        height,
        raster.frames,
        signal,
        (p) => onProgress(0.7 + 0.3 * p),
      );
      return { path, durationMs: result.durationMs };
    } finally {
      raster.cleanup();
    }
  } finally {
    if (!keepInput) deleteQuietly(toFileUri(result.uri));
  }
}
