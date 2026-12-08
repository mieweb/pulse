import type { Segment } from '@/db/schema';
import { segmentSignature } from '@/utils/segment-window';

import { voiceoverParts } from './voiceover-placement';
import type { VoiceoverMix } from './voiceover';

// The app's export contract: reels-style portrait 1080×1920 H.264 30fps, on every platform.
// Pinned so the canvas is never inferred from the clips — recorder clips and normalized imports
// already match (lossless fast path); anything else (e.g. a landscape library import) conforms.
export const REELS_TARGET = {
  targetWidth: 1080,
  targetHeight: 1920,
  targetFps: 30,
  targetCodec: 'h264',
} as const;

/**
 * Bump whenever REELS_TARGET, the merge engine or any other merge setting changes, so a persisted
 * export encoded under the old settings stops matching and an app update never serves a stale
 * encode. 2: pulse-editor's merge replaced react-native-video-trim's. 3: iOS renders a clip
 * trimmed at its start instead of hiding its head in an edit list, which Firefox ignored.
 */
export const MERGE_VERSION = 3;

/**
 * Content key of a draft's merged export: the merge settings version + the ordered effective
 * files. Originals are never rewritten and every trim writes a new `effFile`, so equal
 * signatures mean identical content: it changes on add/delete/reorder/trim, and returns to its
 * old value when those are undone (reset a trim → back to the original file). It is also the
 * merged-transcript staleness key, so video and captions follow the clips in lockstep.
 */
export const mergedSignature = (segments: Segment[], version: number = MERGE_VERSION): string =>
  `${version}|${segmentSignature(segments)}`;

/** The audio layout an export is merged in: the recorder's on this device (see `mergeOptions`). */
export type ExportAudio = { sampleRate: number; channels: number };

/**
 * A persisted export's key: its clips' signature and the audio layout it was merged in. The
 * layout is learned from recordings (recorder-format.ts), so it can change after an export was
 * saved (a device's first recording); a different one merges again.
 */
export const exportSignature = (
  segments: Segment[],
  audio: ExportAudio,
  voiceover?: VoiceoverMix,
  overlayKey = '',
): string =>
  `${mergedSignature(segments)}|audio ${audio.sampleRate}x${audio.channels}${voiceoverSignature(voiceover)}${overlayKey}`;

/** Leave pre-narration exports reusable when the draft's audio is unchanged. Source paths are
 * immutable, like video files; placement, source trims and both track mute settings affect sound. */
export function voiceoverSignature(mix?: VoiceoverMix): string {
  if (!mix || (!mix.takes.length && !mix.sourceMuted && !mix.voiceoverMuted)) return '';
  return `|voiceover ${JSON.stringify([
    mix.sourceMuted,
    mix.voiceoverMuted,
    mix.takes.flatMap((take) =>
      voiceoverParts(take).map((part) => [
        take.filename,
        part.startMs,
        part.trimStartMs,
        part.trimEndMs,
        ...((part.playbackRate ?? 1) !== 1 ? [part.playbackRate] : []),
      ]),
    ),
  ])}`;
}

/** What's on record for a draft's persisted export (the `drafts` row + whether the file exists). */
export type PersistedExport = {
  fileExists: boolean;
  signature: string | null;
  durationMs: number | null;
};

/**
 * The persisted export's duration if it is a valid export of exactly `segments` in `audio` — the
 * file is on disk AND its recorded signature matches — else `null` (merge again).
 * This is the only freshness check: clip edits don't touch the export, so this is what decides
 * reuse vs re-merge when the export screen opens.
 */
export function currentExportDuration(
  persisted: PersistedExport,
  segments: Segment[],
  audio: ExportAudio,
  voiceover?: VoiceoverMix,
  overlayKey = '',
): number | null {
  if (!persisted.fileExists || persisted.durationMs == null) return null;
  return persisted.signature === exportSignature(segments, audio, voiceover, overlayKey)
    ? persisted.durationMs
    : null;
}
