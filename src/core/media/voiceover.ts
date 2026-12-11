import type { MergeOptions } from '@mieweb/pulse-editor';

import type { VoiceoverTake } from '@/db/schema';
import { voiceoverParts } from './voiceover-placement';
import { absolutize } from '@/utils/file-store';

/** The draft’s narration and track mute settings. Placed takes can have several audible windows. */
export type VoiceoverMix = {
  takes: readonly VoiceoverTake[];
  sourceMuted: boolean;
  voiceoverMuted: boolean;
};

export const EMPTY_VOICEOVER: VoiceoverMix = {
  takes: [],
  sourceMuted: false,
  voiceoverMuted: false,
};

/** One mapping for native preview and export: trim the source, place it on the draft clock. */
export function toVoiceoverMix(
  mix: VoiceoverMix,
): Pick<MergeOptions, 'voiceover' | 'sourceMuted' | 'voiceoverMuted'> {
  return {
    sourceMuted: mix.sourceMuted,
    voiceoverMuted: mix.voiceoverMuted,
    voiceover: mix.takes.flatMap((take) =>
      voiceoverParts(take).map((part) => ({
        uri: absolutize(take.filename),
        timelineStartMs: part.startMs,
        sourceStartMs: part.trimStartMs,
        sourceEndMs: part.trimEndMs,
        ...((part.playbackRate ?? 1) !== 1 && { playbackRate: part.playbackRate }),
      })),
    ),
  };
}
