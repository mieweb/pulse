import type { MergeClip, VoiceoverAudio } from '@mieweb/pulse-editor';

/** Restrict the native player itself to the chosen interval on the edited beat's clock. */
export function previewWindow(clip: MergeClip, startMs = 0, endMs?: number): MergeClip | null {
  const pictureMs = (clip.endMs - clip.startMs) / clip.speed;
  const totalMs = pictureMs + (clip.holdEndMs ?? 0);
  const end = Math.min(endMs ?? totalMs, totalMs);
  if (!(startMs >= 0 && startMs < pictureMs && end > startMs)) return null;
  return {
    ...clip,
    startMs: clip.startMs + startMs * clip.speed,
    endMs: end >= pictureMs ? clip.endMs : clip.startMs + end * clip.speed,
    holdEndMs: Math.max(0, end - pictureMs),
  };
}

/** Crop the placed narration on the same clock and move this excerpt's start to zero. */
export function previewAudio(
  parts: VoiceoverAudio[],
  startMs: number,
  endMs: number,
): VoiceoverAudio[] {
  return parts.flatMap((part) => {
    const rate = part.playbackRate ?? 1;
    const from = Math.max(startMs, part.timelineStartMs);
    const sourceStartMs = part.sourceStartMs + (from - part.timelineStartMs) * rate;
    const sourceEndMs = Math.min(
      part.sourceEndMs,
      part.sourceStartMs + (endMs - part.timelineStartMs) * rate,
    );
    return sourceEndMs > sourceStartMs
      ? [{ ...part, timelineStartMs: from - startMs, sourceStartMs, sourceEndMs }]
      : [];
  });
}
